// Application controller: wires voice assistant, speech, GPS, region data, navigation sessions,
// trusted contacts, push and the API. Screens call these functions; the assistant uses them through
// AssistantDeps.
import NetInfo from '@react-native-community/netinfo';
import { createNavigationContainerRef } from '@react-navigation/native';
import * as Battery from 'expo-battery';
import { AccessibilityInfo, AppState, Linking, Platform } from 'react-native';
import { Assistant } from '../assistant/assistant';
import { API_ON_PAGE_ORIGIN, DEFAULT_API_URL, DEMO_EMAIL, DEMO_PASSWORD, LOCATION_SHARE_IDLE_MS, LOCATION_SHARE_NAV_MS } from '../config';
import { haversine } from '../geo/geo';
import { distanceText, fmt, plural, S, streetLocation } from '../i18n';
import { RoutingError } from '../routing/graph';
import { featurePoint, nearestFeatures } from '../routing/regionData';
import { app, type AuthUser } from '../state/app';
import { settings, useSettings } from '../state/settings';
import type { Destination, Fix, LonLat, RoutePlan, SpeechPriority } from '../types';
import { api, ApiError } from '../services/api';
import { configureSpeechAudio } from '../services/audio';
import { beaconScanner } from '../services/beaconScanner';
import { vibrate } from '../services/haptics';
import { location } from '../services/location';
import { registerForPush, setupNotifications, unregisterPush } from '../services/push';
import { regionStore } from '../services/regionStore';
import { reports } from '../services/reports';
import { deleteItem, getItem, setItem } from '../services/secureStore';
import { callNumber, flushSosQueue, sendSos, type SosResult } from '../services/sos';
import { stt } from '../services/stt';
import { tts } from '../services/tts';
import { parseSluhUrl } from './links';
import { NavSession } from './navSession';

export type RootParams = {
  Onboarding: undefined;
  Login: undefined;
  Register: { invite?: string } | undefined;
  Home: undefined;
  Destination: { query?: string } | undefined;
  Navigation: undefined;
  Camera: { auto?: boolean } | undefined;
  Nearby: undefined;
  Report: undefined;
  History: undefined;
  Settings: undefined;
  Demo: undefined;
  Map: { pickStart?: boolean } | undefined;
  Sos: { auto?: boolean } | undefined;
  About: undefined;
  Trusted: undefined;
  Helper: { invite?: string } | undefined;
};

export const navRef = createNavigationContainerRef<RootParams>();
const TOKEN_KEY = 'sluh-token';

let session: NavSession | null = null;
let shareTimer: ReturnType<typeof setInterval> | null = null;
let ackTimer: ReturnType<typeof setInterval> | null = null;
let initialized = false;
let lastSos: SosResult | null = null;
let lastShareAt = 0;
let pendingInvite: string | null = null;

const lang = () => settings().lang;
const strings = () => S(lang());

export function say(text: string, priority: SpeechPriority = 'normal') {
  app().set({ message: text });
  if (stt.listening && (priority === 'critical' || priority === 'high')) stt.abort();
  return tts.speak(text, priority);
}

function go<K extends keyof RootParams>(name: K, params?: RootParams[K]) {
  if (navRef.isReady()) (navRef.navigate as any)(name, params);
}

export const assistant = new Assistant({
  lang,
  speak: (t, p) => say(t, p),
  // Auto-listening only when speech recognition exists; otherwise the on-screen Yes/No buttons are used.
  listen: () => {
    if (stt.available) void startListening();
  },
  autoListen: () => settings().autoListen,
  position: () => app().fix,
  region: () => regionStore.get(),
  planRoute: (start, dest, pref) => planRoute(start, dest, pref ?? 'main'),
  startNavigation: (route) => void startNavigation(route),
  stopNavigation: () => void stopNavigation(),
  engine: () => session?.engine ?? null,
  whereAmI: (fix) => whereAmI(fix),
  openScreen: (name) => go(name, name === 'Camera' ? { auto: true } : undefined),
  sos: () => void triggerSos(),
  callHelper: () => void callHelper(),
  changeEntrance: (which) => (session ? session.changeEntrance(which) : Promise.resolve(false)),
  showMessage: (t) => app().set({ message: t }),
  onState: (state, pending) => app().set({ dialog: state, pendingRoute: pending }),
  onChoices: (choices) => app().set({ choices }),
  routeWatchers: () => (app().token && settings().routeNotifications ? app().routeWatchers : []),
});

