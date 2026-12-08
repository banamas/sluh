// Real GPS (expo-location) with permission handling, accuracy status, signal-loss watchdog and an
// optional foreground service for screen-off navigation. Demo fixes are injected separately and
// are always labelled source="demo".
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import { Platform } from 'react-native';
import { BACKGROUND_LOCATION_TASK, GPS_LOST_AFTER_MS } from '../config';
import { app, type GpsStatus } from '../state/app';
import type { Fix } from '../types';

type Listener = (fix: Fix) => void;
const listeners = new Set<Listener>();
const lostListeners = new Set<(lost: boolean) => void>();

function toFix(l: Location.LocationObject): Fix {
  return {
    lon: l.coords.longitude,
    lat: l.coords.latitude,
    accuracy: l.coords.accuracy ?? 50,
    heading: l.coords.heading != null && l.coords.heading >= 0 ? l.coords.heading : null,
    speed: l.coords.speed != null && l.coords.speed >= 0 ? l.coords.speed : null,
    timestamp: l.timestamp,
    source: 'gps',
  };
}

// Must be defined at module load (top level) so Android can deliver background updates.
try {
  TaskManager.defineTask(BACKGROUND_LOCATION_TASK, async ({ data, error }) => {
    if (error || !data) return;
    const { locations } = data as { locations: Location.LocationObject[] };
    for (const l of locations) location.handleGps(toFix(l));
  });
} catch {
  // TaskManager unavailable (tests / web)
}

class LocationService {
  private watch: Location.LocationSubscription | null = null;
  private headingWatch: Location.LocationSubscription | null = null;
  private lastGpsAt = 0;
  private lost = false;
  private watchdog: ReturnType<typeof setInterval> | null = null;
  demo = false;

  subscribe(l: Listener) {
    listeners.add(l);
    return () => listeners.delete(l);
  }

  onSignalLost(l: (lost: boolean) => void) {
    lostListeners.add(l);
    return () => lostListeners.delete(l);
  }

  private setStatus(gps: GpsStatus) {
    if (app().gps !== gps) app().set({ gps });
  }

  async start(): Promise<GpsStatus> {
    try {
      const perm = await Location.requestForegroundPermissionsAsync();
      if (!perm.granted) {
        this.setStatus('denied');
        return 'denied';
      }
      if (!(await Location.hasServicesEnabledAsync())) {
        this.setStatus('off');
        return 'off';
      }
      this.watch?.remove();
      this.watch = await Location.watchPositionAsync(
        { accuracy: Location.Accuracy.BestForNavigation, timeInterval: 1000, distanceInterval: 0 },
        (l) => this.handleGps(toFix(l)),
        () => this.setStatus('off'),
      );
      this.headingWatch?.remove();
      try {
        this.headingWatch = await Location.watchHeadingAsync((h) => {
          const deg = h.trueHeading >= 0 ? h.trueHeading : h.magHeading;
          if (deg >= 0) app().set({ compass: deg });
        });
      } catch {
        // No compass (web/PWA, some tablets): direction comes from the course over ground.
        this.headingWatch = null;
      }
      this.lastGpsAt = Date.now();
      if (!this.watchdog) this.watchdog = setInterval(() => this.checkSignal(), 5000);
      return 'starting';
    } catch {
      this.setStatus('off');
      return 'off';
    }
  }

  stop() {
    this.watch?.remove();
    this.headingWatch?.remove();
    this.watch = null;
    this.headingWatch = null;
    if (this.watchdog) clearInterval(this.watchdog);
    this.watchdog = null;
  }

  handleGps(fix: Fix) {
    this.lastGpsAt = Date.now();
    if (this.lost) {
      this.lost = false;
      for (const l of lostListeners) l(false);
    }
    if (this.demo) return; // in Demo Mode the simulator owns the position
    this.setStatus(fix.accuracy > 25 ? 'low' : 'ok');
    app().set({ fix });
    for (const l of listeners) l(fix);
  }

  injectDemoFix(fix: Fix) {
    if (!this.demo) return;
    this.setStatus('demo');
    app().set({ fix });
    for (const l of listeners) l(fix);
  }

  setDemo(on: boolean) {
    this.demo = on;
    this.setStatus(on ? 'demo' : 'starting');
  }

  private checkSignal() {
    if (this.demo || !this.watch) return;
    if (!this.lost && Date.now() - this.lastGpsAt > GPS_LOST_AFTER_MS) {
      this.lost = true;
      this.setStatus('lost');
      for (const l of lostListeners) l(true);
    }
  }

  /** Screen-off navigation: Android foreground service with a persistent notification. */
  async startBackground(): Promise<boolean> {
    if (Platform.OS === 'web') return false; // browsers cannot track position with the page hidden
    try {
      const bg = await Location.requestBackgroundPermissionsAsync();
      if (!bg.granted) return false;
      if (await Location.hasStartedLocationUpdatesAsync(BACKGROUND_LOCATION_TASK)) return true;
      await Location.startLocationUpdatesAsync(BACKGROUND_LOCATION_TASK, {
        accuracy: Location.Accuracy.BestForNavigation,
        timeInterval: 1000,
        distanceInterval: 0,
        activityType: Location.ActivityType.OtherNavigation,
        pausesUpdatesAutomatically: false,
        showsBackgroundLocationIndicator: true,
        foregroundService: {
          notificationTitle: 'SLUH ведёт по маршруту',
          notificationBody: 'Голосовые подсказки продолжаются при выключенном экране',
          killServiceOnDestroy: true,
        },
      });
      return true;
    } catch {
      return false;
    }
  }

  async stopBackground() {
    try {
      if (await Location.hasStartedLocationUpdatesAsync(BACKGROUND_LOCATION_TASK)) await Location.stopLocationUpdatesAsync(BACKGROUND_LOCATION_TASK);
    } catch {
      // not running
    }
  }
}

export const location = new LocationService();
