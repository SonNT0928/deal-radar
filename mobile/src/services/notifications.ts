import * as Notifications from 'expo-notifications';
import { Platform as RNPlatform } from 'react-native';
import { api } from './api';

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

export async function ensureNotificationPermission(): Promise<boolean> {
  try {
    if (RNPlatform.OS === 'web') return false;

    if (RNPlatform.OS === 'android') {
      await Notifications.setNotificationChannelAsync('dealradar-alerts', {
        name: 'Cảnh báo săn mã DealRadar',
        importance: Notifications.AndroidImportance.HIGH,
        vibrationPattern: [0, 250, 250, 250],
      });
    }

    const current = await Notifications.getPermissionsAsync();
    if (current.status === 'granted') return true;
    const requested = await Notifications.requestPermissionsAsync();
    return requested.status === 'granted';
  } catch {
    return false;
  }
}

export async function scheduleFlashReminder(input: {
  title: string;
  body: string;
  targetDate: Date;
  minutesBefore: number;
}): Promise<{ ok: boolean; scheduledAt?: Date; reason?: string }> {
  try {
    const granted = await ensureNotificationPermission();
    if (!granted) {
      return { ok: false, reason: 'Chưa được cấp quyền thông báo trên thiết bị.' };
    }

    const triggerTime = new Date(input.targetDate.getTime() - input.minutesBefore * 60 * 1000);
    const now = new Date();
    const fireDate = triggerTime.getTime() > now.getTime() + 5000 ? triggerTime : new Date(now.getTime() + 5000);

    await Notifications.scheduleNotificationAsync({
      content: {
        title: input.title,
        body: input.body,
        sound: true,
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.DATE,
        date: fireDate,
      },
    });

    return { ok: true, scheduledAt: fireDate };
  } catch (err) {
    return {
      ok: false,
      reason: err instanceof Error ? err.message : 'Không thể đặt nhắc nhở trên thiết bị này.',
    };
  }
}

export async function tryRegisterPushToken(): Promise<void> {
  try {
    const granted = await ensureNotificationPermission();
    if (!granted) return;
    const tokenRes = await Notifications.getExpoPushTokenAsync();
    if (tokenRes?.data) {
      await api.registerPushToken(tokenRes.data, RNPlatform.OS);
    }
  } catch {
    // Graceful no-op in Expo Go when remote push projectId is absent
  }
}
