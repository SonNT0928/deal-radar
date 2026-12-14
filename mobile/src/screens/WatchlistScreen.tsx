import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import * as Linking from 'expo-linking';
import { Ionicons } from '@expo/vector-icons';
import { PriceSparkline } from '../components/PriceSparkline';
import { api } from '../services/api';
import { COLORS, PLATFORM_STYLES } from '../theme';
import { AutoTrackMode, PriceSignal, WatchedProduct } from '../types';
import { showNotice } from '../utils/notifyUi';

const QUICK_TAGS = ['Công nghệ', 'Đồ cho vợ', 'Gia dụng', 'Thời trang', 'Quan tâm'];

const SIGNAL_META: Record<
  PriceSignal,
  { label: string; color: string; bg: string }
> = {
  FAKE_SALE_RISK: { label: '🔴 Sale ảo', color: '#DC2626', bg: '#FEF2F2' },
  TARGET_REACHED: { label: '🎯 Đạt mục tiêu', color: '#059669', bg: '#ECFDF5' },
  ALL_TIME_LOW: { label: '🟢 Đáy lịch sử', color: '#047857', bg: '#D1FAE5' },
  REAL_DROP: { label: '📉 Giảm thật', color: '#059669', bg: '#ECFDF5' },
  STABLE: { label: '➖ Ổn định', color: '#4B5563', bg: '#F3F4F6' },
};

const TRACK_MODE_LABELS: Record<AutoTrackMode, string> = {
  tiki_api: 'Tự động (Tiki)',
  web_meta: 'Tự động (Web)',
  accesstrade_api: 'Tự động (AccessTrade)',
  manual: 'Cập nhật tay',
};

function formatFullVnd(amount: number): string {
  return `${new Intl.NumberFormat('vi-VN').format(Math.round(amount))}đ`;
}

function parseVndInput(raw: string): number | null {
  const digits = raw.replace(/[^\d]/g, '');
  if (!digits) return null;
  const num = Number(digits);
  return Number.isFinite(num) && num > 0 ? num : null;
}