export async function init() {
  if (initialized) return;
  initialized = true;
  await useSettings.persist.rehydrate();
  // A stored address from an earlier tunnel session must not win over this page's own origin.
  if (API_ON_PAGE_ORIGIN) settings().set({ serverUrl: DEFAULT_API_URL });
  await configureSpeechAudio();
  await tts.init();
  void watchAccessibility();
  const region = await regionStore.load();
  beaconScanner.setRegistry(region.beacons);
  regionStore.onChange((r) => beaconScanner.setRegistry(r.beacons));
  app().set({ sttAvailable: stt.available });

  const token = await getItem(TOKEN_KEY);
  if (token) {
    app().set({ token });
    api
      .me()
      .then((u) => void afterAuth(u as AuthUser))
      .catch((e: ApiError) => {
        if (e.status === 401) void logout();
      });
  }

  let wasOnline: boolean | null = null;
  NetInfo.addEventListener((st) => {
    const online = !!st.isConnected && st.isInternetReachable !== false;
    app().set({ online });
    if (wasOnline === true && !online) void say(strings().internetLost, 'high');
    if (wasOnline === false && online) {
      void say(strings().internetBack, 'low');
      void regionStore.sync();
      void reports.flush();
      void flushSosQueue();
    }
    wasOnline = online;
  });

  location.setDemo(settings().demoMode);
  if (!settings().demoMode) {
    const status = await location.start();
    if (status === 'denied') void say(strings().permissionLocation, 'high');
    if (status === 'off') void say(strings().gpsUnavailable, 'high');
  } else {
    const start = demoStartPoint();
    if (start) location.injectDemoFix({ lon: start[0], lat: start[1], accuracy: 4, timestamp: Date.now(), source: 'demo' });
  }
  void regionStore.sync();
  void reports.flush();
  void flushSosQueue();
  startLocationSharing();
  void setupNotifications(onNotificationOpen);
  void setupDeepLinks();
  AppState.addEventListener('change', (st) => {
    if (!app().token || app().user?.role !== 'USER' || !settings().locationSharing) return;
    if (st === 'background' || st === 'active') void api.presence(st === 'active' ? 'foreground' : 'background').catch(() => undefined);
  });
}

async function watchAccessibility() {
  try {
    app().set({
      screenReader: await AccessibilityInfo.isScreenReaderEnabled(),
      systemReduceMotion: await AccessibilityInfo.isReduceMotionEnabled(),
    });
    AccessibilityInfo.addEventListener('screenReaderChanged', (on) => app().set({ screenReader: on }));
    AccessibilityInfo.addEventListener('reduceMotionChanged', (on) => app().set({ systemReduceMotion: on }));
  } catch {
    // not available (tests / old platforms)
  }
}

/** Stop background timers and sensors (app teardown, tests). */
export async function shutdown() {
  if (shareTimer) clearInterval(shareTimer);
  if (ackTimer) clearInterval(ackTimer);
  shareTimer = ackTimer = null;
  await stopNavigation();
  location.stop();
  tts.stop();
}

/** Greeting at app start (voice-first entry point). */
export async function greet() {
  await assistant.greet();
}

// --- deep links: sluh://listen · sluh://where · sluh://sos · sluh://invite/CODE ------------------
async function setupDeepLinks() {
  try {
    const initial = await Linking.getInitialURL();
    if (initial) setTimeout(() => void handleUrl(initial), 800);
    Linking.addEventListener('url', ({ url }) => void handleUrl(url));
  } catch {
    // linking unavailable
  }
}

