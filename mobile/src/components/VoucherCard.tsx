import React, { useEffect, useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { Ionicons } from '@expo/vector-icons';
import { api } from '../services/api';
import { scheduleFlashReminder } from '../services/notifications';
import { claimVoucherOneTap } from '../services/platformLinks';
import { COLORS, PLATFORM_STYLES, formatVndShort } from '../theme';
import { ClaimStatus, HotTier, Voucher } from '../types';
import { showNotice } from '../utils/notifyUi';

interface Props {
  voucher: Voucher;
  peakMode?: boolean;
  onSavedChange?: () => void;
}

const HOT_BADGE_MAP: Record<HotTier, { label: string; bg: string; color: string } | null> = {
  SUPER_HOT: { label: '💎 Siêu Ngon', bg: '#7C3AED', color: '#FFFFFF' },
  HOT: { label: '🔥 Mã Ngon', bg: '#DC2626', color: '#FFFFFF' },
  GOOD: { label: '👍 Tốt', bg: '#059669', color: '#FFFFFF' },
  NORMAL: null,
};

export const VoucherCard: React.FC<Props> = ({ voucher, peakMode = false, onSavedChange }) => {
  const [copied, setCopied] = useState(false);
  const [localSavedStatus, setLocalSavedStatus] = useState<ClaimStatus | null | undefined>(
    voucher.savedStatus
  );

  useEffect(() => {
    setLocalSavedStatus(voucher.savedStatus);
  }, [voucher.savedStatus]);
  const pStyle = PLATFORM_STYLES[voucher.platform] ?? PLATFORM_STYLES.other;
  const currentSaved = localSavedStatus !== undefined ? localSavedStatus : voucher.savedStatus;
  const hotMeta = HOT_BADGE_MAP[voucher.hotTier];

  const handleCopy = async () => {
    await Clipboard.setStringAsync(voucher.code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleOneTapClaim = async () => {
    const res = await claimVoucherOneTap(voucher);
    setLocalSavedStatus('claimed_on_platform');
    onSavedChange?.();
    if (!res.opened) {
      Alert.alert(
        res.copiedCode ? `Đã chép mã ${voucher.code}` : 'Không mở được sàn',
        voucher.affiliateUrl
      );
    }
  };

  const handleToggleVault = async () => {
    try {
      if (currentSaved) {
        await api.removeFromVault(voucher.id);
        setLocalSavedStatus(null);
      } else {
        await api.saveToVault(voucher.id, peakMode ? 'peak_quick' : 'manual');
        setLocalSavedStatus('saved');
      }
      onSavedChange?.();
    } catch (err) {
      Alert.alert('Lỗi Ví Mã', err instanceof Error ? err.message : 'Thử lại sau');
    }
  };

  const handleRemind = async () => {
    const startsAt = new Date(voucher.startsAt);
    const target = startsAt.getTime() > Date.now() ? startsAt : new Date(Date.now() + 60_000);
    const res = await scheduleFlashReminder({
      title: `⚡ Sắp mở mã -${voucher.discountPercent}% (${pStyle.name})`,
      body: `Mã ${voucher.code}: ${voucher.title}`,
      targetDate: target,
      minutesBefore: 5,
    });

    if (res.ok && res.scheduledAt) {
      const hh = String(res.scheduledAt.getHours()).padStart(2, '0');
      const mm = String(res.scheduledAt.getMinutes()).padStart(2, '0');
      Alert.alert('Đã đặt lịch nhắc', `Sẽ báo lúc ${hh}:${mm} trước khi hết lượt.`);
    } else {
      Alert.alert('Thông báo', res.reason ?? 'Không thể đặt lịch nhắc.');
    }
  };

  const handleFeedback = async (status: 'working' | 'exhausted') => {
    try {
      await api.reportVoucherFeedback(voucher.id, status);
      onSavedChange?.();
      if (status === 'working') {
        showNotice('Cảm ơn bạn', `Đã xác nhận mã ${voucher.code} còn dùng được!`);
      } else {
        showNotice('Đã ẩn mã hết lượt', `Mã ${voucher.code} đã được đánh dấu hết lượt và ẩn khỏi danh sách.`);
      }
    } catch (err) {
      showNotice('Lỗi', err instanceof Error ? err.message : 'Không gửi được phản hồi');
    }
  };

  const expiresDate = new Date(voucher.expiresAt);
  const expText = `${String(expiresDate.getHours()).padStart(2, '0')}:${String(
    expiresDate.getMinutes()
  ).padStart(2, '0')} ${String(expiresDate.getDate()).padStart(2, '0')}/${String(
    expiresDate.getMonth() + 1
  ).padStart(2, '0')}`;

  return (
    <View style={styles.card}>
      <View style={styles.topRow}>
        <View style={styles.badgesWrap}>
          <View style={[styles.platformBadge, { backgroundColor: pStyle.color }]}>
            <Text style={styles.platformBadgeText}>{pStyle.name}</Text>
          </View>
          {hotMeta && (
            <View style={[styles.tagChip, { backgroundColor: hotMeta.bg }]}>
              <Text style={[styles.tagChipText, { color: hotMeta.color }]}>
                {hotMeta.label} {voucher.hotScore}đ
              </Text>
            </View>
          )}
          {voucher.isFlashHour && (
            <View style={[styles.tagChip, { backgroundColor: COLORS.goldSoft }]}>
              <Text style={[styles.tagChipText, { color: COLORS.gold }]}>
                ⚡ Giờ vàng {voucher.flashSlot ?? ''}
              </Text>
            </View>
          )}
          {currentSaved && (
            <View
              style={[
                styles.tagChip,
                {
                  backgroundColor:
                    currentSaved === 'claimed_on_platform' ? COLORS.successSoft : COLORS.indigoSoft,
                },
              ]}
            >
              <Text
                style={[
                  styles.tagChipText,
                  {
                    color: currentSaved === 'claimed_on_platform' ? COLORS.success : COLORS.indigo,
                  },
                ]}
              >
                {currentSaved === 'claimed_on_platform' ? '✅ Đã lưu sàn' : '✓ Trong Ví'}
              </Text>
            </View>
          )}
          {voucher.isDemo && (
            <View style={[styles.tagChip, { backgroundColor: '#F3F4F6' }]}>
              <Text style={[styles.tagChipText, { color: COLORS.textMuted }]}>Demo</Text>
            </View>
          )}
        </View>

        <View style={styles.discountBox}>
          <Text style={styles.discountText}>-{voucher.discountPercent}%</Text>
        </View>
      </View>

      <Text style={styles.title}>{voucher.title}</Text>
      {voucher.description ? <Text style={styles.description}>{voucher.description}</Text> : null}

      {voucher.hotReasons && voucher.hotReasons.length > 0 && (
        <View style={styles.reasonsRow}>
          {voucher.hotReasons.slice(0, 3).map((r, idx) => (
            <View key={idx} style={styles.reasonChip}>
              <Text style={styles.reasonText}>• {r}</Text>
            </View>
          ))}
        </View>
      )}

      <View style={styles.metaRow}>
        <Text style={styles.metaText}>
          Tối đa: <Text style={styles.metaBold}>{formatVndShort(voucher.maxDiscountVnd)}</Text>
        </Text>
        <Text style={styles.metaDot}>•</Text>
        <Text style={styles.metaText}>
          Đơn từ: <Text style={styles.metaBold}>{voucher.minOrderVnd ? formatVndShort(voucher.minOrderVnd) : '0đ'}</Text>
        </Text>
        <Text style={styles.metaDot}>•</Text>
        <Text style={styles.metaText}>Hạn: {expText}</Text>
      </View>

      {(() => {
        const avail = voucher.availabilityStatus ?? 'active';
        const seenMin = Math.max(
          0,
          Math.floor((Date.now() - new Date(voucher.lastSeenAt).getTime()) / 60_000)
        );
        const remainText =
          voucher.remainingRatio !== null && voucher.remainingRatio !== undefined
            ? ` • Còn ~${Math.round(voucher.remainingRatio * 100)}%`
            : '';
        const statusBg =
          avail === 'likely_exhausted'
            ? COLORS.goldSoft
            : avail === 'verified_working'
              ? COLORS.successSoft
              : '#ECFDF5';
        const statusColor =
          avail === 'likely_exhausted' ? COLORS.gold : COLORS.success;
        const statusLabel =
          avail === 'verified_working'
            ? `🟢 Đã xác nhận còn lượt (✓${voucher.verifiedWorkingCount ?? 1})${remainText}`
            : avail === 'likely_exhausted'
              ? `🟡 Sắp hết / có thể đã hết${remainText}`
              : `🟢 Còn hạn • Quét ${seenMin}p trước${remainText}`;

        return (
          <View style={[styles.freshnessStrip, { backgroundColor: statusBg }]}>
            <Text style={[styles.freshnessText, { color: statusColor }]}>{statusLabel}</Text>
          </View>
        );
      })()}

      <View style={styles.codeBox}>
        <View>
          <Text style={styles.codeLabel}>MÃ GIẢM GIÁ ({voucher.sourceName})</Text>
          <Text style={styles.codeValue}>{voucher.code}</Text>
        </View>
        <Pressable
          onPress={handleCopy}
          style={[styles.copyBtn, copied && { backgroundColor: COLORS.success }]}
        >
          <Ionicons name={copied ? 'checkmark' : 'copy-outline'} size={15} color="#FFF" />
          <Text style={styles.copyBtnText}>{copied ? 'Đã chép' : 'Sao chép'}</Text>
        </Pressable>
      </View>

      <View style={styles.actionsRow}>
        <Pressable
          onPress={handleOneTapClaim}
          style={[
            styles.actionBtn,
            { backgroundColor: peakMode ? COLORS.primary : pStyle.color, flex: 1 },
          ]}
        >
          <Ionicons name={peakMode ? 'flash' : 'open-outline'} size={15} color="#FFF" />
          <Text style={styles.actionBtnText}>
            {peakMode ? `⚡ Lưu nhanh lên ${pStyle.name}` : `Copy & Lưu (${pStyle.name})`}
          </Text>
        </Pressable>
        <Pressable
          onPress={handleToggleVault}
          style={[
            styles.remindBtn,
            currentSaved && { backgroundColor: COLORS.indigoSoft, borderColor: COLORS.indigo },
          ]}
        >
          <Ionicons
            name={currentSaved ? 'bookmark' : 'bookmark-outline'}
            size={16}
            color={currentSaved ? COLORS.indigo : COLORS.textPrimary}
          />
          <Text style={[styles.remindBtnText, currentSaved && { color: COLORS.indigo }]}>
            {currentSaved ? 'Đã lưu' : 'Lưu Ví'}
          </Text>
        </Pressable>
        <Pressable onPress={handleRemind} style={styles.iconOnlyBtn}>
          <Ionicons name="notifications-outline" size={16} color={COLORS.textPrimary} />
        </Pressable>
      </View>

      <View style={styles.feedbackRow}>
        <Pressable onPress={() => void handleFeedback('working')} style={styles.feedbackBtn}>
          <Text style={[styles.feedbackText, { color: COLORS.success }]}>✅ Dùng được</Text>
        </Pressable>
        <Pressable onPress={() => void handleFeedback('exhausted')} style={styles.feedbackBtn}>
          <Text style={[styles.feedbackText, { color: COLORS.danger }]}>❌ Báo hết lượt</Text>
        </Pressable>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  card: {
    backgroundColor: COLORS.surface,
    borderRadius: 16,
    padding: 14,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  topRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    marginBottom: 8,
    gap: 8,
  },
  badgesWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    flex: 1,
  },
  platformBadge: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
  },
  platformBadgeText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '700',
  },
  tagChip: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 999,
  },
  tagChipText: {
    fontSize: 11,
    fontWeight: '700',
  },
  discountBox: {
    backgroundColor: COLORS.dangerSoft,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 10,
  },
  discountText: {
    color: COLORS.danger,
    fontSize: 16,
    fontWeight: '800',
  },
  title: {
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.textPrimary,
    lineHeight: 21,
    marginBottom: 4,
  },
  description: {
    fontSize: 13,
    color: COLORS.textSecondary,
    lineHeight: 18,
    marginBottom: 8,
  },
  metaRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    marginBottom: 10,
    gap: 5,
  },
  metaText: {
    fontSize: 12,
    color: COLORS.textMuted,
  },
  metaBold: {
    color: COLORS.textPrimary,
    fontWeight: '700',
  },
  metaDot: {
    color: COLORS.textMuted,
    fontSize: 12,
  },
  codeBox: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: COLORS.surfaceMuted,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: '#D1D5DB',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginBottom: 10,
  },
  codeLabel: {
    fontSize: 10,
    color: COLORS.textMuted,
    fontWeight: '600',
    marginBottom: 2,
  },
  codeValue: {
    fontSize: 15,
    fontWeight: '800',
    color: COLORS.textPrimary,
    letterSpacing: 0.6,
  },
  copyBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: COLORS.textPrimary,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 8,
  },
  copyBtnText: {
    color: '#FFF',
    fontSize: 12,
    fontWeight: '700',
  },
  actionsRow: {
    flexDirection: 'row',
    gap: 8,
  },
  actionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 9,
    borderRadius: 10,
  },
  actionBtnText: {
    color: '#FFF',
    fontSize: 13,
    fontWeight: '700',
  },
  remindBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 10,
    backgroundColor: COLORS.surfaceMuted,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  remindBtnText: {
    color: COLORS.textPrimary,
    fontSize: 13,
    fontWeight: '600',
  },
  iconOnlyBtn: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 10,
    paddingVertical: 9,
    borderRadius: 10,
    backgroundColor: COLORS.surfaceMuted,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  reasonsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 5,
    marginBottom: 8,
  },
  reasonChip: {
    backgroundColor: '#F3F4F6',
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 6,
  },
  reasonText: {
    fontSize: 11,
    color: COLORS.textSecondary,
    fontWeight: '600',
  },
  freshnessStrip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
    marginBottom: 8,
  },
  freshnessText: {
    fontSize: 11,
    fontWeight: '700',
  },
  feedbackRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: 8,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    gap: 8,
  },
  feedbackBtn: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 4,
    borderRadius: 8,
    backgroundColor: COLORS.surfaceMuted,
  },
  feedbackText: {
    fontSize: 11,
    fontWeight: '700',
  },
});
