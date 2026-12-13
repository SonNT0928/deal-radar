import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Ionicons } from '@expo/vector-icons';
import { VoucherCard } from '../components/VoucherCard';
import { api } from '../services/api';
import { scheduleFlashReminder } from '../services/notifications';
import { COLORS, formatCountdown } from '../theme';
import { FlashSlotSchedule } from '../types';

const REMINDER_KEY = '@dealradar_slot_reminders';

export const FlashScreen: React.FC = () => {
  const [slots, setSlots] = useState<FlashSlotSchedule[]>([]);
  const [ictDate, setIctDate] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(true);
  const [nowMs, setNowMs] = useState<number>(Date.now());
  const [enabledSlots, setEnabledSlots] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);

  const loadSchedule = useCallback(async () => {
    try {
      setError(null);
      const [res, savedRaw] = await Promise.all([
        api.getFlashSchedule(),
        AsyncStorage.getItem(REMINDER_KEY),
      ]);
      setSlots(res.slots);
      setIctDate(res.ictDate);
      if (savedRaw) {
        setEnabledSlots(JSON.parse(savedRaw));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không tải được lịch Giờ vàng');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSchedule();
  }, [loadSchedule]);

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const toggleSlotReminder = async (item: FlashSlotSchedule, nextVal: boolean) => {
    const updated = { ...enabledSlots, [item.slot]: nextVal };
    setEnabledSlots(updated);
    await AsyncStorage.setItem(REMINDER_KEY, JSON.stringify(updated));

    if (nextVal) {
      const target = new Date(item.startsAt);
      if (target.getTime() <= Date.now()) {
        target.setDate(target.getDate() + 1);
      }
      const res = await scheduleFlashReminder({
        title: `⚡ Sắp đến Giờ Vàng ${item.slot} ICT`,
        body: 'Chuẩn bị săn mã Shopee / Lazada / TikTok Shop giảm 20%–35% kẻo hết lượt!',
        targetDate: target,
        minutesBefore: 5,
      });
      if (res.ok) {
        Alert.alert('Đã bật nhắc nhở', `App sẽ báo trước 5 phút vào khung ${item.slot} ICT.`);
      } else {
        Alert.alert('Lưu ý thông báo', res.reason ?? 'Chưa bật quyền thông báo');
      }
    }
  };

  const nextUpcoming = slots.find((s) => new Date(s.endsAt).getTime() > nowMs);
  const countdownSec = nextUpcoming
    ? Math.max(0, Math.floor((new Date(nextUpcoming.startsAt).getTime() - nowMs) / 1000))
    : 0;
  const isNextActive =
    nextUpcoming &&
    nowMs >= new Date(nextUpcoming.startsAt).getTime() &&
    nowMs <= new Date(nextUpcoming.endsAt).getTime();

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void loadSchedule()} />}
    >
      <View style={styles.countdownCard}>
        <View style={styles.countdownBadge}>
          <Ionicons name="flash" size={14} color="#FFF" />
          <Text style={styles.countdownBadgeText}>
            {isNextActive ? 'ĐANG MỞ SĂN MÃ NGAY' : 'ĐẾM NGƯỢC GIỜ VÀNG TIẾP THEO'}
          </Text>
        </View>
        <Text style={styles.countdownClock}>
          {isNextActive ? `KHUNG ${nextUpcoming?.slot} ĐANG CHẠY` : formatCountdown(countdownSec)}
        </Text>
        <Text style={styles.countdownHint}>
          Khung {nextUpcoming?.slot ?? 'ngày mai'} • Ngày {ictDate || '--'} (Giờ Việt Nam)
        </Text>
      </View>

      {error && <Text style={styles.errorText}>{error}</Text>}
      {loading && <ActivityIndicator size="large" color={COLORS.primary} style={{ marginTop: 24 }} />}

      {slots.map((slotItem) => {
        const startMs = new Date(slotItem.startsAt).getTime();
        const endMs = new Date(slotItem.endsAt).getTime();
        const liveStatus: 'active' | 'upcoming' | 'passed' =
          nowMs >= startMs && nowMs <= endMs ? 'active' : nowMs < startMs ? 'upcoming' : 'passed';

        return (
          <View key={slotItem.slot} style={styles.slotSection}>
            <View style={styles.slotHeader}>
              <View style={styles.slotTitleWrap}>
                <Text style={styles.slotTime}>{slotItem.slot}</Text>
                <View
                  style={[
                    styles.statusPill,
                    liveStatus === 'active'
                      ? { backgroundColor: COLORS.dangerSoft }
                      : liveStatus === 'upcoming'
                        ? { backgroundColor: COLORS.goldSoft }
                        : { backgroundColor: '#E5E7EB' },
                  ]}
                >
                  <Text
                    style={[
                      styles.statusPillText,
                      liveStatus === 'active'
                        ? { color: COLORS.danger }
                        : liveStatus === 'upcoming'
                          ? { color: COLORS.gold }
                          : { color: COLORS.textMuted },
                    ]}
                  >
                    {liveStatus === 'active' ? 'Đang mở' : liveStatus === 'upcoming' ? 'Sắp mở' : 'Đã qua'}
                  </Text>
                </View>
                <Text style={styles.slotCount}>{slotItem.vouchers.length} mã</Text>
              </View>

              <View style={styles.switchWrap}>
                <Text style={styles.switchLabel}>Nhắc 5p</Text>
                <Switch
                  value={Boolean(enabledSlots[slotItem.slot])}
                  onValueChange={(val) => void toggleSlotReminder(slotItem, val)}
                  trackColor={{ false: '#D1D5DB', true: COLORS.primary }}
                />
              </View>
            </View>

            {slotItem.vouchers.length > 0 ? (
              slotItem.vouchers.map((v) => <VoucherCard key={v.id} voucher={v} />)
            ) : (
              <Pressable onPress={() => void loadSchedule()} style={styles.emptySlotBox}>
                <Text style={styles.emptySlotText}>
                  Chưa có mã riêng cho khung {slotItem.slot}. Hệ thống tự động quét dày đặc trước giờ mở 10 phút.
                </Text>
              </Pressable>
            )}
          </View>
        );
      })}
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.bg },
  content: { padding: 14, paddingBottom: 32 },
  countdownCard: {
    backgroundColor: '#1E1B4B',
    borderRadius: 18,
    padding: 18,
    alignItems: 'center',
    marginBottom: 14,
  },
  countdownBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: COLORS.primary,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    marginBottom: 8,
  },
  countdownBadgeText: { color: '#FFF', fontSize: 11, fontWeight: '800' },
  countdownClock: {
    color: '#FFFFFF',
    fontSize: 28,
    fontWeight: '900',
    letterSpacing: 1,
    marginVertical: 4,
  },
  countdownHint: { color: '#C7D2FE', fontSize: 12 },
  errorText: { color: COLORS.danger, fontSize: 13, marginBottom: 10, textAlign: 'center' },
  slotSection: { marginBottom: 16 },
  slotHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  slotTitleWrap: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  slotTime: { fontSize: 18, fontWeight: '800', color: COLORS.textPrimary },
  statusPill: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999 },
  statusPillText: { fontSize: 11, fontWeight: '700' },
  slotCount: { fontSize: 12, color: COLORS.textMuted, fontWeight: '600' },
  switchWrap: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  switchLabel: { fontSize: 12, color: COLORS.textSecondary, fontWeight: '600' },
  emptySlotBox: {
    backgroundColor: COLORS.surface,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 12,
  },
  emptySlotText: { fontSize: 12, color: COLORS.textMuted, lineHeight: 17 },
});