export async function handleUrl(url: string) {
  const link = parseSluhUrl(url);
  if (!link) return;
  const action = link.action;
  if (action === 'listen') {
    go('Home');
    await startListening();
  } else if (link.action === 'route') {
    // Siri / Shortcuts: "Маршрут SLUH" asks the destination and opens sluh://route?to=<text>. The text goes
    // through the same dialogue as speech: SLUH finds the place, asks to clarify, then «Начать навигацию?».
    go('Home');
    if (link.to) await handleText(link.to);
    else await startListening();
  } else if (action === 'repeat') {
    await say(session?.engine.repeat() ?? (app().message || strings().notNavigating), 'high');
  } else if (action === 'where') {
    const fix = app().fix;
    await say(fix ? await whereAmI(fix) : strings().gpsUnavailable, 'high');
  } else if (action === 'nearby') {
    await say(nearbyText(), 'high');
  } else if (action === 'sos') {
    // Never sends silently from a shortcut: the SOS screen asks for the 3-second hold / countdown.
    go('Sos', { auto: false });
    await say(strings().ui.sosShortcutOpened, 'high');
  } else if (link.action === 'invite') {
    pendingInvite = link.code;
    const u = app().user;
    if (u && (u.role === 'CAREGIVER' || u.role === 'ADMIN')) go('Helper', { invite: link.code });
    else go('Register', { invite: link.code });
  }
}

export const takePendingInvite = () => {
  const c = pendingInvite;
  pendingInvite = null;
  return c;
};

function onNotificationOpen(data: Record<string, any>) {
  const role = app().user?.role;
  if (data.event_type === 'sos_acknowledged') go('Sos', { auto: false });
  else if (data.event_type === 'invite_accepted') go('Trusted');
  else if (role === 'CAREGIVER' || role === 'ADMIN') go('Helper');
}

// --- auth ---------------------------------------------------------------------------------------
async function afterAuth(user: AuthUser) {
  app().set({ user });
  if (user.role === 'USER') {
    settings().set({
      locationSharing: user.location_sharing ?? settings().locationSharing,
      routeNotifications: user.route_notifications ?? settings().routeNotifications,
    });
    void refreshContacts();
  }
  void registerForPush();
  void reports.flush();
  void flushSosQueue();
  void regionStore.sync();
}

export async function login(email: string, password: string) {
  const res = await api.login(email.trim(), password);
  await setItem(TOKEN_KEY, res.access_token);
  app().set({ token: res.access_token });
  await afterAuth(res.user);
  return res.user as AuthUser;
}

export async function register(data: { email: string; password: string; full_name: string; role: 'USER' | 'CAREGIVER'; phone?: string }) {
  const res = await api.register({ ...data, email: data.email.trim(), phone: data.phone?.trim() || null, language: lang() });
  await setItem(TOKEN_KEY, res.access_token);
  app().set({ token: res.access_token });
  await afterAuth(res.user);
  return res.user as AuthUser;
}

export const loginDemo = () => login(DEMO_EMAIL, DEMO_PASSWORD);

export async function logout() {
  await unregisterPush();
  await deleteItem(TOKEN_KEY);
  app().set({ token: null, user: null, routeWatchers: [], sosContacts: null });
}

/** Names of helpers who receive route notifications (spoken before navigation starts). */
export async function refreshContacts() {
  if (!app().token || app().user?.role !== 'USER') return null;
  try {
    const c = await api.contacts();
    settings().set({ locationSharing: c.location_sharing, routeNotifications: c.route_notifications });
    app().set({
      routeWatchers: c.route_notifications ? c.contacts.filter((x) => x.notify_routes && x.can_view_routes).map((x) => x.name) : [],
      sosContacts: c.contacts.filter((x) => x.notify_sos).map((x) => ({ name: x.name, phone: x.phone })),
    });
    return c;
  } catch {
    return null;
  }
}

export async function setSharing(patch: { location_sharing?: boolean; route_notifications?: boolean }) {
  const u = await api.updateMe(patch);
  settings().set({ locationSharing: u.location_sharing, routeNotifications: u.route_notifications });
  await refreshContacts();
}

