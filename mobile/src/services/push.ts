// Push notifications (expo-notifications -> Expo Push Service -> FCM / APNs).
//
// What is needed for real delivery (see docs/NOTIFICATIONS.md):
// * an EAS project id in app.json (extra.eas.projectId) — `npx eas-cli init`;
// * Android: google-services.json (Firebase) + FCM V1 key uploaded to EAS credentials;
// * iOS: an Apple Developer account; APNs key is created by `eas credentials` / EAS Build.
// Without them registration reports a clear status instead of pretending to work.
import Constants from 'expo-constants';
import { Platform } from 'react-native';
import { app } from '../state/app';
import { api } from './api';

type NotificationsModule = typeof import('expo-notifications');
let N: NotificationsModule | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  N = require('expo-notifications') as NotificationsModule;
} catch {
  N = null;
}

let currentToken: string | null = null;
let handlersInstalled = false;

export function projectId(): string | null {
  const c = Constants as any;
  return c?.expoConfig?.extra?.eas?.projectId ?? c?.easConfig?.projectId ?? null;
}

/** Foreground presentation + Android channels. Safe to call many times. */
export async function setupNotifications(onOpen: (data: Record<string, any>) => void): Promise<void> {
  if (!N || Platform.OS === 'web' || handlersInstalled) return;
  handlersInstalled = true;
  try {
    N.setNotificationHandler({
      handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
    });
    if (Platform.OS === 'android') {
      await N.setNotificationChannelAsync('sos', {
        name: 'SOS от подопечного',
        importance: N.AndroidImportance.MAX,
        vibrationPattern: [0, 400, 150, 400, 150, 400],
        sound: 'default',
        lockscreenVisibility: N.AndroidNotificationVisibility.PUBLIC,
        bypassDnd: true,
      });
      await N.setNotificationChannelAsync('events', {
        name: 'Маршруты и статус',
        importance: N.AndroidImportance.HIGH,
        sound: 'default',
      });
    }
    N.addNotificationResponseReceivedListener((r) => onOpen((r.notification.request.content.data ?? {}) as Record<string, any>));
    const last = await N.getLastNotificationResponseAsync();
    if (last) onOpen((last.notification.request.content.data ?? {}) as Record<string, any>);
  } catch {
    // notifications module present but not functional (e.g. Expo Go limitations)
  }
}

/** Ask permission, get the Expo push token and register it for the signed-in account. */
export async function registerForPush(): Promise<string | null> {
  if (!N || Platform.OS === 'web') {
    app().set({ push: { status: 'unavailable', detail: 'Push в веб-версии не поддерживается — уведомления видны в кабинете.' } });
    return null;
  }
  if (!app().token) return null;
  try {
    const perm = await N.getPermissionsAsync();
    let granted = perm.granted;
    if (!granted && perm.canAskAgain) granted = (await N.requestPermissionsAsync()).granted;
    if (!granted) {
      app().set({ push: { status: 'denied', detail: 'Уведомления запрещены в настройках телефона.' } });
      return null;
    }
    const pid = projectId();
    if (!pid) {
      app().set({ push: { status: 'no_project', detail: 'Сборка без EAS projectId: push не настроен (см. docs/NOTIFICATIONS.md).' } });
      return null;
    }
    const token = (await N.getExpoPushTokenAsync({ projectId: pid })).data;
    let deviceName: string | null = null;
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      deviceName = (require('expo-device') as typeof import('expo-device')).modelName ?? null;
    } catch {
      deviceName = null;
    }
    await api.registerPush(token, Platform.OS, deviceName);
    currentToken = token;
    app().set({ push: { status: 'registered' } });
    return token;
  } catch (e: any) {
    // Typical on Android without google-services.json: "Default FirebaseApp is not initialized".
    app().set({ push: { status: 'error', detail: String(e?.userMessage ?? e?.message ?? e).slice(0, 160) } });
    return null;
  }
}

export async function unregisterPush(): Promise<void> {
  if (currentToken) await api.unregisterPush(currentToken).catch(() => undefined);
  currentToken = null;
  app().set({ push: { status: 'unknown' } });
}
