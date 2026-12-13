import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { Ionicons } from '@expo/vector-icons';
import { api } from '../services/api';
import { claimVoucherOneTap } from '../services/platformLinks';
import { COLORS, PLATFORM_STYLES, formatVndShort } from '../theme';
import { ClaimStatus, SavedVoucherItem, VaultStats } from '../types';
import { showNotice } from '../utils/notifyUi';

const STATUS_TABS: Array<{ key: ClaimStatus | 'all'; label: string }> = [
  { key: 'saved', label: 'Chờ lưu sàn' },
  { key: 'claimed_on_platform', label: 'Đã lưu sàn' },
  { key: 'used', label: 'Đã dùng' },
  { key: 'all', label: 'Tất cả' },
];

export const VaultScreen: React.FC<{ onVaultCountChange?: (pending: number) => void }> = ({
  onVaultCountChange,
}) => {
  const [items, setItems] = useState<SavedVoucherItem[]>([]);
  const [stats, setStats] = useState<VaultStats>({
    totalSaved: 0,
    pendingClaim: 0,
    claimedCount: 0,
    usedCount: 0,
    estimatedMaxSavingsVnd: 0,
  });
  const [autoSaveEnabled, setAutoSaveEnabled] = useState<boolean>(true);
  const [autoSaveMinScore, setAutoSaveMinScore] = useState<number>(70);
  const [peakModeEnabled, setPeakModeEnabled] = useState<boolean>(false);
  const [accountLabel, setAccountLabel] = useState<string>('Tài khoản của tôi');
  const [filterStatus, setFilterStatus] = useState<ClaimStatus | 'all'>('all');
  const [loading, setLoading] = useState<boolean>(true);
  const [busyBulk, setBusyBulk] = useState<boolean>(false);
  const [peakTickSec, setPeakTickSec] = useState<number>(15);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const inFlightPoll = useRef<boolean>(false);

  const flashToast = useCallback((msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg((curr) => (curr === msg ? null : curr)), 5000);
  }, []);

  const loadVault = useCallback(async () => {
    try {
      const res = await api.getVault(filterStatus);
      setItems(res.items);
      setStats(res.stats);
      setAutoSaveEnabled(res.autoSaveEnabled);
      setAutoSaveMinScore(res.autoSaveMinScore);
      setPeakModeEnabled(res.peakModeEnabled);
      setAccountLabel(res.accountLabel);
      onVaultCountChange?.(res.stats.pendingClaim);
    } catch {
      // Handled gracefully
    } finally {
      setLoading(false);
    }
  }, [filterStatus, onVaultCountChange]);

  useEffect(() => {
    void loadVault();
  }, [loadVault]);

  // Peak Mode 15-second live polling + quick auto-vault sync
  useEffect(() => {
    if (!peakModeEnabled) {
      setPeakTickSec(15);
      return;
    }

    const countdown = setInterval(() => {
      setPeakTickSec((prev) => {
        if (prev <= 1) {
          if (!inFlightPoll.current) {
            inFlightPoll.current = true;
            void api
              .triggerScan()
              .then(() => loadVault())
              .finally(() => {
                inFlightPoll.current = false;
              });
          }
          return 15;
        }
        return prev - 1;
      });
    }, 1000);

    return () => clearInterval(countdown);
  }, [peakModeEnabled, loadVault]);

  const handleToggleAutoSave = async (val: boolean) => {
    setAutoSaveEnabled(val);
    try {
      const res = await api.toggleVaultMode({ autoSaveEnabled: val });
      await loadVault();
      if (val && res.newlyAutoSaved > 0) {
        Alert.alert('Đã tự lưu mã ngon', `Hệ thống vừa tự động lưu ${res.newlyAutoSaved} mã ngon vào Ví của bạn.`);
      }
    } catch (err) {
      setAutoSaveEnabled(!val);
      Alert.alert('Lỗi', err instanceof Error ? err.message : 'Không cập nhật được');
    }
  };

  const handleTogglePeakMode = async (val: boolean) => {
    setPeakModeEnabled(val);
    try {
      await api.toggleVaultMode({ peakModeEnabled: val });
      if (val) {
        await api.triggerScan();
        await loadVault();
      }
    } catch (err) {
      setPeakModeEnabled(!val);
      Alert.alert('Lỗi', err instanceof Error ? err.message : 'Không bật được Chế độ Cao Điểm');
    }
  };

  const handleBulkQuickSaveHot = async () => {
    setBusyBulk(true);
    try {
      const res = await api.quickSaveAllHot({ minScore: autoSaveMinScore });
      await loadVault();
      const msg =
        res.autoSavedCount > 0
          ? `Đã gom thêm ${res.autoSavedCount} mã ngon (≥${autoSaveMinScore}đ) vào Ví (${res.stats.pendingClaim} chờ lưu sàn)!`
          : `Tất cả mã ngon (≥${autoSaveMinScore}đ) đều đã nằm sẵn trong Ví!`;
      flashToast(`✅ ${msg}`);
      showNotice('Đã gom mã ngon', msg);
    } catch (err) {
      showNotice('Lỗi', err instanceof Error ? err.message : 'Không gom được mã');
    } finally {
      setBusyBulk(false);
    }
  };

  const handleBulkQuickSaveAll = async () => {
    setBusyBulk(true);
    try {
      const res = await api.quickSaveAllHot({ minScore: 0 });
      await loadVault();
      const msg =
        res.autoSavedCount > 0
          ? `Đã gom tất cả (+${res.autoSavedCount} mã mới) vào Ví (${res.stats.pendingClaim} chờ lưu sàn)!`
          : `Toàn bộ ${res.stats.totalSaved} mã đều đã nằm sẵn trong Ví!`;
      flashToast(`✅ ${msg}`);
      showNotice('Đã gom tất cả mã', msg);
    } catch (err) {
      showNotice('Lỗi', err instanceof Error ? err.message : 'Không gom được mã');
    } finally {
      setBusyBulk(false);
    }
  };

  const handleOneTapClaim = async (item: SavedVoucherItem) => {
    const res = await claimVoucherOneTap(item);
    await loadVault();
    if (!res.opened) {
      Alert.alert(
        res.copiedCode ? `Đã chép mã ${item.code}` : 'Mở link thất bại',
        item.affiliateUrl
      );
    }
  };

  const handleMarkUsed = async (item: SavedVoucherItem) => {
    await api.updateVaultStatus(item.id, 'used');
    await loadVault();
  };

  const handleDelete = async (item: SavedVoucherItem) => {
    await api.removeFromVault(item.id);
    await loadVault();
  };

  const handleMarkExhausted = async (item: SavedVoucherItem) => {
    try {
      await api.reportVoucherFeedback(item.id, 'exhausted');
      await loadVault();
      flashToast(`✅ Đã báo mã ${item.code} hết lượt và ẩn khỏi Ví.`);
    } catch (err) {
      showNotice('Lỗi', err instanceof Error ? err.message : 'Không cập nhật được');
    }
  };

  const handleCopyOnly = async (code: string) => {
    await Clipboard.setStringAsync(code);
    Alert.alert('Đã sao chép', `Mã ${code} đã được sao chép.`);
  };

  return (
    <View style={styles.container}>
      <View style={styles.headerCard}>
        <View style={styles.headerTop}>
          <View style={{ flex: 1 }}>
            <Text style={styles.headerTitle}>Ví Mã: {accountLabel}</Text>
            <Text style={styles.headerSub}>
              Tự nhận diện mã ngon (≥{autoSaveMinScore}đ) & giữ sẵn để lưu 1 chạm vào sàn
            </Text>
          </View>
          <View style={styles.savingsPill}>
            <Text style={styles.savingsLabel}>Tiết kiệm tối đa</Text>
            <Text style={styles.savingsValue}>{formatVndShort(stats.estimatedMaxSavingsVnd)}</Text>
          </View>
        </View>

        <View style={styles.togglesBox}>
          <View style={styles.toggleRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.toggleTitle}>🤖 Tự nhận diện & lưu mã ngon</Text>
              <Text style={styles.toggleDesc}>Tự động cất mọi mã đạt ≥{autoSaveMinScore}đ về Ví</Text>
            </View>
            <Switch
              value={autoSaveEnabled}
              onValueChange={(v) => void handleToggleAutoSave(v)}
              trackColor={{ false: '#374151', true: COLORS.success }}
            />
          </View>

          <View style={styles.divider} />

          <View style={styles.toggleRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.toggleTitle}>
                ⚡ Chế độ Cao Điểm {peakModeEnabled ? `(quét sau ${peakTickSec}s)` : ''}
              </Text>
              <Text style={styles.toggleDesc}>
                Bật khi săn giờ vàng/flash sale: tự quét 15s & ưu tiên nút Lưu nhanh 1 chạm
              </Text>
            </View>
            <Switch
              value={peakModeEnabled}
              onValueChange={(v) => void handleTogglePeakMode(v)}
              trackColor={{ false: '#374151', true: COLORS.primary }}
            />
          </View>
        </View>

        <View style={styles.bulkBtnRow}>
          <Pressable
            onPress={handleBulkQuickSaveHot}
            disabled={busyBulk}
            style={[styles.bulkBtn, busyBulk && { opacity: 0.7 }]}
          >
            <Ionicons name="flash" size={15} color="#111827" />
            <Text style={styles.bulkBtnText}>
              {busyBulk ? 'Đang gom...' : `⚡ Gom mã ngon (≥${autoSaveMinScore}đ)`}
            </Text>
          </Pressable>
          <Pressable
            onPress={handleBulkQuickSaveAll}
            disabled={busyBulk}
            style={[styles.bulkAllBtn, busyBulk && { opacity: 0.7 }]}
          >
            <Ionicons name="download-outline" size={15} color="#FFFFFF" />
            <Text style={styles.bulkAllBtnText}>
              {busyBulk ? 'Đang gom...' : '📥 Gom tất cả mã'}
            </Text>
          </Pressable>
        </View>
      </View>

      {toastMsg && (
        <View style={styles.toastBanner}>
          <Text style={styles.toastText}>{toastMsg}</Text>
        </View>
      )}

      <View style={styles.tabsRow}>
        {STATUS_TABS.map((t) => (
          <Pressable
            key={t.key}
            onPress={() => setFilterStatus(t.key)}
            style={[styles.filterTab, filterStatus === t.key && styles.filterTabActive]}
          >
            <Text style={[styles.filterTabText, filterStatus === t.key && styles.filterTabTextActive]}>
              {t.label}
            </Text>
          </Pressable>
        ))}
      </View>

      {loading ? (
        <ActivityIndicator size="large" color={COLORS.primary} style={{ marginTop: 32 }} />
      ) : (
        <FlatList
          data={items}
          keyExtractor={(item) => String(item.id)}
          contentContainerStyle={styles.listContent}
          refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void loadVault()} />}
          renderItem={({ item }) => {
            const pStyle = PLATFORM_STYLES[item.platform] ?? PLATFORM_STYLES.other;
            const statusText =
              item.claimStatus === 'claimed_on_platform'
                ? '✅ Đã mở lưu trên sàn'
                : item.claimStatus === 'used'
                  ? '✔️ Đã sử dụng'
                  : '⏳ Chờ lưu lên sàn';
            return (
              <View style={styles.card}>
                <View style={styles.cardTop}>
                  <View style={styles.badgesRow}>
                    <View style={[styles.platformPill, { backgroundColor: pStyle.color }]}>
                      <Text style={styles.platformText}>{pStyle.name}</Text>
                    </View>
                    <View style={styles.scorePill}>
                      <Text style={styles.scoreText}>💎 {item.hotScore}đ</Text>
                    </View>
                    <Text style={styles.statusLabel}>{statusText}</Text>
                  </View>
                  <Text style={styles.pctText}>-{item.discountPercent}%</Text>
                </View>

                <Text style={styles.itemTitle}>{item.title}</Text>

                <View style={styles.codeStrip}>
                  <Text style={styles.codeText}>{item.code}</Text>
                  <Pressable onPress={() => void handleCopyOnly(item.code)} style={styles.miniCopy}>
                    <Ionicons name="copy-outline" size={14} color={COLORS.textPrimary} />
                    <Text style={styles.miniCopyText}>Chép</Text>
                  </Pressable>
                </View>

                <Pressable
                  onPress={() => void handleOneTapClaim(item)}
                  style={[styles.claimBtn, { backgroundColor: pStyle.color }]}
                >
                  <Ionicons name="flash" size={16} color="#FFF" />
                  <Text style={styles.claimBtnText}>
                    ⚡ Copy & Lưu nhanh lên {pStyle.name}
                  </Text>
                </Pressable>

                <View style={styles.secondaryActions}>
                  {item.claimStatus !== 'used' && (
                    <Pressable onPress={() => void handleMarkUsed(item)} style={styles.secBtn}>
                      <Ionicons name="checkmark-done-outline" size={14} color={COLORS.success} />
                      <Text style={[styles.secBtnText, { color: COLORS.success }]}>Đã dùng</Text>
                    </Pressable>
                  )}
                  <Pressable onPress={() => void handleMarkExhausted(item)} style={styles.secBtn}>
                    <Ionicons name="close-circle-outline" size={14} color={COLORS.gold} />
                    <Text style={[styles.secBtnText, { color: COLORS.gold }]}>Hết lượt</Text>
                  </Pressable>
                  <Pressable onPress={() => void handleDelete(item)} style={styles.secBtn}>
                    <Ionicons name="trash-outline" size={14} color={COLORS.danger} />
                    <Text style={[styles.secBtnText, { color: COLORS.danger }]}>Xóa</Text>
                  </Pressable>
                </View>
              </View>
            );
          }}
          ListEmptyComponent={
            <View style={styles.emptyBox}>
              <Ionicons name="wallet-outline" size={40} color={COLORS.textMuted} />
              <Text style={styles.emptyText}>
                Chưa có mã nào ở mục này. Bật "Tự nhận diện & lưu mã ngon" hoặc bấm "Gom ngay tất cả mã ngon".
              </Text>
            </View>
          }
        />
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.bg },
  headerCard: {
    backgroundColor: '#111827',
    marginHorizontal: 14,
    marginTop: 10,
    borderRadius: 18,
    padding: 14,
  },
  headerTop: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 12 },
  headerTitle: { color: '#FFFFFF', fontSize: 17, fontWeight: '800' },
  headerSub: { color: '#D1D5DB', fontSize: 11, marginTop: 2, lineHeight: 16 },
  savingsPill: {
    backgroundColor: '#1F2937',
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 10,
    alignItems: 'flex-end',
  },
  savingsLabel: { color: '#9CA3AF', fontSize: 10 },
  savingsValue: { color: '#FCD34D', fontSize: 15, fontWeight: '800' },
  togglesBox: {
    backgroundColor: '#1F2937',
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginBottom: 10,
  },
  toggleRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 4 },
  toggleTitle: { color: '#FFFFFF', fontSize: 13, fontWeight: '700' },
  toggleDesc: { color: '#9CA3AF', fontSize: 11, marginTop: 2, lineHeight: 15 },
  divider: { height: 1, backgroundColor: '#374151', marginVertical: 6 },
  bulkBtnRow: {
    flexDirection: 'row',
    gap: 8,
  },
  bulkBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    backgroundColor: '#FCD34D',
    paddingVertical: 10,
    paddingHorizontal: 8,
    borderRadius: 10,
  },
  bulkBtnText: { color: '#111827', fontSize: 12, fontWeight: '800' },
  bulkAllBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    backgroundColor: COLORS.indigo,
    paddingVertical: 10,
    paddingHorizontal: 8,
    borderRadius: 10,
  },
  bulkAllBtnText: { color: '#FFFFFF', fontSize: 12, fontWeight: '800' },
  tabsRow: {
    flexDirection: 'row',
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 4,
    gap: 6,
  },
  filterTab: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 7,
    borderRadius: 10,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  filterTabActive: { backgroundColor: COLORS.textPrimary, borderColor: COLORS.textPrimary },
  filterTabText: { fontSize: 11, fontWeight: '700', color: COLORS.textSecondary },
  filterTabTextActive: { color: '#FFFFFF' },
  listContent: { padding: 14, paddingBottom: 28 },
  card: {
    backgroundColor: COLORS.surface,
    borderRadius: 15,
    padding: 13,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  cardTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 },
  badgesRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6, flex: 1 },
  platformPill: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999 },
  platformText: { color: '#FFF', fontSize: 10, fontWeight: '800' },
  scorePill: { backgroundColor: '#F5F3FF', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999 },
  scoreText: { color: '#7C3AED', fontSize: 11, fontWeight: '800' },
  statusLabel: { fontSize: 11, color: COLORS.textMuted, fontWeight: '600' },
  pctText: { color: COLORS.danger, fontSize: 17, fontWeight: '900' },
  itemTitle: { fontSize: 14, fontWeight: '700', color: COLORS.textPrimary, marginBottom: 8, lineHeight: 20 },
  codeStrip: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: COLORS.surfaceMuted,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderWidth: 1,
    borderColor: COLORS.border,
    marginBottom: 8,
  },
  codeText: { fontSize: 14, fontWeight: '800', color: COLORS.textPrimary, letterSpacing: 0.5 },
  miniCopy: { flexDirection: 'row', alignItems: 'center', gap: 4, padding: 4 },
  miniCopyText: { fontSize: 12, fontWeight: '700', color: COLORS.textPrimary },
  claimBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 11,
    borderRadius: 10,
    marginBottom: 8,
  },
  claimBtnText: { color: '#FFFFFF', fontSize: 13, fontWeight: '800' },
  secondaryActions: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  secBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 4 },
  secBtnText: { fontSize: 12, fontWeight: '700' },
  emptyBox: { alignItems: 'center', padding: 36, gap: 10 },
  emptyText: { fontSize: 13, color: COLORS.textMuted, textAlign: 'center', lineHeight: 19 },
  toastBanner: {
    backgroundColor: COLORS.successSoft,
    borderWidth: 1,
    borderColor: '#6EE7B7',
    marginHorizontal: 14,
    marginTop: 8,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  toastText: { color: COLORS.success, fontSize: 12, fontWeight: '700' },
});