// --- voice --------------------------------------------------------------------------------------
export async function startListening() {
  if (stt.listening) return;
  if (!stt.available) {
    await say('Голосовой ввод недоступен на этом устройстве. Откройте поиск и введите место или выберите его из списка.', 'high');
    go('Destination');
    return;
  }
  tts.stop();
  vibrate('tick');
  app().set({ listening: true, partialTranscript: '' });
  const hints = (regionStore.get()?.pois ?? []).map((p) => p.properties.name).filter(Boolean).slice(0, 80) as string[];
  await stt.start(
    lang(),
    {
      onPartial: (t) => app().set({ partialTranscript: t }),
      onFinal: (t) => {
        app().set({ listening: false, partialTranscript: t });
        void configureSpeechAudio(true);
        void assistant.handle(t);
      },
      onError: (code, message) => {
        app().set({ listening: false });
        void configureSpeechAudio(true);
        if (code === 'no-speech' || code === 'speech-timeout') void assistant.sttFailed();
        else void say(message, 'high');
      },
      onEnd: () => app().set({ listening: false }),
    },
    hints,
  );
}

export function stopListening() {
  stt.stop();
  app().set({ listening: false });
}

/** Typed command / quick button: goes through exactly the same dialogue as speech. */
export function handleText(text: string) {
  app().set({ partialTranscript: text });
  return assistant.handle(text);
}

export function chooseDestination(index: number) {
  return assistant.choose(index);
}

// --- routing ------------------------------------------------------------------------------------
export async function planRoute(start: LonLat, dest: Destination, preference: 'main' | 'side' = 'main'): Promise<RoutePlan> {
  const region = regionStore.get();
  const demo = settings().demoMode;
  if (app().online && app().serverReachable !== false) {
    try {
      return await api.calculate(start, dest, lang(), demo, preference, demo ? (demoStartLabel() ?? undefined) : undefined);
    } catch (e) {
      if (e instanceof ApiError && e.status >= 400 && e.status < 500) throw e; // a real answer (e.g. out of coverage)
    }
  }
  if (!region) throw new ApiError(strings().routeFailed, 0, 'no_region');
  try {
    return region.plan(start, dest, preference);
  } catch (e) {
    if (e instanceof RoutingError) {
      const msg = e.code === 'out_of_coverage' ? strings().outOfCoverage : strings().routeFailedObstacles;
      throw new ApiError(msg, 422, e.code);
    }
    throw new ApiError(strings().routeFailed, 0, 'routing');
  }
}

async function replanFrom(position: LonLat, reason: string, preference: 'main' | 'side', routeId: number | null): Promise<RoutePlan> {
  const route = session?.engine.currentRoute;
  const dest: Destination = route?.destination.poi_id
    ? { poi_id: route.destination.poi_id, name: route.destination.name }
    : { lat: route?.destination.lat, lon: route?.destination.lon, name: route?.destination.name };
  if (reason === 'entrance_change' && route) dest.entrance_id = route.destination.entrances.find((e) => e.entrance_type === preference)?.id ?? null;
  // A locally created demo obstacle is unknown to the server: plan on the device.
  const localOnly = settings().demoMode && regionStore.get()?.obstacles.some((o) => o.properties.id < 0);
  if (!localOnly && app().online && app().serverReachable !== false) {
    try {
      return await api.recalculate(routeId, position, reason, lang(), settings().demoMode, dest, preference);
    } catch {
      // fall back to the on-device planner below
    }
  }
  return regionStore.get()!.plan(position, dest, preference);
}

export async function startNavigation(route: RoutePlan) {
  if (session) await session.finish('cancelled');
  session = new NavSession(route, { demo: settings().demoMode, startLabel: settings().demoMode ? demoStartLabel() : null }, {
    planFrom: replanFrom,
    onFinished: (status) => {
      if (status === 'completed' && settings().demoMode) {
        setTimeout(() => void say('Демо: теперь можно показать «Что передо мной?» и SOS.', 'low'), 6000);
      }
      const f = app().fix;
      if (f) void shareLocation(f, true);
    },
  });
  go('Navigation');
  await session.begin();
  const f = app().fix;
  if (f) void shareLocation(f, true);
}

export async function stopNavigation() {
  if (session) await session.finish('cancelled');
  session = null;
}

export const currentSession = () => session;

export async function navigateToPoi(poiId: number, name: string) {
  return assistant.navigateTo(name, null, false, poiId);
}

