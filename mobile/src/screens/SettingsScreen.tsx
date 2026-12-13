import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import {
  api,
  checkServerHealth,
  getApiBaseUrl,
  getBackupBaseUrl,
  setApiBaseUrl,
  setBackupBaseUrl,
} from '../services/api';
import { COLORS } from '../theme';
import { AdapterSourceStatus, AlertRule, CustomFeed, Platform } from '../types';

const ALL_PLATFORMS: Array<{ key: Platform; label: string }> = [
  { key: 'shopee', label: 'Shopee' },
  { key: 'lazada', label: 'Lazada' },
  { key: 'tiki', label: 'Tiki' },
  { key: 'tiktok', label: 'TikTok Shop' },
];

export const SettingsScreen: React.FC = () => {
  const [baseUrlInput, setBaseUrlInput] = useState('');
  const [backupUrlInput, setBackupUrlInput] = useState('');
  const [primaryStatus, setPrimaryStatus] = useState<string>('');
  const [backupStatus, setBackupStatus] = useState<string>('');
  const [emailInput, setEmailInput] = useState('');
  const [rules, setRules] = useState<AlertRule | null>(null);
  const [emailMode, setEmailMode] = useState<string>('preview');
  const [sources, setSources] = useState<AdapterSourceStatus[]>([]);
  const [feeds, setFeeds] = useState<CustomFeed[]>([]);
  const [newFeedName, setNewFeedName] = useState('');
  const [newFeedUrl, setNewFeedUrl] = useState('');
  const [newFeedKind, setNewFeedKind] = useState<'rss' | 'json'>('rss');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [currentUrl, currentBackup] = await Promise.all([getApiBaseUrl(), getBackupBaseUrl()]);
      setBaseUrlInput(currentUrl);
      setBackupUrlInput(currentBackup);
      const [settingsRes, healthRes, feedsRes] = await Promise.all([
        api.getSettings(),
        api.getHealth(),
        api.getFeeds(),
      ]);
      setRules(settingsRes.rules);
      setEmailInput(settingsRes.rules.emailRecipients.join(', '));
      setEmailMode(settingsRes.emailMode);
      setSources(healthRes.activeSources);
      setFeeds(feedsRes.feeds);
    } catch (err) {
      Alert.alert(
        'Chưa kết nối Backend',
        err instanceof Error ? err.message : 'Hãy nhập IP máy chủ backend (VD: http://192.168.1.x:4000)'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSaveServerUrl = async () => {
    if (!baseUrlInput.startsWith('http://') && !baseUrlInput.startsWith('https://')) {
      Alert.alert('URL chính không hợp lệ', 'Primary URL phải bắt đầu bằng http:// hoặc https://');
      return;
    }
    if (
      backupUrlInput.trim().length > 0 &&
      !backupUrlInput.trim().startsWith('http://') &&
      !backupUrlInput.trim().startsWith('https://')
    ) {
      Alert.alert('URL dự phòng không hợp lệ', 'Backup URL phải bắt đầu bằng http:// hoặc https://');
      return;
    }

    await setApiBaseUrl(baseUrlInput);
    await setBackupBaseUrl(backupUrlInput);

    const [pHealth, bHealth] = await Promise.all([
      checkServerHealth(baseUrlInput),
      backupUrlInput.trim() ? checkServerHealth(backupUrlInput) : Promise.resolve(null),
    ]);

    setPrimaryStatus(
      pHealth.ok ? `🟢 Cloud #1 Online (${pHealth.latencyMs}ms)` : `🔴 Cloud #1 Offline: ${pHealth.error ?? ''}`
    );
    setBackupStatus(
      bHealth
        ? bHealth.ok
          ? `🟡 Cloud #2 Dự phòng Online (${bHealth.latencyMs}ms)`
          : `🔴 Cloud #2 Offline: ${bHealth.error ?? ''}`
        : ''
    );

    await loadAll();
    Alert.alert(
      'Đã lưu cấu hình Cloud',
      [
        pHealth.ok ? `Cloud #1: OK (${pHealth.latencyMs}ms)` : `Cloud #1: Chưa kết nối`,
        bHealth ? (bHealth.ok ? `Cloud #2 Dự phòng: OK (${bHealth.latencyMs}ms)` : `Cloud #2: Chưa kết nối`) : null,
      ]
        .filter(Boolean)
        .join('\n')
    );
  };

  const handleSaveRules = async () => {
    if (!rules) return;
    setSaving(true);
    try {
      const emailRecipients = emailInput
        .split(',')
        .map((e) => e.trim())
        .filter((e) => e.length > 0);

      const res = await api.updateSettings({
        emailRecipients,
        minDiscountPercent: rules.minDiscountPercent,
        megaDiscountPercent: rules.megaDiscountPercent,
        normalDaySurgeCount: rules.normalDaySurgeCount,
        notifyFlashBeforeMinutes: rules.notifyFlashBeforeMinutes,
        platforms: rules.platforms,
        emailEnabled: rules.emailEnabled,
        pushEnabled: rules.pushEnabled,
        autoSaveEnabled: rules.autoSaveEnabled,
        autoSaveMinScore: rules.autoSaveMinScore,
        peakModeEnabled: rules.peakModeEnabled,
        accountLabel: rules.accountLabel.trim() || 'Tài khoản của tôi',
      });
      setRules(res.rules);
      Alert.alert('Đã lưu cài đặt', 'Quy tắc săn mã & nhận email đã được cập nhật.');
    } catch (err) {
      Alert.alert('Lỗi lưu cài đặt', err instanceof Error ? err.message : 'Kiểm tra lại định dạng email');
    } finally {
      setSaving(false);
    }
  };

  const handleAddFeed = async () => {
    if (!newFeedName.trim() || !newFeedUrl.trim()) {
      Alert.alert('Thiếu thông tin', 'Nhập tên và URL RSS/JSON hợp lệ.');
      return;
    }
    try {
      await api.addFeed({
        name: newFeedName.trim(),
        url: newFeedUrl.trim(),
        kind: newFeedKind,
        platformHint: 'other',
      });
      setNewFeedName('');
      setNewFeedUrl('');
      await loadAll();
    } catch (err) {
      Alert.alert('Không thêm được nguồn', err instanceof Error ? err.message : 'Kiểm tra URL');
    }
  };

  const handleDeleteFeed = async (id: number) => {
    await api.deleteFeed(id);
    await loadAll();
  };

  const togglePlatform = (p: Platform) => {
    if (!rules) return;
    const exists = rules.platforms.includes(p);
    const next = exists ? rules.platforms.filter((item) => item !== p) : [...rules.platforms, p];
    if (next.length === 0) return;
    setRules({ ...rules, platforms: next });
  };

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <View style={styles.section}>
        <Text style={styles.sectionTitle}>1. Kết nối Cloud #1 (Chính) & Cloud #2 (Dự phòng)</Text>
        <Text style={styles.helper}>
          Cloud #1 ưu tiên Google Cloud Run (Singapore). Nếu Cloud #1 lỗi hoặc hết request, App tự chuyển sang Cloud #2 (Render) ngay lập tức.
        </Text>
        <Text style={styles.fieldLabel}>Cloud #1 (Chính — Google Cloud Run hoặc IP LAN)</Text>
        <TextInput
          value={baseUrlInput}
          onChangeText={setBaseUrlInput}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="https://dealradar-backend-xxxx-as.a.run.app"
          style={styles.input}
        />
        {primaryStatus ? <Text style={styles.helper}>{primaryStatus}</Text> : null}

        <Text style={styles.fieldLabel}>Cloud #2 (Dự phòng — Render Free, tùy chọn)</Text>
        <TextInput
          value={backupUrlInput}
          onChangeText={setBackupUrlInput}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="https://dealradar-backend.onrender.com"
          style={styles.input}
        />
        {backupStatus ? <Text style={styles.helper}>{backupStatus}</Text> : null}

        <Pressable onPress={handleSaveServerUrl} style={styles.secondaryBtn}>
          <Ionicons name="cloud-done-outline" size={16} color={COLORS.textPrimary} />
          <Text style={styles.secondaryBtnText}>Lưu & Kiểm tra cả 2 Cloud</Text>
        </Pressable>
      </View>

      {loading && <ActivityIndicator size="large" color={COLORS.primary} style={{ marginVertical: 20 }} />}

      {rules && (
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>2. Email & Ngưỡng Bắt Mã</Text>
          <Text style={styles.helper}>
            Chế độ gửi mail của Backend hiện tại:{' '}
            <Text style={{ fontWeight: '700', color: COLORS.textPrimary }}>{emailMode.toUpperCase()}</Text>
          </Text>

          <Text style={styles.fieldLabel}>Email nhận thông báo (ngăn cách bằng dấu phẩy)</Text>
          <TextInput
            value={emailInput}
            onChangeText={setEmailInput}
            autoCapitalize="none"
            keyboardType="email-address"
            placeholder="ten_cua_ban@gmail.com"
            style={styles.input}
          />

          <Text style={styles.fieldLabel}>Mức giảm tối thiểu kích hoạt cảnh báo</Text>
          <View style={styles.optionRow}>
            {[20, 25, 30].map((val) => (
              <Pressable
                key={val}
                onPress={() => setRules({ ...rules, minDiscountPercent: val })}
                style={[styles.optionBtn, rules.minDiscountPercent === val && styles.optionBtnActive]}
              >
                <Text style={[styles.optionText, rules.minDiscountPercent === val && styles.optionTextActive]}>
                  ≥ {val}%
                </Text>
              </Pressable>
            ))}
          </View>

          <Text style={styles.fieldLabel}>Mức Siêu Mã báo ngay lập tức (kể cả chỉ 1 mã)</Text>
          <View style={styles.optionRow}>
            {[30, 40, 50].map((val) => (
              <Pressable
                key={val}
                onPress={() => setRules({ ...rules, megaDiscountPercent: val })}
                style={[styles.optionBtn, rules.megaDiscountPercent === val && styles.optionBtnActive]}
              >
                <Text style={[styles.optionText, rules.megaDiscountPercent === val && styles.optionTextActive]}>
                  ≥ {val}%
                </Text>
              </Pressable>
            ))}
          </View>

          <Text style={styles.fieldLabel}>Đột biến ngày thường (số mã lớn trong 60 phút)</Text>
          <View style={styles.optionRow}>
            {[2, 3, 5].map((val) => (
              <Pressable
                key={val}
                onPress={() => setRules({ ...rules, normalDaySurgeCount: val })}
                style={[styles.optionBtn, rules.normalDaySurgeCount === val && styles.optionBtnActive]}
              >
                <Text style={[styles.optionText, rules.normalDaySurgeCount === val && styles.optionTextActive]}>
                  ≥ {val} mã
                </Text>
              </Pressable>
            ))}
          </View>

          <Text style={styles.fieldLabel}>Sàn theo dõi</Text>
          <View style={styles.optionRow}>
            {ALL_PLATFORMS.map((p) => {
              const active = rules.platforms.includes(p.key);
              return (
                <Pressable
                  key={p.key}
                  onPress={() => togglePlatform(p.key)}
                  style={[styles.optionBtn, active && styles.optionBtnActive]}
                >
                  <Text style={[styles.optionText, active && styles.optionTextActive]}>{p.label}</Text>
                </Pressable>
              );
            })}
          </View>

          <View style={styles.switchRow}>
            <Text style={styles.switchText}>Gửi Email khi bắt được mã</Text>
            <Switch
              value={rules.emailEnabled}
              onValueChange={(v) => setRules({ ...rules, emailEnabled: v })}
              trackColor={{ false: '#D1D5DB', true: COLORS.primary }}
            />
          </View>

          <Text style={styles.fieldLabel}>Tên hồ sơ Ví lưu mã</Text>
          <TextInput
            value={rules.accountLabel}
            onChangeText={(t) => setRules({ ...rules, accountLabel: t })}
            placeholder="Tài khoản của tôi"
            style={styles.input}
          />

          <View style={styles.switchRow}>
            <Text style={styles.switchText}>Tự nhận diện & lưu mã ngon về Ví</Text>
            <Switch
              value={rules.autoSaveEnabled}
              onValueChange={(v) => setRules({ ...rules, autoSaveEnabled: v })}
              trackColor={{ false: '#D1D5DB', true: COLORS.success }}
            />
          </View>

          <Text style={styles.fieldLabel}>Ngưỡng điểm tự lưu (Smart Deal Scorer)</Text>
          <View style={styles.optionRow}>
            {[60, 70, 80].map((score) => (
              <Pressable
                key={score}
                onPress={() => setRules({ ...rules, autoSaveMinScore: score })}
                style={[styles.optionBtn, rules.autoSaveMinScore === score && styles.optionBtnActive]}
              >
                <Text style={[styles.optionText, rules.autoSaveMinScore === score && styles.optionTextActive]}>
                  ≥ {score} điểm
                </Text>
              </Pressable>
            ))}
          </View>

          <View style={styles.switchRow}>
            <Text style={styles.switchText}>⚡ Chế độ Cao Điểm (quét 15s & lưu 1 chạm)</Text>
            <Switch
              value={rules.peakModeEnabled}
              onValueChange={(v) => setRules({ ...rules, peakModeEnabled: v })}
              trackColor={{ false: '#D1D5DB', true: COLORS.primary }}
            />
          </View>

          <Pressable
            onPress={handleSaveRules}
            disabled={saving}
            style={[styles.primaryBtn, saving && { opacity: 0.7 }]}
          >
            <Text style={styles.primaryBtnText}>{saving ? 'Đang lưu...' : 'Lưu cài đặt'}</Text>
          </Pressable>
        </View>
      )}

      <View style={styles.section}>
        <Text style={styles.sectionTitle}>3. Nguồn dữ liệu hợp pháp đang kết nối</Text>
        {sources.map((src) => (
          <View key={src.name} style={styles.sourceRow}>
            <Text style={styles.sourceName}>{src.label}</Text>
            <View
              style={[
                styles.sourceBadge,
                { backgroundColor: src.configured ? COLORS.successSoft : '#F3F4F6' },
              ]}
            >
              <Text
                style={{
                  fontSize: 11,
                  fontWeight: '700',
                  color: src.configured ? COLORS.success : COLORS.textMuted,
                }}
              >
                {src.configured ? 'Đang bật' : 'Chưa cấu hình .env'}
              </Text>
            </View>
          </View>
        ))}
      </View>

      <View style={styles.section}>
        <Text style={styles.sectionTitle}>4. Thêm nguồn RSS / JSON tùy chỉnh</Text>
        <TextInput
          value={newFeedName}
          onChangeText={setNewFeedName}
          placeholder="Tên nguồn (VD: Kênh săn deal của tôi)"
          style={styles.input}
        />
        <TextInput
          value={newFeedUrl}
          onChangeText={setNewFeedUrl}
          autoCapitalize="none"
          placeholder="https://example.com/deals.rss"
          style={styles.input}
        />
        <View style={styles.optionRow}>
          {(['rss', 'json'] as const).map((k) => (
            <Pressable
              key={k}
              onPress={() => setNewFeedKind(k)}
              style={[styles.optionBtn, newFeedKind === k && styles.optionBtnActive]}
            >
              <Text style={[styles.optionText, newFeedKind === k && styles.optionTextActive]}>
                {k.toUpperCase()}
              </Text>
            </Pressable>
          ))}
        </View>
        <Pressable onPress={handleAddFeed} style={styles.secondaryBtn}>
          <Ionicons name="add-circle-outline" size={16} color={COLORS.textPrimary} />
          <Text style={styles.secondaryBtnText}>Thêm nguồn Feed</Text>
        </Pressable>

        {feeds.map((f) => (
          <View key={f.id} style={styles.feedItem}>
            <View style={{ flex: 1 }}>
              <Text style={styles.feedName}>
                {f.name} ({f.kind.toUpperCase()})
              </Text>
              <Text style={styles.feedUrl} numberOfLines={1}>
                {f.url}
              </Text>
            </View>
            <Pressable onPress={() => void handleDeleteFeed(f.id)} style={{ padding: 6 }}>
              <Ionicons name="trash-outline" size={18} color={COLORS.danger} />
            </Pressable>
          </View>
        ))}
      </View>
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.bg },
  content: { padding: 14, paddingBottom: 36, gap: 14 },
  section: {
    backgroundColor: COLORS.surface,
    borderRadius: 16,
    padding: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  sectionTitle: { fontSize: 16, fontWeight: '800', color: COLORS.textPrimary, marginBottom: 6 },
  helper: { fontSize: 12, color: COLORS.textMuted, lineHeight: 17, marginBottom: 10 },
  fieldLabel: { fontSize: 13, fontWeight: '700', color: COLORS.textPrimary, marginTop: 10, marginBottom: 6 },
  input: {
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.surfaceMuted,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 14,
    color: COLORS.textPrimary,
    marginBottom: 8,
  },
  optionRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 8 },
  optionBtn: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.surfaceMuted,
  },
  optionBtnActive: { backgroundColor: COLORS.primary, borderColor: COLORS.primary },
  optionText: { fontSize: 12, fontWeight: '700', color: COLORS.textSecondary },
  optionTextActive: { color: '#FFFFFF' },
  switchRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 8,
    marginBottom: 12,
  },
  switchText: { fontSize: 13, fontWeight: '600', color: COLORS.textPrimary },
  primaryBtn: {
    backgroundColor: COLORS.primary,
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: 'center',
  },
  primaryBtnText: { color: '#FFFFFF', fontSize: 14, fontWeight: '800' },
  secondaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.surfaceMuted,
    borderRadius: 10,
    paddingVertical: 10,
  },
  secondaryBtnText: { color: COLORS.textPrimary, fontSize: 13, fontWeight: '700' },
  sourceRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  sourceName: { fontSize: 13, color: COLORS.textPrimary, fontWeight: '600', flex: 1 },
  sourceBadge: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 999 },
  feedItem: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 10,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    gap: 8,
  },
  feedName: { fontSize: 13, fontWeight: '700', color: COLORS.textPrimary },
  feedUrl: { fontSize: 11, color: COLORS.textMuted },
});
