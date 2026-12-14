import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { api } from '../services/api';
import { COLORS } from '../theme';
import { AlertLog, AlertType } from '../types';

const TYPE_META: Record<AlertType, { label: string; color: string; bg: string }> = {
  NORMAL_DAY_SURGE: { label: '🔥 Đột biến ngày thường', color: '#DC2626', bg: '#FEF2F2' },
  FLASH_HOUR_DROP: { label: '⚡ Giờ vàng nhanh hết', color: '#D97706', bg: '#FEF3C7' },
  MEGA_VOUCHER: { label: '💥 Siêu mã ≥30%', color: '#7C3AED', bg: '#F5F3FF' },
  SPECIAL_DAY_DIGEST: { label: '🎉 Ngày Siêu Sale', color: '#059669', bg: '#ECFDF5' },
  PRICE_DROP: { label: '📉 Giá chạm đáy', color: '#059669', bg: '#ECFDF5' },
  TEST_EMAIL: { label: '✉️ Email Test', color: '#2563EB', bg: '#EFF6FF' },
};

export const AlertsScreen: React.FC = () => {
  const [alerts, setAlerts] = useState<AlertLog[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [busyAction, setBusyAction] = useState<boolean>(false);

  const loadAlerts = useCallback(async () => {
    try {
      const res = await api.getAlerts();
      setAlerts(res.alerts);
    } catch {
      // handled gracefully in empty state
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAlerts();
  }, [loadAlerts]);

  const handleTestEmail = async () => {
    setBusyAction(true);
    try {
      const res = await api.sendTestEmail();
      await loadAlerts();
      const log = res.log;
      if (log.status === 'SENT') {
        Alert.alert('Đã gửi Email thật', `Đã gửi tới: ${log.recipients.join(', ')}`);
      } else if (log.status === 'PREVIEW') {
        Alert.alert(
          'Đã tạo Email Preview',
          `Backend chưa cấu hình Gmail SMTP / Resend API nên đã lưu file HTML mẫu tại:\n${log.previewPath ?? 'data/email_previews'}`
        );
      } else {
        Alert.alert('Chú ý', log.errorMessage ?? `Trạng thái: ${log.status}`);
      }
    } catch (err) {
      Alert.alert('Lỗi', err instanceof Error ? err.message : 'Không gửi được email test');
    } finally {
      setBusyAction(false);
    }
  };

  const handleTriggerScan = async () => {
    setBusyAction(true);
    try {
      const res = await api.triggerScan();
      await loadAlerts();
      Alert.alert(
        'Đã kiểm tra nguồn dữ liệu',
        `Thu thập ${res.fetched} mã, kích hoạt ${res.alertsTriggered.length} cảnh báo mới.`
      );
    } catch (err) {
      Alert.alert('Lỗi', err instanceof Error ? err.message : 'Không thể quét');
    } finally {
      setBusyAction(false);
    }
  };

  return (
    <View style={styles.container}>
      <View style={styles.actionsBar}>
        <Pressable
          onPress={handleTriggerScan}
          disabled={busyAction}
          style={[styles.btnPrimary, busyAction && { opacity: 0.6 }]}
        >
          <Ionicons name="pulse" size={16} color="#FFF" />
          <Text style={styles.btnText}>Kiểm tra đột biến ngay</Text>
        </Pressable>
        <Pressable
          onPress={handleTestEmail}
          disabled={busyAction}
          style={[styles.btnSecondary, busyAction && { opacity: 0.6 }]}
        >
          <Ionicons name="mail-outline" size={16} color={COLORS.textPrimary} />
          <Text style={styles.btnSecondaryText}>Gửi Email Test</Text>
        </Pressable>
      </View>

      {loading ? (
        <ActivityIndicator size="large" color={COLORS.primary} style={{ marginTop: 40 }} />
      ) : (
        <FlatList
          data={alerts}
          keyExtractor={(item) => String(item.id)}
          contentContainerStyle={styles.listContent}
          refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void loadAlerts()} />}
          renderItem={({ item }) => {
            const meta = TYPE_META[item.alertType] ?? TYPE_META.MEGA_VOUCHER;
            const dateStr = new Date(item.createdAt).toLocaleString('vi-VN');
            return (
              <View style={styles.card}>
                <View style={styles.cardTop}>
                  <View style={[styles.badge, { backgroundColor: meta.bg }]}>
                    <Text style={[styles.badgeText, { color: meta.color }]}>{meta.label}</Text>
                  </View>
                  <Text
                    style={[
                      styles.statusText,
                      item.status === 'SENT'
                        ? { color: COLORS.success }
                        : item.status === 'FAILED'
                          ? { color: COLORS.danger }
                          : { color: COLORS.indigo },
                    ]}
                  >
                    {item.status} ({item.provider})
                  </Text>
                </View>

                <Text style={styles.subject}>{item.subject}</Text>
                <Text style={styles.meta}>
                  Người nhận: {item.recipients.length > 0 ? item.recipients.join(', ') : '(Chế độ Preview)'}
                </Text>
                <Text style={styles.meta}>
                  Số mã kèm theo: {item.voucherCount} • Lúc: {dateStr}
                </Text>
                {item.errorMessage ? <Text style={styles.errMsg}>Lỗi: {item.errorMessage}</Text> : null}
              </View>
            );
          }}
          ListEmptyComponent={
            <View style={styles.emptyBox}>
              <Ionicons name="notifications-off-outline" size={40} color={COLORS.textMuted} />
              <Text style={styles.emptyText}>
                Chưa có lịch sử cảnh báo email. Nhấn "Gửi Email Test" hoặc "Kiểm tra đột biến ngay" để thử.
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
  actionsBar: {
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 14,
    paddingTop: 12,
    paddingBottom: 6,
  },
  btnPrimary: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: COLORS.primary,
    paddingVertical: 11,
    borderRadius: 12,
  },
  btnText: { color: '#FFF', fontSize: 13, fontWeight: '700' },
  btnSecondary: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: 12,
  },
  btnSecondaryText: { color: COLORS.textPrimary, fontSize: 13, fontWeight: '700' },
  listContent: { padding: 14, paddingBottom: 28 },
  card: {
    backgroundColor: COLORS.surface,
    borderRadius: 14,
    padding: 14,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  cardTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 },
  badge: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 999 },
  badgeText: { fontSize: 11, fontWeight: '700' },
  statusText: { fontSize: 11, fontWeight: '700' },
  subject: { fontSize: 14, fontWeight: '700', color: COLORS.textPrimary, marginBottom: 6, lineHeight: 20 },
  meta: { fontSize: 12, color: COLORS.textSecondary, marginBottom: 2 },
  errMsg: { fontSize: 12, color: COLORS.danger, marginTop: 4 },
  emptyBox: { alignItems: 'center', padding: 36, gap: 10 },
  emptyText: { fontSize: 13, color: COLORS.textMuted, textAlign: 'center', lineHeight: 19 },
});
