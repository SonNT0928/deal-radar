import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { VoucherCard } from '../components/VoucherCard';
import { api, getActiveCloudStatus } from '../services/api';
import { COLORS } from '../theme';
import { HealthResponse, Platform, Voucher } from '../types';
import { showNotice } from '../utils/notifyUi';

const PLATFORM_FILTERS: Array<{ key: Platform | 'all'; label: string }> = [
  { key: 'all', label: 'Tất cả' },
  { key: 'shopee', label: 'Shopee' },
  { key: 'lazada', label: 'Lazada' },
  { key: 'tiki', label: 'Tiki' },
  { key: 'tiktok', label: 'TikTok Shop' },
];

const DISCOUNT_FILTERS = [
  { value: 0, label: 'Mọi mức' },
  { value: 20, label: '≥ 20%' },
  { value: 25, label: '≥ 25%' },
  { value: 30, label: '≥ 30%' },
];

export const FeedScreen: React.FC<{
  onGoSettings: () => void;
  onVaultCountChange?: (pending: number) => void;
}> = ({ onGoSettings, onVaultCountChange }) => {
  const [vouchers, setVouchers] = useState<Voucher[]>([]);
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [cloudRole, setCloudRole] = useState<'primary' | 'backup'>('primary');
  const [platform, setPlatform] = useState<Platform | 'all'>('all');
  const [minDiscount, setMinDiscount] = useState<number>(20);
  const [onlyFlash, setOnlyFlash] = useState<boolean>(false);
  const [onlyHot, setOnlyHot] = useState<boolean>(false);
  const [hideDemo, setHideDemo] = useState<boolean>(false);
  const [autoSaveEnabled, setAutoSaveEnabled] = useState<boolean>(true);
  const [autoSaveMinScore, setAutoSaveMinScore] = useState<number>(70);
  const [peakModeEnabled, setPeakModeEnabled] = useState<boolean>(false);
  const [search, setSearch] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(true);
  const [scanning, setScanning] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const inFlightPoll = useRef<boolean>(false);

  const flashToast = useCallback((msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg((curr) => (curr === msg ? null : curr)), 5000);
  }, []);

  const loadData = useCallback(async () => {
    try {
      setError(null);
      const [hRes, vRes] = await Promise.all([
        api.getHealth(),
        api.getVouchers({ platform, minDiscount, onlyFlash, onlyHot, hideDemo, search }),
      ]);
      setHealth(hRes);
      setCloudRole(getActiveCloudStatus().activeRole);
      setAutoSaveEnabled(hRes.autoSaveEnabled);
      setAutoSaveMinScore(hRes.autoSaveMinScore);
      setPeakModeEnabled(hRes.peakModeEnabled);
      onVaultCountChange?.(hRes.vaultPendingCount);
      setVouchers(vRes.vouchers);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không kết nối được Backend');
    } finally {
      setLoading(false);
    }
  }, [platform, minDiscount, onlyFlash, onlyHot, hideDemo, search, onVaultCountChange]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    if (!peakModeEnabled) return;
    const timer = setInterval(() => {
      if (inFlightPoll.current) return;
      inFlightPoll.current = true;
      void api
        .triggerScan()
        .then(() => loadData())
        .catch(() => {})
        .finally(() => {
          inFlightPoll.current = false;
        });
    }, 15_000);
    return () => clearInterval(timer);
  }, [peakModeEnabled, loadData]);

  const handleScanNow = async () => {
    setScanning(true);
    try {
      const res = await api.triggerScan();
      await loadData();
      const msg = `Đã quét ${res.fetched} ưu đãi (mới: ${res.inserted}, tự lưu vào Ví: ${res.autoSavedCount}). Cảnh báo Email: ${res.alertsTriggered.length}.`;
      flashToast(`✅ ${msg}`);
      showNotice('Quét hoàn tất', msg);
    } catch (err) {
      showNotice('Lỗi quét mã', err instanceof Error ? err.message : 'Thử lại sau');
    } finally {
      setScanning(false);
    }
  };

  const handleToggleAutoSave = async () => {
    const next = !autoSaveEnabled;
    setAutoSaveEnabled(next);
    try {
      const res = await api.toggleVaultMode({ autoSaveEnabled: next });
      await loadData();
      if (next) {
        const msg =
          res.newlyAutoSaved > 0
            ? `Đã bật Tự Lưu Mã Ngon — thêm ${res.newlyAutoSaved} mã vào Ví.`
            : 'Đã bật Tự Lưu Mã Ngon (các mã đạt ngưỡng đều đã nằm trong Ví).';
        flashToast(`✅ ${msg}`);
        if (res.newlyAutoSaved > 0) showNotice('Đã bật Tự Lưu Mã Ngon', msg);
      } else {
        flashToast('⏸️ Đã tắt Tự Lưu Mã Ngon.');
      }
    } catch (err) {
      setAutoSaveEnabled(!next);
      showNotice('Lỗi', err instanceof Error ? err.message : 'Thử lại sau');
    }
  };

  const handleTogglePeakMode = async () => {
    const next = !peakModeEnabled;
    setPeakModeEnabled(next);
    try {
      await api.toggleVaultMode({ peakModeEnabled: next });
      if (next) {
        await api.triggerScan();
      }
      await loadData();
      flashToast(next ? '⚡ Đã bật Chế độ Cao Điểm (tự quét mỗi 15s).' : 'Đã tắt Chế độ Cao Điểm.');
    } catch (err) {
      setPeakModeEnabled(!next);
      showNotice('Lỗi', err instanceof Error ? err.message : 'Thử lại sau');
    }
  };

  const handleQuickSaveHot = async () => {
    try {
      const res = await api.quickSaveAllHot({ minScore: autoSaveMinScore });
      await loadData();

      const msg =
        res.autoSavedCount > 0
          ? `Đã gom thêm ${res.autoSavedCount} mã ngon (≥${autoSaveMinScore}đ) vào Ví (${res.stats.pendingClaim} chờ lưu sàn)!`
          : `Tất cả mã ngon (≥${autoSaveMinScore}đ) đều đã nằm sẵn trong Ví Mã!`;
      flashToast(`✅ ${msg}`);
      showNotice('Gom mã ngon thành công', msg);
    } catch (err) {
      showNotice('Lỗi', err instanceof Error ? err.message : 'Không thể gom mã');
    }
  };

  const handleQuickSaveEverything = async () => {
    try {
      const targetIds = vouchers.map((v) => v.id);
      const res = await api.quickSaveAllHot(
        targetIds.length > 0 ? { minScore: 0, voucherIds: targetIds } : { minScore: 0 }
      );
      await loadData();

      const msg =
        res.autoSavedCount > 0
          ? `Đã gom tất cả (+${res.autoSavedCount} mã mới) vào Ví (tổng ${res.stats.totalSaved} mã)!`
          : `Toàn bộ ${res.stats.totalSaved} mã đều đã nằm sẵn trong Ví Mã!`;
      flashToast(`✅ ${msg}`);
      showNotice('Gom tất cả mã thành công', msg);
    } catch (err) {
      showNotice('Lỗi', err instanceof Error ? err.message : 'Không thể gom mã');
    }
  };

  const count30Plus = vouchers.filter((v) => v.discountPercent >= 30).length;
  const hasActiveFilters =
    minDiscount > 0 ||
    platform !== 'all' ||
    onlyFlash ||
    onlyHot ||
    hideDemo ||
    search.trim().length > 0;

  const resetAllFilters = () => {
    setPlatform('all');
    setMinDiscount(0);
    setOnlyFlash(false);
    setOnlyHot(false);
    setHideDemo(false);
    setSearch('');
  };

  return (
    <View style={styles.container}>
      <View style={styles.heroCard}>
        <View style={styles.heroTop}>
          <View style={{ flex: 1 }}>
            <Text style={styles.heroTitle}>DealRadar Săn Mã</Text>
            <Text style={styles.heroSubtitle}>
              {health
                ? health.isSpecialSaleDay
                  ? `🎉 ${health.specialSaleLabel}`
                  : `🔥 Ngày thường (${health.ictDate}) — Vẫn tự bắt mã lớn`
                : 'Đang kiểm tra trạng thái máy chủ...'}
            </Text>
            <Text style={styles.cloudPillText}>
              {cloudRole === 'backup'
                ? '🛡️ Đang chạy Cloud #2 Dự phòng (Render)'
                : health?.nodeRole === 'backup'
                  ? '🛡️ Kết nối trực tiếp Cloud #2 Dự phòng'
                  : '☁️ Cloud #1 Chính (Hoạt động bình thường)'}
            </Text>
          </View>
          <Pressable
            onPress={handleScanNow}
            disabled={scanning}
            style={[styles.scanBtn, scanning && { opacity: 0.7 }]}
          >
            {scanning ? (
              <ActivityIndicator size="small" color="#FFF" />
            ) : (
              <Ionicons name="refresh" size={16} color="#FFF" />
            )}
            <Text style={styles.scanBtnText}>{scanning ? 'Đang quét' : 'Quét ngay'}</Text>
          </Pressable>
        </View>

        <View style={styles.statsRow}>
          <View style={styles.statBox}>
            <Text style={styles.statNumber}>{vouchers.length}</Text>
            <Text style={styles.statLabel}>Mã phù hợp</Text>
          </View>
          <View style={styles.statBox}>
            <Text style={[styles.statNumber, { color: '#FCD34D' }]}>{count30Plus}</Text>
            <Text style={styles.statLabel}>Siêu mã ≥30%</Text>
          </View>
          <View style={styles.statBox}>
            <Text style={[styles.statNumber, { color: '#6EE7B7' }]}>
              {health?.nextFlashSlot?.slot ?? '--:--'}
            </Text>
            <Text style={styles.statLabel}>Giờ vàng tới</Text>
          </View>
        </View>
      </View>

      <View style={styles.quickModeRow}>
        <Pressable
          onPress={() => void handleToggleAutoSave()}
          style={[styles.modeToggleBtn, autoSaveEnabled && styles.modeToggleAutoOn]}
        >
          <Ionicons
            name={autoSaveEnabled ? 'checkmark-circle' : 'ellipse-outline'}
            size={15}
            color={autoSaveEnabled ? '#FFF' : COLORS.textSecondary}
          />
          <Text style={[styles.modeToggleText, autoSaveEnabled && { color: '#FFF' }]}>
            🤖 Tự lưu mã ngon: {autoSaveEnabled ? 'BẬT' : 'TẮT'}
          </Text>
        </Pressable>

        <Pressable
          onPress={() => void handleTogglePeakMode()}
          style={[styles.modeToggleBtn, peakModeEnabled && styles.modeTogglePeakOn]}
        >
          <Ionicons name="flash" size={15} color={peakModeEnabled ? '#FFF' : COLORS.gold} />
          <Text style={[styles.modeToggleText, peakModeEnabled && { color: '#FFF' }]}>
            ⚡ Cao Điểm (15s): {peakModeEnabled ? 'BẬT' : 'TẮT'}
          </Text>
        </Pressable>
      </View>

      {peakModeEnabled && (
        <View style={styles.peakBanner}>
          <Text style={styles.peakBannerText}>⚡ CHẾ ĐỘ CAO ĐIỂM ĐANG BẬT — Tự quét mỗi 15s</Text>
          <View style={styles.peakBtnRow}>
            <Pressable onPress={() => void handleQuickSaveHot()} style={styles.peakBulkBtn}>
              <Text style={styles.peakBulkBtnText}>Gom mã ngon (≥{autoSaveMinScore}đ)</Text>
            </Pressable>
            <Pressable onPress={() => void handleQuickSaveEverything()} style={styles.peakAllBtn}>
              <Text style={styles.peakAllBtnText}>Gom tất cả mã</Text>
            </Pressable>
          </View>
        </View>
      )}

      {health && health.hasRealSource === false && (
        <View style={styles.demoNoticeBanner}>
          <Text style={styles.demoNoticeText}>
            ℹ️ Đang dùng dữ liệu mẫu [Demo] nên không nhập được trên sàn. Hãy gắn ACCESSTRADE_API_KEY miễn phí (xem ACCESSTRADE_GUIDE.md) để lấy mã thật!
          </Text>
        </View>
      )}

      {toastMsg && (
        <View style={styles.toastBanner}>
          <Text style={styles.toastText}>{toastMsg}</Text>
        </View>
      )}

      {error && (
        <View style={styles.errorBanner}>
          <Text style={styles.errorText}>{error}</Text>
          <Pressable onPress={onGoSettings} style={styles.errorBtn}>
            <Text style={styles.errorBtnText}>Cấu hình IP Backend</Text>
          </Pressable>
        </View>
      )}

      <View style={styles.searchRow}>
        <Ionicons name="search" size={18} color={COLORS.textMuted} />
        <TextInput
          value={search}
          onChangeText={setSearch}
          placeholder="Tìm mã Shopee, Lazada, TikTok Shop, 30%..."
          placeholderTextColor={COLORS.textMuted}
          style={styles.searchInput}
          returnKeyType="search"
        />
        {search.length > 0 && (
          <Pressable onPress={() => setSearch('')}>
            <Ionicons name="close-circle" size={18} color={COLORS.textMuted} />
          </Pressable>
        )}
      </View>

      <View style={styles.filtersGroup}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipsScroll}>
          {PLATFORM_FILTERS.map((p) => (
            <Pressable
              key={p.key}
              onPress={() => setPlatform(p.key)}
              style={[styles.chip, platform === p.key && styles.chipActive]}
            >
              <Text style={[styles.chipText, platform === p.key && styles.chipTextActive]}>{p.label}</Text>
            </Pressable>
          ))}
        </ScrollView>

        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipsScroll}>
          {DISCOUNT_FILTERS.map((d) => (
            <Pressable
              key={d.value}
              onPress={() => setMinDiscount(d.value)}
              style={[styles.chip, minDiscount === d.value && styles.chipSecondaryActive]}
            >
              <Text style={[styles.chipText, minDiscount === d.value && styles.chipTextActive]}>{d.label}</Text>
            </Pressable>
          ))}
          <Pressable
            onPress={() => setOnlyFlash((v) => !v)}
            style={[styles.chip, onlyFlash && { backgroundColor: COLORS.gold, borderColor: COLORS.gold }]}
          >
            <Text style={[styles.chipText, onlyFlash && styles.chipTextActive]}>⚡ Chỉ Giờ vàng</Text>
          </Pressable>
          <Pressable
            onPress={() => setOnlyHot((v) => !v)}
            style={[styles.chip, onlyHot && { backgroundColor: '#7C3AED', borderColor: '#7C3AED' }]}
          >
            <Text style={[styles.chipText, onlyHot && styles.chipTextActive]}>💎 Chỉ Mã Ngon</Text>
          </Pressable>
          <Pressable
            onPress={() => setHideDemo((v) => !v)}
            style={[styles.chip, hideDemo && { backgroundColor: COLORS.success, borderColor: COLORS.success }]}
          >
            <Text style={[styles.chipText, hideDemo && styles.chipTextActive]}>Ẩn mã Demo</Text>
          </Pressable>
        </ScrollView>
      </View>

      {loading ? (
        <View style={styles.centerBox}>
          <ActivityIndicator size="large" color={COLORS.primary} />
          <Text style={styles.emptyText}>Đang tải danh sách mã giảm giá...</Text>
        </View>
      ) : (
        <FlatList
          data={vouchers}
          keyExtractor={(item) => String(item.id)}
          renderItem={({ item }) => (
            <VoucherCard
              voucher={item}
              peakMode={peakModeEnabled}
              onSavedChange={() => void loadData()}
            />
          )}
          contentContainerStyle={styles.listContent}
          refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void loadData()} />}
          ListEmptyComponent={
            <View style={styles.centerBox}>
              <Ionicons name="pricetags-outline" size={40} color={COLORS.textMuted} />
              <Text style={styles.emptyText}>
                {hasActiveFilters && (health?.totalVouchers ?? 0) > 0
                  ? `Đang lọc (VD: ≥${minDiscount}%), hiện chưa có mã khớp bộ lọc này. Có thể mở về "Mọi mức" để xem toàn bộ ưu đãi đang hoạt động.`
                  : 'Chưa có mã nào khớp bộ lọc hiện tại. Nhấn "Quét ngay" hoặc hạ mức % tối thiểu.'}
              </Text>
              {hasActiveFilters && (
                <Pressable onPress={resetAllFilters} style={styles.resetFilterBtn}>
                  <Text style={styles.resetFilterBtnText}>Xem tất cả (Mọi mức)</Text>
                </Pressable>
              )}
            </View>
          }
        />
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.bg },
  heroCard: {
    backgroundColor: '#111827',
    marginHorizontal: 14,
    marginTop: 10,
    borderRadius: 18,
    padding: 16,
  },
  heroTop: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 14 },
  heroTitle: { color: '#FFFFFF', fontSize: 19, fontWeight: '800' },
  heroSubtitle: { color: '#D1D5DB', fontSize: 12, marginTop: 3 },
  cloudPillText: { color: '#93C5FD', fontSize: 11, fontWeight: '700', marginTop: 3 },
  scanBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: COLORS.primary,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
  },
  scanBtnText: { color: '#FFF', fontSize: 13, fontWeight: '700' },
  statsRow: { flexDirection: 'row', gap: 8 },
  statBox: {
    flex: 1,
    backgroundColor: '#1F2937',
    borderRadius: 10,
    paddingVertical: 8,
    paddingHorizontal: 10,
  },
  statNumber: { color: '#FFFFFF', fontSize: 17, fontWeight: '800' },
  statLabel: { color: '#9CA3AF', fontSize: 11, marginTop: 2 },
  errorBanner: {
    backgroundColor: COLORS.dangerSoft,
    borderWidth: 1,
    borderColor: '#FECACA',
    marginHorizontal: 14,
    marginTop: 10,
    borderRadius: 12,
    padding: 12,
    gap: 8,
  },
  errorText: { color: COLORS.danger, fontSize: 12, lineHeight: 17 },
  errorBtn: {
    alignSelf: 'flex-start',
    backgroundColor: COLORS.danger,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
  },
  errorBtnText: { color: '#FFF', fontSize: 12, fontWeight: '700' },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.surface,
    marginHorizontal: 14,
    marginTop: 10,
    paddingHorizontal: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    height: 42,
    gap: 8,
  },
  searchInput: { flex: 1, fontSize: 14, color: COLORS.textPrimary },
  filtersGroup: { marginTop: 8, gap: 6 },
  chipsScroll: { paddingHorizontal: 14, gap: 7 },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  chipActive: { backgroundColor: COLORS.primary, borderColor: COLORS.primary },
  chipSecondaryActive: { backgroundColor: COLORS.textPrimary, borderColor: COLORS.textPrimary },
  chipText: { fontSize: 12, fontWeight: '600', color: COLORS.textSecondary },
  chipTextActive: { color: '#FFFFFF' },
  listContent: { padding: 14, paddingBottom: 28 },
  centerBox: { alignItems: 'center', justifyContent: 'center', padding: 36, gap: 10 },
  emptyText: { color: COLORS.textMuted, fontSize: 13, textAlign: 'center', lineHeight: 19 },
  resetFilterBtn: {
    backgroundColor: COLORS.primary,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 10,
  },
  resetFilterBtnText: { color: '#FFFFFF', fontSize: 12, fontWeight: '700' },
  quickModeRow: {
    flexDirection: 'row',
    gap: 8,
    marginHorizontal: 14,
    marginTop: 8,
  },
  modeToggleBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingVertical: 9,
    paddingHorizontal: 8,
    borderRadius: 11,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  modeToggleAutoOn: { backgroundColor: COLORS.success, borderColor: COLORS.success },
  modeTogglePeakOn: { backgroundColor: COLORS.primary, borderColor: COLORS.primary },
  modeToggleText: { fontSize: 11, fontWeight: '800', color: COLORS.textPrimary },
  peakBanner: {
    backgroundColor: '#FEF3C7',
    borderWidth: 1,
    borderColor: '#F59E0B',
    marginHorizontal: 14,
    marginTop: 8,
    borderRadius: 11,
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 7,
  },
  peakBannerText: { color: '#92400E', fontSize: 11, fontWeight: '800' },
  peakBtnRow: {
    flexDirection: 'row',
    gap: 8,
  },
  peakBulkBtn: {
    flex: 1,
    alignItems: 'center',
    backgroundColor: '#111827',
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 8,
  },
  peakBulkBtnText: { color: '#FCD34D', fontSize: 11, fontWeight: '800' },
  peakAllBtn: {
    flex: 1,
    alignItems: 'center',
    backgroundColor: COLORS.indigo,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 8,
  },
  peakAllBtnText: { color: '#FFFFFF', fontSize: 11, fontWeight: '800' },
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
  demoNoticeBanner: {
    backgroundColor: '#FEF3C7',
    borderWidth: 1,
    borderColor: '#F59E0B',
    marginHorizontal: 14,
    marginTop: 8,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  demoNoticeText: { color: '#92400E', fontSize: 11, fontWeight: '700', lineHeight: 16 },
});
