import React, { useEffect, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { AlertsScreen } from './src/screens/AlertsScreen';
import { FeedScreen } from './src/screens/FeedScreen';
import { FlashScreen } from './src/screens/FlashScreen';
import { SettingsScreen } from './src/screens/SettingsScreen';
import { VaultScreen } from './src/screens/VaultScreen';
import { WatchlistScreen } from './src/screens/WatchlistScreen';
import { api } from './src/services/api';
import { tryRegisterPushToken } from './src/services/notifications';
import { COLORS } from './src/theme';

type TabKey = 'feed' | 'watchlist' | 'flash' | 'vault' | 'alerts' | 'settings';

const TABS: Array<{
  key: TabKey;
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  iconActive: keyof typeof Ionicons.glyphMap;
}> = [
  { key: 'feed', label: 'Săn Mã', icon: 'pricetag-outline', iconActive: 'pricetag' },
  { key: 'watchlist', label: 'Theo Giá', icon: 'trending-down-outline', iconActive: 'trending-down' },
  { key: 'flash', label: 'Giờ Vàng', icon: 'flash-outline', iconActive: 'flash' },
  { key: 'vault', label: 'Ví Mã', icon: 'wallet-outline', iconActive: 'wallet' },
  { key: 'alerts', label: 'Cảnh Báo', icon: 'mail-outline', iconActive: 'mail' },
  { key: 'settings', label: 'Cài Đặt', icon: 'settings-outline', iconActive: 'settings' },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<TabKey>('feed');
  const [vaultPending, setVaultPending] = useState<number>(0);
  const [watchlistDeals, setWatchlistDeals] = useState<number>(0);

  useEffect(() => {
    void tryRegisterPushToken();
    void api
      .getHealth()
      .then((h) => {
        setVaultPending(h.vaultPendingCount);
        setWatchlistDeals(h.watchlistDealCount ?? 0);
      })
      .catch(() => {});
  }, []);

  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.safeArea} edges={['top', 'bottom']}>
        <StatusBar style="dark" />
        <View style={[styles.shell, Platform.OS === 'web' && styles.webShell]}>
          <View style={styles.body}>
            {activeTab === 'feed' && (
              <FeedScreen
                onGoSettings={() => setActiveTab('settings')}
                onVaultCountChange={setVaultPending}
              />
            )}
            {activeTab === 'watchlist' && (
              <WatchlistScreen onDealCountChange={setWatchlistDeals} />
            )}
            {activeTab === 'flash' && <FlashScreen />}
            {activeTab === 'vault' && <VaultScreen onVaultCountChange={setVaultPending} />}
            {activeTab === 'alerts' && <AlertsScreen />}
            {activeTab === 'settings' && <SettingsScreen />}
          </View>

          <View style={styles.tabBar}>
            {TABS.map((tab) => {
              const focused = activeTab === tab.key;
              const badgeCount =
                tab.key === 'vault'
                  ? vaultPending
                  : tab.key === 'watchlist'
                    ? watchlistDeals
                    : 0;
              return (
                <Pressable key={tab.key} onPress={() => setActiveTab(tab.key)} style={styles.tabItem}>
                  <View style={styles.iconWrap}>
                    <Ionicons
                      name={focused ? tab.iconActive : tab.icon}
                      size={20}
                      color={focused ? COLORS.primary : COLORS.textMuted}
                    />
                    {badgeCount > 0 && (
                      <View
                        style={[
                          styles.badge,
                          tab.key === 'watchlist' && { backgroundColor: COLORS.success },
                        ]}
                      >
                        <Text style={styles.badgeText}>{badgeCount > 99 ? '99+' : badgeCount}</Text>
                      </View>
                    )}
                  </View>
                  <Text style={[styles.tabLabel, focused && styles.tabLabelActive]}>{tab.label}</Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: COLORS.surface,
  },
  shell: {
    flex: 1,
    width: '100%',
  },
  webShell: {
    maxWidth: 540,
    alignSelf: 'center',
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderColor: COLORS.border,
  },
  body: {
    flex: 1,
    backgroundColor: COLORS.bg,
  },
  tabBar: {
    flexDirection: 'row',
    backgroundColor: COLORS.surface,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    paddingTop: 6,
    paddingBottom: 6,
  },
  tabItem: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
  },
  iconWrap: {
    position: 'relative',
  },
  badge: {
    position: 'absolute',
    top: -4,
    right: -10,
    backgroundColor: COLORS.danger,
    borderRadius: 999,
    minWidth: 16,
    height: 16,
    paddingHorizontal: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: {
    color: '#FFFFFF',
    fontSize: 9,
    fontWeight: '800',
  },
  tabLabel: {
    fontSize: 10,
    fontWeight: '600',
    color: COLORS.textMuted,
  },
  tabLabelActive: {
    color: COLORS.primary,
    fontWeight: '800',
  },
});