export const WatchlistScreen: React.FC<{
  onDealCountChange?: (count: number) => void;
}> = ({ onDealCountChange }) => {
  const [items, setItems] = useState<WatchedProduct[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [selectedTag, setSelectedTag] = useState<string>('all');
  const [summary, setSummary] = useState({
    total: 0,
    realDropCount: 0,
    fakeSaleCount: 0,
    targetReachedCount: 0,
  });
  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(false);

  const [showAddForm, setShowAddForm] = useState(false);
  const [urlInput, setUrlInput] = useState('');
  const [nameInput, setNameInput] = useState('');
  const [priceInput, setPriceInput] = useState('');
  const [targetInput, setTargetInput] = useState('');
  const [tagInput, setTagInput] = useState('Quan tâm');
  const [inspectedMode, setInspectedMode] = useState<AutoTrackMode | null>(null);
  const [inspectNote, setInspectNote] = useState<string | null>(null);
  const [inspectSuccess, setInspectSuccess] = useState(false);
  const [inspecting, setInspecting] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const [expandedHistoryIds, setExpandedHistoryIds] = useState<Record<number, boolean>>({});
  const [compareOpenIds, setCompareOpenIds] = useState<Record<number, boolean>>({});
  const [recordingId, setRecordingId] = useState<number | null>(null);
  const [quickPriceText, setQuickPriceText] = useState('');
  const [savingPriceId, setSavingPriceId] = useState<number | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);

  const loadData = useCallback(async () => {
    try {
      const res = await api.getWatchlist({
        tag: selectedTag === 'all' ? undefined : selectedTag,
      });
      setItems(res.items);
      setTags(res.tags);
      setSummary(res.summary);
      onDealCountChange?.(res.summary.realDropCount + res.summary.targetReachedCount);
    } catch (err) {
      showNotice('Lỗi tải Watchlist', err instanceof Error ? err.message : 'Không kết nối được backend');
    } finally {
      setLoading(false);
    }
  }, [onDealCountChange, selectedTag]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleCheckNow = async () => {
    setChecking(true);
    try {
      const res = await api.checkWatchlistNow();
      await loadData();
      showNotice(
        'Đã kiểm tra giá',
        `Đã quét ${res.checkedCount} sản phẩm tự động Tiki / Web ngoài / AccessTrade (${res.updatedCount} cập nhật mới).${res.alertTriggered ? '\nĐã gửi email cảnh báo giá giảm!' : ''}`
      );
    } catch (err) {
      showNotice('Lỗi quét giá', err instanceof Error ? err.message : 'Không quét được giá');
    } finally {
      setChecking(false);
    }
  };

  const handleInspectUrl = async () => {
    const cleanUrl = urlInput.trim();
    if (!cleanUrl.startsWith('http://') && !cleanUrl.startsWith('https://')) {
      setInspectSuccess(false);
      setInspectNote('Vui lòng dán link bắt đầu bằng https:// hoặc http://.');
      return;
    }

    setInspecting(true);
    setInspectNote(null);
    try {
      const res = await api.inspectWatchlistUrl(cleanUrl);
      const nextName = res.name || res.suggestedName;
      if (!nameInput.trim() && nextName) {
        setNameInput(nextName);
      }
      if (res.priceVnd && res.priceVnd > 0) {
        setPriceInput(String(res.priceVnd));
      }
      setInspectedMode(res.autoTrackMode);
      setInspectSuccess(res.autoFetched);
      setInspectNote(res.note);
    } catch (err) {
      setInspectSuccess(false);
      setInspectNote(
        err instanceof Error ? err.message : 'Không kiểm tra được link. Bạn có thể tự nhập tên & giá bên dưới.'
      );
    } finally {
      setInspecting(false);
    }
  };

  const handleAddProduct = async () => {
    const cleanUrl = urlInput.trim();
    if (!cleanUrl.startsWith('http://') && !cleanUrl.startsWith('https://')) {
      showNotice('Thiếu link hợp lệ', 'Vui lòng dán link sản phẩm bắt đầu bằng https:// hoặc http://.');
      return;
    }

    let resolvedName = nameInput.trim() || undefined;
    let parsedPrice = parseVndInput(priceInput);
    const parsedTarget = parseVndInput(targetInput);
    let resolvedMode = inspectedMode ?? undefined;

    setSubmitting(true);
    try {
      if (!parsedPrice) {
        const inspectRes = await api.inspectWatchlistUrl(cleanUrl);
        if (!resolvedName && (inspectRes.name || inspectRes.suggestedName)) {
          resolvedName = inspectRes.name || inspectRes.suggestedName;
          setNameInput(resolvedName);
        }
        if (inspectRes.priceVnd && inspectRes.priceVnd > 0) {
          parsedPrice = inspectRes.priceVnd;
          setPriceInput(String(parsedPrice));
        }
        resolvedMode = inspectRes.autoTrackMode;
        setInspectedMode(inspectRes.autoTrackMode);

        if (!parsedPrice) {
          setInspectSuccess(false);
          setInspectNote(inspectRes.note);
          setSubmitting(false);
          return;
        }
      }

      const res = await api.addWatchedProduct({
        productUrl: cleanUrl,
        name: resolvedName,
        currentPriceVnd: parsedPrice ?? undefined,
        targetPriceVnd: parsedTarget,
        categoryTag: tagInput.trim() || 'Quan tâm',
        autoTrackMode: resolvedMode,
      });
      setUrlInput('');
      setNameInput('');
      setPriceInput('');
      setTargetInput('');
      setInspectedMode(null);
      setInspectNote(null);
      setInspectSuccess(false);
      setShowAddForm(false);
      await loadData();
      showNotice(
        'Đã thêm theo dõi',
        res.autoFetched
          ? `Đã tự động lấy tên & giá (${formatFullVnd(res.item.currentPriceVnd)}) — chế độ ${TRACK_MODE_LABELS[res.item.autoTrackMode]}.`
          : `Đã lưu "${res.item.name}" ở mức ${formatFullVnd(res.item.currentPriceVnd)}.`
      );
    } catch (err) {
      showNotice('Không thêm được', err instanceof Error ? err.message : 'Vui lòng kiểm tra lại link hoặc giá');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveNewPrice = async (item: WatchedProduct) => {
    const nextPrice = parseVndInput(quickPriceText);
    if (!nextPrice || nextPrice < 1000) {
      showNotice('Giá không hợp lệ', 'Vui lòng nhập giá từ 1.000đ trở lên (ví dụ 3799000).');
      return;
    }

    setSavingPriceId(item.id);
    try {
      const res = await api.recordWatchedPrice(item.id, nextPrice);
      setRecordingId(null);
      setQuickPriceText('');
      await loadData();
      const label = SIGNAL_META[res.item.signal]?.label ?? res.item.signal;
      showNotice(
        'Đã cập nhật giá mới',
        `${label}: ${res.item.signalReason}${res.alertTriggered ? '\n\n📩 Đã kích hoạt cảnh báo Email/Push!' : ''}`
      );
    } catch (err) {
      showNotice('Lỗi cập nhật giá', err instanceof Error ? err.message : 'Không lưu được giá mới');
    } finally {
      setSavingPriceId(null);
    }
  };

  const handleCopyVoucherAndOpen = async (item: WatchedProduct) => {
    if (item.bestVoucher && item.bestVoucher.code !== 'AUTO_APPLY') {
      try {
        await Clipboard.setStringAsync(item.bestVoucher.code);
      } catch {
        // Ignore clipboard denial on web in-app browsers
      }
    }
    try {
      await Linking.openURL(item.productUrl);
    } catch {
      showNotice('Không mở được link', 'Vui lòng kiểm tra lại đường dẫn sản phẩm.');
    }
  };

  const handleDelete = async (id: number) => {
    if (confirmDeleteId !== id) {
      setConfirmDeleteId(id);
      return;
    }
    try {
      await api.deleteWatchedProduct(id);
      setConfirmDeleteId(null);
      await loadData();
    } catch (err) {
      showNotice('Lỗi xóa', err instanceof Error ? err.message : 'Không xóa được sản phẩm');
    }
  };

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color={COLORS.primary} />
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.listContent}
        refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void loadData()} />}
      >
        <View style={styles.headerWrap}>
          <View style={styles.summaryCard}>
            <View style={styles.summaryTopRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.summaryTitle}>Radar Lịch Sử Giá</Text>
                <Text style={styles.summarySub}>
                  Lật tẩy đôn giá Sale ảo & ghép voucher ngon nhất khi chốt đơn
                </Text>
              </View>
              <Pressable
                onPress={() => setShowAddForm((prev) => !prev)}
                style={styles.addToggleBtn}
              >
                <Ionicons name={showAddForm ? 'close' : 'add'} size={16} color="#FFF" />
                <Text style={styles.addToggleText}>{showAddForm ? 'Đóng' : 'Thêm SP'}</Text>
              </Pressable>
            </View>

            <View style={styles.statsRow}>
              <View style={styles.statPill}>
                <Text style={styles.statValue}>{summary.total}</Text>
                <Text style={styles.statLabel}>Đang theo dõi</Text>
              </View>
              <View style={[styles.statPill, { backgroundColor: COLORS.successSoft }]}>
                <Text style={[styles.statValue, { color: COLORS.success }]}>
                  {summary.realDropCount + summary.targetReachedCount}
                </Text>
                <Text style={styles.statLabel}>Giảm thật / Đạt</Text>
              </View>
              <View style={[styles.statPill, { backgroundColor: COLORS.dangerSoft }]}>
                <Text style={[styles.statValue, { color: COLORS.danger }]}>{summary.fakeSaleCount}</Text>
                <Text style={styles.statLabel}>Nguy cơ Sale ảo</Text>
              </View>
            </View>

            <Pressable
              onPress={() => void handleCheckNow()}
              disabled={checking}
              style={[styles.scanBtn, checking && { opacity: 0.6 }]}
            >
              <Ionicons name="sync" size={15} color={COLORS.primary} />
              <Text style={styles.scanBtnText}>
                {checking ? 'Đang quét giá Tiki / Web ngoài...' : 'Quét giá tự động ngay'}
              </Text>
            </Pressable>
          </View>

          {showAddForm && (
            <View style={styles.formCard}>
              <Text style={styles.formHeading}>Thêm sản phẩm vào Watchlist</Text>
              <Text style={styles.formHint}>
                Hỗ trợ Shopee, Lazada, TikTok Shop, Tiki và mọi website bán hàng bên ngoài (CellphoneS, TGDD, FPT Shop, Hasaki...). Tự đọc giá 24/7 cho Tiki, Web công khai (JSON-LD/OG) và AccessTrade; không đụng tài khoản cá nhân để tránh khóa nick.
              </Text>

              <Text style={styles.inputLabel}>Link sản phẩm *</Text>
              <TextInput
                value={urlInput}
                onChangeText={(txt) => {
                  setUrlInput(txt);
                  if (inspectedMode) setInspectedMode(null);
                  if (inspectNote) setInspectNote(null);
                }}
                placeholder="Dán link Shopee / Lazada / Tiki / TikTok / Web ngoài..."
                placeholderTextColor={COLORS.textMuted}
                autoCapitalize="none"
                autoCorrect={false}
                style={styles.input}
              />

              <Pressable
                onPress={() => void handleInspectUrl()}
                disabled={inspecting}
                style={[styles.inspectBtn, inspecting && { opacity: 0.6 }]}
              >
                <Ionicons name="sparkles-outline" size={15} color={COLORS.indigo} />
                <Text style={styles.inspectBtnText}>
                  {inspecting ? 'Đang đọc tên & giá từ link...' : '✨ Tự lấy tên & giá từ link'}
                </Text>
              </Pressable>

              {inspectNote ? (
                <View
                  style={[
                    styles.inspectBanner,
                    { backgroundColor: inspectSuccess ? COLORS.successSoft : COLORS.goldSoft },
                  ]}
                >
                  <Text
                    style={[
                      styles.inspectBannerText,
                      { color: inspectSuccess ? '#065F46' : '#92400E' },
                    ]}
                  >
                    {inspectNote}
                  </Text>
                </View>
              ) : null}

              <Text style={styles.inputLabel}>Tên sản phẩm (tự điền từ link nếu bỏ trống)</Text>
              <TextInput
                value={nameInput}
                onChangeText={setNameInput}
                placeholder="VD: Tai nghe AirPods 5 / Nồi chiên..."
                placeholderTextColor={COLORS.textMuted}
                style={styles.input}
              />

              <View style={styles.rowInputs}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.inputLabel}>Giá hiện tại (VNĐ)</Text>
                  <TextInput
                    value={priceInput}
                    onChangeText={setPriceInput}
                    placeholder="VD: 4299000"
                    placeholderTextColor={COLORS.textMuted}
                    keyboardType="numeric"
                    style={styles.input}
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.inputLabel}>Giá mục tiêu (VNĐ)</Text>
                  <TextInput
                    value={targetInput}
                    onChangeText={setTargetInput}
                    placeholder="VD: 3800000"
                    placeholderTextColor={COLORS.textMuted}
                    keyboardType="numeric"
                    style={styles.input}
                  />
                </View>
              </View>

              <Text style={styles.inputLabel}>Nhóm sản phẩm</Text>
              <ScrollView
                horizontal
                keyboardShouldPersistTaps="handled"
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.chipsRow}
              >
                {QUICK_TAGS.map((t) => {
                  const active = tagInput === t;
                  return (
                    <Pressable
                      key={t}
                      onPress={() => setTagInput(t)}
                      style={[styles.tagChip, active && styles.tagChipActive]}
                    >
                      <Text style={[styles.tagChipText, active && styles.tagChipTextActive]}>{t}</Text>
                    </Pressable>
                  );
                })}
              </ScrollView>

              <Pressable
                onPress={() => void handleAddProduct()}
                disabled={submitting}
                style={[styles.submitBtn, submitting && { opacity: 0.6 }]}
              >
                <Text style={styles.submitBtnText}>
                  {submitting ? 'Đang lưu & kiểm tra...' : 'Lưu vào theo dõi'}
                </Text>
              </Pressable>
            </View>
          )}

          {tags.length > 0 && (
            <ScrollView
              horizontal
              keyboardShouldPersistTaps="handled"
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.filterRow}
            >
              <Pressable
                onPress={() => setSelectedTag('all')}
                style={[styles.tagChip, selectedTag === 'all' && styles.tagChipActive]}
              >
                <Text style={[styles.tagChipText, selectedTag === 'all' && styles.tagChipTextActive]}>
                  Tất cả ({summary.total})
                </Text>
              </Pressable>
              {tags.map((t) => {
                const active = selectedTag === t;
                return (
                  <Pressable
                    key={t}
                    onPress={() => setSelectedTag(t)}
                    style={[styles.tagChip, active && styles.tagChipActive]}
                  >
                    <Text style={[styles.tagChipText, active && styles.tagChipTextActive]}>{t}</Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          )}
        </View>

        {items.length === 0 ? (
          <View style={styles.emptyBox}>
            <Ionicons name="trending-down-outline" size={40} color={COLORS.textMuted} />
            <Text style={styles.emptyText}>
              Chưa có sản phẩm nào trong Watchlist. Bấm "Thêm SP" phía trên để dán link Shopee, Lazada, TikTok, Tiki hoặc web ngoài!
            </Text>
          </View>
        ) : (
          items.map((item) => {
            const plat = PLATFORM_STYLES[item.platform] ?? PLATFORM_STYLES.other;
            const sig = SIGNAL_META[item.signal] ?? SIGNAL_META.STABLE;
            const isHistoryOpen = Boolean(expandedHistoryIds[item.id]);
            const isCompareOpen = Boolean(compareOpenIds[item.id]);
            const isRecording = recordingId === item.id;

            const deltaText =
              item.lastChangePercent !== null
                ? `${item.lastChangePercent > 0 ? '↑' : '↓'}${Math.abs(item.lastChangePercent)}%`
                : null;
            const deltaUp = (item.lastChangePercent ?? 0) > 0;

            return (
              <View key={item.id} style={styles.card}>
                <View style={styles.cardTop}>
                  <View style={styles.badgeGroup}>
                    <View style={[styles.badge, { backgroundColor: plat.bg }]}>
                      <Text style={[styles.badgeText, { color: plat.color }]}>{plat.name}</Text>
                    </View>
                    <View style={[styles.badge, { backgroundColor: COLORS.indigoSoft }]}>
                      <Text style={[styles.badgeText, { color: COLORS.indigo }]}>{item.categoryTag}</Text>
                    </View>
                    <View style={[styles.badge, { backgroundColor: sig.bg }]}>
                      <Text style={[styles.badgeText, { color: sig.color }]}>{sig.label}</Text>
                    </View>
                  </View>
                  <Text style={styles.trackModeText}>
                    {TRACK_MODE_LABELS[item.autoTrackMode] ?? 'Cập nhật tay'}
                  </Text>
                </View>

                <Text style={styles.productName}>{item.name}</Text>
                <Text style={[styles.signalReason, { color: sig.color }]}>{item.signalReason}</Text>

                <View style={styles.priceHero}>
                  <View style={styles.priceMainRow}>
                    <Text style={styles.priceNow}>{formatFullVnd(item.currentPriceVnd)}</Text>
                    {deltaText ? (
                      <View
                        style={[
                          styles.deltaPill,
                          { backgroundColor: deltaUp ? COLORS.dangerSoft : COLORS.successSoft },
                        ]}
                      >
                        <Text
                          style={[
                            styles.deltaText,
                            { color: deltaUp ? COLORS.danger : COLORS.success },
                          ]}
                        >
                          {deltaText}
                        </Text>
                      </View>
                    ) : null}
                  </View>
                  <Text style={styles.miniStats}>
                    Đáy: {formatFullVnd(item.lowestPriceVnd)} • TB: {formatFullVnd(item.averagePriceVnd)}
                    {item.targetPriceVnd ? ` • Mục tiêu: ${formatFullVnd(item.targetPriceVnd)}` : ''}
                  </Text>
                </View>

                {item.history.length >= 2 && (
                  <PriceSparkline
                    history={item.history}
                    lowestPriceVnd={item.lowestPriceVnd}
                    highestPriceVnd={item.highestPriceVnd}
                    targetPriceVnd={item.targetPriceVnd}
                  />
                )}

                {item.bestVoucher && (
                  <View style={styles.comboBox}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.comboTitle}>
                        🎟️ Mã {item.bestVoucher.code} (-{item.bestVoucher.discountPercent}%)
                      </Text>
                      <Text style={styles.comboSub}>
                        Tiết kiệm ~{formatFullVnd(item.bestVoucher.estimatedDiscountVnd)} → Giá còn{' '}
                        <Text style={styles.comboFinal}>
                          {formatFullVnd(item.bestVoucher.estimatedFinalPriceVnd)}
                        </Text>
                      </Text>
                    </View>
                    <Pressable
                      onPress={() => void handleCopyVoucherAndOpen(item)}
                      style={styles.comboBtn}
                    >
                      <Text style={styles.comboBtnText}>Copy mã & Mở SP</Text>
                    </Pressable>
                  </View>
                )}

                {isRecording && (
                  <View style={styles.quickPriceBox}>
                    <TextInput
                      value={quickPriceText}
                      onChangeText={setQuickPriceText}
                      placeholder="Nhập giá hôm nay (VD: 3799000)"
                      placeholderTextColor={COLORS.textMuted}
                      keyboardType="numeric"
                      style={[styles.input, { flex: 1, marginBottom: 0 }]}
                    />
                    <Pressable
                      onPress={() => void handleSaveNewPrice(item)}
                      disabled={savingPriceId === item.id}
                      style={styles.quickSaveBtn}
                    >
                      <Text style={styles.quickSaveText}>
                        {savingPriceId === item.id ? '...' : 'Lưu'}
                      </Text>
                    </Pressable>
                  </View>
                )}

                <View style={styles.actionsRow}>
                  <Pressable
                    onPress={() => {
                      setRecordingId(isRecording ? null : item.id);
                      setQuickPriceText('');
                    }}
                    style={styles.actionBtn}
                  >
                    <Ionicons name="create-outline" size={14} color={COLORS.primary} />
                    <Text style={[styles.actionBtnText, { color: COLORS.primary }]}>+ Ghi giá mới</Text>
                  </Pressable>

                  <Pressable
                    onPress={() =>
                      setExpandedHistoryIds((prev) => ({ ...prev, [item.id]: !prev[item.id] }))
                    }
                    style={styles.actionBtn}
                  >
                    <Ionicons name="time-outline" size={14} color={COLORS.textSecondary} />
                    <Text style={styles.actionBtnText}>Lịch sử ({item.history.length})</Text>
                  </Pressable>

                  <Pressable
                    onPress={() =>
                      setCompareOpenIds((prev) => ({ ...prev, [item.id]: !prev[item.id] }))
                    }
                    style={styles.actionBtn}
                  >
                    <Ionicons name="swap-horizontal-outline" size={14} color={COLORS.gold} />
                    <Text style={[styles.actionBtnText, { color: COLORS.gold }]}>So giá</Text>
                  </Pressable>

                  <Pressable onPress={() => void Linking.openURL(item.productUrl)} style={styles.actionBtn}>
                    <Ionicons name="open-outline" size={14} color={COLORS.indigo} />
                    <Text style={[styles.actionBtnText, { color: COLORS.indigo }]}>Mở SP</Text>
                  </Pressable>

                  <Pressable onPress={() => void handleDelete(item.id)} style={styles.actionBtn}>
                    <Ionicons name="trash-outline" size={14} color={COLORS.danger} />
                    <Text style={[styles.actionBtnText, { color: COLORS.danger }]}>
                      {confirmDeleteId === item.id ? 'Xác nhận xóa?' : 'Xóa'}
                    </Text>
                  </Pressable>
                </View>

                {isCompareOpen && (
                  <View style={styles.compareBox}>
                    <Text style={styles.compareLabel}>So giá nhanh trên các sàn:</Text>
                    <View style={styles.compareRow}>
                      {[
                        {
                          label: 'Shopee',
                          url: `https://shopee.vn/search?keyword=${encodeURIComponent(item.name)}`,
                          color: '#EE4D2D',
                        },
                        {
                          label: 'Lazada',
                          url: `https://www.lazada.vn/catalog/?q=${encodeURIComponent(item.name)}`,
                          color: '#0F146D',
                        },
                        {
                          label: 'Tiki',
                          url: `https://tiki.vn/search?q=${encodeURIComponent(item.name)}`,
                          color: '#1A94FF',
                        },
                        {
                          label: 'Google',
                          url: `https://www.google.com/search?tbm=shop&q=${encodeURIComponent(item.name)}`,
                          color: '#059669',
                        },
                      ].map((target) => (
                        <Pressable
                          key={target.label}
                          onPress={() => void Linking.openURL(target.url)}
                          style={[styles.comparePill, { borderColor: target.color }]}
                        >
                          <Text style={[styles.comparePillText, { color: target.color }]}>
                            {target.label} ↗
                          </Text>
                        </Pressable>
                      ))}
                    </View>
                  </View>
                )}

                {isHistoryOpen && (
                  <View style={styles.historyBox}>
                    {item.history.map((h) => {
                      const hasDelta = h.deltaPercent !== null && h.deltaVnd !== null;
                      const isUp = (h.deltaVnd ?? 0) > 0;
                      return (
                        <View key={h.id} style={styles.historyRow}>
                          <Text style={styles.historyDate}>{h.recordedDate}</Text>
                          <Text style={styles.historyPrice}>{formatFullVnd(h.priceVnd)}</Text>
                          <Text
                            style={[
                              styles.historyDelta,
                              hasDelta
                                ? { color: isUp ? COLORS.danger : COLORS.success }
                                : { color: COLORS.textMuted },
                            ]}
                          >
                            {hasDelta
                              ? `${isUp ? '+' : ''}${formatFullVnd(h.deltaVnd ?? 0)} (${isUp ? '↑' : '↓'}${Math.abs(h.deltaPercent ?? 0)}%)`
                              : 'Khởi tạo'}
                          </Text>
                        </View>
                      );
                    })}
                  </View>
                )}
              </View>
            );
          })
        )}
      </ScrollView>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.bg },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  listContent: { padding: 14, paddingBottom: 32 },
  headerWrap: { gap: 10, marginBottom: 10 },
  summaryCard: {
    backgroundColor: COLORS.surface,
    borderRadius: 14,
    padding: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    gap: 10,
  },
  summaryTopRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  summaryTitle: { fontSize: 16, fontWeight: '800', color: COLORS.textPrimary },
  summarySub: { fontSize: 12, color: COLORS.textSecondary, marginTop: 2 },
  addToggleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: COLORS.primary,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
  },
  addToggleText: { color: '#FFF', fontSize: 12, fontWeight: '800' },
  statsRow: { flexDirection: 'row', gap: 8 },
  statPill: {
    flex: 1,
    backgroundColor: COLORS.surfaceMuted,
    borderRadius: 10,
    padding: 8,
    alignItems: 'center',
  },
  statValue: { fontSize: 16, fontWeight: '800', color: COLORS.textPrimary },
  statLabel: { fontSize: 10, color: COLORS.textSecondary, marginTop: 2 },
  scanBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 9,
    borderRadius: 10,
    backgroundColor: COLORS.primarySoft,
  },
  scanBtnText: { fontSize: 12, fontWeight: '700', color: COLORS.primary },
  formCard: {
    backgroundColor: COLORS.surface,
    borderRadius: 14,
    padding: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  formHeading: { fontSize: 14, fontWeight: '800', color: COLORS.textPrimary, marginBottom: 4 },
  formHint: { fontSize: 11, color: COLORS.textSecondary, lineHeight: 16, marginBottom: 10 },
  inputLabel: { fontSize: 11, fontWeight: '700', color: COLORS.textSecondary, marginBottom: 4 },
  input: {
    backgroundColor: COLORS.surfaceMuted,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 13,
    color: COLORS.textPrimary,
    marginBottom: 8,
  },
  inspectBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: COLORS.indigoSoft,
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderRadius: 10,
    marginBottom: 10,
  },
  inspectBtnText: { fontSize: 12, fontWeight: '700', color: COLORS.indigo },
  inspectBanner: {
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
    marginBottom: 10,
  },
  inspectBannerText: { fontSize: 11, lineHeight: 16, fontWeight: '600' },
  rowInputs: { flexDirection: 'row', gap: 8 },
  chipsRow: { gap: 6, paddingBottom: 10 },
  filterRow: { gap: 6 },
  tagChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  tagChipActive: { backgroundColor: COLORS.primary, borderColor: COLORS.primary },
  tagChipText: { fontSize: 11, fontWeight: '600', color: COLORS.textSecondary },
  tagChipTextActive: { color: '#FFF', fontWeight: '700' },
  submitBtn: {
    backgroundColor: COLORS.success,
    paddingVertical: 11,
    borderRadius: 10,
    alignItems: 'center',
  },
  submitBtnText: { color: '#FFF', fontSize: 13, fontWeight: '800' },
  card: {
    backgroundColor: COLORS.surface,
    borderRadius: 14,
    padding: 14,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: COLORS.border,
    gap: 8,
  },
  cardTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 6 },
  badgeGroup: { flexDirection: 'row', flexWrap: 'wrap', gap: 5, flex: 1 },
  badge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999 },
  badgeText: { fontSize: 10, fontWeight: '700' },
  trackModeText: { fontSize: 10, color: COLORS.textMuted, fontWeight: '600' },
  productName: { fontSize: 14, fontWeight: '800', color: COLORS.textPrimary, lineHeight: 19 },
  signalReason: { fontSize: 12, fontWeight: '600' },
  priceHero: {
    backgroundColor: COLORS.surfaceMuted,
    borderRadius: 10,
    padding: 10,
    gap: 4,
  },
  priceMainRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  priceNow: { fontSize: 18, fontWeight: '900', color: COLORS.textPrimary },
  deltaPill: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999 },
  deltaText: { fontSize: 11, fontWeight: '800' },
  miniStats: { fontSize: 11, color: COLORS.textSecondary },
  comboBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: COLORS.successSoft,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: '#10B981',
    borderRadius: 10,
    padding: 10,
  },
  comboTitle: { fontSize: 12, fontWeight: '800', color: '#065F46' },
  comboSub: { fontSize: 11, color: '#047857', marginTop: 2 },
  comboFinal: { fontWeight: '900', color: COLORS.danger },
  comboBtn: {
    backgroundColor: COLORS.success,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 8,
  },
  comboBtnText: { color: '#FFF', fontSize: 11, fontWeight: '800' },
  quickPriceBox: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  quickSaveBtn: {
    backgroundColor: COLORS.primary,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 10,
  },
  quickSaveText: { color: '#FFF', fontSize: 12, fontWeight: '800' },
  actionsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingTop: 2 },
  actionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 8,
    backgroundColor: COLORS.surfaceMuted,
  },
  actionBtnText: { fontSize: 11, fontWeight: '700', color: COLORS.textSecondary },
  compareBox: {
    backgroundColor: COLORS.surfaceMuted,
    borderRadius: 10,
    padding: 8,
    gap: 6,
  },
  compareLabel: { fontSize: 11, fontWeight: '700', color: COLORS.textSecondary },
  compareRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  comparePill: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  comparePillText: { fontSize: 11, fontWeight: '700' },
  historyBox: {
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    paddingTop: 8,
    gap: 5,
  },
  historyRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  historyDate: { fontSize: 11, color: COLORS.textMuted, width: 84 },
  historyPrice: { fontSize: 12, fontWeight: '700', color: COLORS.textPrimary },
  historyDelta: { fontSize: 11, fontWeight: '600', textAlign: 'right', flex: 1 },
  emptyBox: { alignItems: 'center', padding: 36, gap: 10 },
  emptyText: { fontSize: 13, color: COLORS.textMuted, textAlign: 'center', lineHeight: 19 },
});