// --- information --------------------------------------------------------------------------------
export async function whereAmI(fix: Fix): Promise<string> {
  const s = strings();
  let street: string | null = null;
  let streetDist = 0;
  let landmark: string | null = null;
  if (app().online && app().serverReachable !== false) {
    try {
      const w = await api.where(fix.lat, fix.lon);
      if (!w.in_coverage) return s.outOfCoverage;
      street = w.street;
      streetDist = w.street_distance_m ?? 0;
      landmark = w.landmark?.name ?? null;
    } catch {
      street = null;
    }
  }
  const region = regionStore.get();
  if (!street && region) {
    const p: LonLat = [fix.lon, fix.lat];
    if (!region.inCoverage(p)) return s.outOfCoverage;
    const segs = region.bundle.layers.path_segments.features.filter((f) => f.properties.street_name);
    const near = nearestFeatures(segs, p, 80)[0];
    if (near) {
      street = near.f.properties.street_name;
      streetDist = near.d;
    }
    landmark = landmark ?? nearestFeatures(region.pois, p, 120)[0]?.f.properties.name ?? null;
  }
  const streetText = street ? streetLocation(street, streetDist >= 25, lang()) : s.unknownStreet;
  const acc = Math.round(fix.accuracy);
  return fmt(s.whereYouAre, { street: streetText, near: landmark ? fmt(s.nearPlace, { p: landmark }) : '', acc, accm: plural(acc, s.metersForms) });
}

export function nearbyText() {
  return assistant.describeNearby();
}

// --- SOS & helper -------------------------------------------------------------------------------
export async function triggerSos(): Promise<SosResult> {
  vibrate('sos');
  go('Sos', { auto: false });
  await say(strings().sosActivated, 'critical');
  const res = await sendSos({ demo: settings().demoMode, routeId: session?.engine.currentRoute.route_id ?? null, heading: app().compass });
  lastSos = res;
  const s = strings();
  if (!app().token) void say(s.sosNotSignedIn, 'high');
  else if (res.queued) void say(s.sosQueued, 'high');
  else if (res.helperReached) void say(s.sosSentOnline, 'high');
  else if (res.serverAccepted) void say(`${s.sosAccepted} ${res.pushSent ? s.sosPushSent : res.caregiversLinked ? s.sosHelperOffline : s.sosNoContact}`, 'high');
  else void say(res.error ?? s.sosNoContact, 'high');
  if (res.smsOpened) void say(s.sosSmsOpened, 'normal');
  if (res.sosId) watchAcknowledgement(res.sosId);
  if (helperPhone()) void assistant.offerCall();
  return res;
}

/** Poll the alert until a helper acknowledges it, then say who did (max 15 minutes). */
function watchAcknowledgement(id: number) {
  if (ackTimer) clearInterval(ackTimer);
  const until = Date.now() + 15 * 60_000;
  ackTimer = setInterval(async () => {
    if (Date.now() > until) {
      if (ackTimer) clearInterval(ackTimer);
      ackTimer = null;
      return;
    }
    try {
      const st = await api.sosStatus(id);
      if (st.status === 'acknowledged' || st.status === 'resolved') {
        if (ackTimer) clearInterval(ackTimer);
        ackTimer = null;
        if (lastSos && lastSos.sosId === id) lastSos = { ...lastSos, helperReached: true, acknowledgedBy: st.acknowledged_by_name ?? null };
        if (st.status === 'acknowledged') void say(fmt(strings().sosAcknowledged, { name: st.acknowledged_by_name ?? '' }), 'high');
      }
    } catch {
      // offline: try again next tick
    }
  }, 5000);
}

export const lastSosResult = () => lastSos;

/** The number typed in Settings, otherwise the phone of a connected helper who receives SOS. */
export function helperPhone(): { name: string; phone: string } | null {
  const typed = settings().trustedPhone.trim();
  if (typed) return { name: settings().trustedName.trim() || typed, phone: typed };
  const c = app().sosContacts?.find((x) => x.phone);
  return c?.phone ? { name: c.name, phone: c.phone } : null;
}

export async function callHelper() {
  const phone = helperPhone()?.phone;
  if (!phone) {
    await say(strings().noHelperPhone, 'high');
    go('Settings');
    return;
  }
  await callNumber(phone);
}

// --- live location for trusted contacts -----------------------------------------------------------
// Sent on new fixes, at most every 10 s while navigating and every 60 s otherwise (battery and data),
// always with the time the fix was measured. Only for assisted users who keep sharing switched on.
async function shareLocation(fix: Fix, force = false) {
  const { token, online, nav, user } = app();
  if (!token || !online || user?.role !== 'USER' || !settings().locationSharing) return;
  const interval = nav.active ? LOCATION_SHARE_NAV_MS : LOCATION_SHARE_IDLE_MS;
  if (!force && Date.now() - lastShareAt < interval) return;
  lastShareAt = Date.now();
  let battery: number | null = null;
  try {
    battery = await Battery.getBatteryLevelAsync();
  } catch {
    battery = null;
  }
  const mode = nav.state?.mode;
  await api
    .shareLocation({
      lat: fix.lat,
      lon: fix.lon,
      accuracy_m: Math.min(fix.accuracy, 10000),
      heading: app().compass ?? fix.heading ?? null,
      speed_mps: fix.speed ?? null,
      battery_level: battery != null && battery >= 0 ? battery : null,
      nav_status: nav.active ? (mode === 'last_meters' ? 'last_meters' : mode === 'arrived' ? 'arrived' : 'navigating') : 'idle',
      route_id: nav.active ? (nav.route?.route_id ?? null) : null,
      source: fix.source,
      fix_at: new Date(fix.timestamp || Date.now()).toISOString(),
      client_state: AppState.currentState === 'active' || Platform.OS === 'web' ? 'foreground' : 'background',
    })
    .catch(() => undefined);
}

function startLocationSharing() {
  if (shareTimer) return;
  location.subscribe((f) => void shareLocation(f));
  // Fallback for a phone standing still (no new fixes): keep the "last update" fresh.
  shareTimer = setInterval(() => {
    const f = app().fix;
    if (f) void shareLocation(f);
  }, LOCATION_SHARE_IDLE_MS);
}

// --- Demo Mode ----------------------------------------------------------------------------------
export function demoScenario(): any {
  return regionStore.get()?.region.config?.demo ?? null;
}

let demoStartId: string | null = null;

export function demoStartPoint(): LonLat | null {
  const sc = demoScenario();
  if (!sc) return null;
  const sp = sc.start_points?.find((p: any) => p.id === (demoStartId ?? sc.default_start)) ?? sc.start_points?.[0];
  return sp ? [sp.lon, sp.lat] : null;
}

function demoStartLabel(): string | null {
  const sc = demoScenario();
  const sp = sc?.start_points?.find((p: any) => p.id === (demoStartId ?? sc.default_start));
  return sp?.name ?? null;
}

export async function setDemoMode(on: boolean) {
  if (session) await stopNavigation();
  settings().set({ demoMode: on });
  location.setDemo(on);
  if (on) {
    location.stop();
    const start = demoStartPoint();
    if (start) location.injectDemoFix({ lon: start[0], lat: start[1], accuracy: 4, timestamp: Date.now(), source: 'demo' });
  } else {
    await location.start();
  }
}

export function setDemoStart(id: string | null, custom?: LonLat) {
  demoStartId = id;
  const p = custom ?? demoStartPoint();
  if (p) location.injectDemoFix({ lon: p[0], lat: p[1], accuracy: 4, timestamp: Date.now(), source: 'demo' });
}

/** One-tap demo: from the chosen start to the scenario destination with the full voice dialogue. */
export async function runDemoScenario() {
  if (!settings().demoMode) await setDemoMode(true);
  setDemoStart(demoStartId);
  go('Home');
  const sc = demoScenario();
  await say(strings().greeting, 'high');
  await handleText(sc?.voice_destination_example ?? 'Отведи меня в университет');
}

export function describeDistanceTo(p: LonLat): string {
  const fix = app().fix;
  return fix ? distanceText(haversine([fix.lon, fix.lat], p), lang()) : '';
}

export { featurePoint };
