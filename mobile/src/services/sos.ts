// SOS: server alert to confirmed helpers (cabinet / push / Telegram) + SMS with coordinates to the
// trusted phone + a call. SLUH does not contact emergency services itself; 112 is offered as a
// regular phone call the user places.
//
// Honesty rules: "accepted" means the SLUH server stored the alert; it is called "received by the
// helper" only when the server reports a live delivery. Without internet the alert is queued on the
// phone (with the original press time and coordinate time) and sent as soon as the network is back.
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Battery from 'expo-battery';
import * as SMS from 'expo-sms';
import { Linking } from 'react-native';
import { app } from '../state/app';
import { settings } from '../state/settings';
import type { Fix } from '../types';
import { api } from './api';

const QUEUE_KEY = 'sluh-sos-queue';

export interface SosResult {
  /** When the user triggered it (ms). */
  at: number;
  /** A SLUH account was signed in, so the server could be asked at all. */
  signedIn: boolean;
  /** The SLUH server stored the alert. */
  serverAccepted: boolean;
  /** A helper's open cabinet or Telegram confirmed delivery. */
  helperReached: boolean;
  /** Push accepted by the push service (not yet a delivery confirmation). */
  pushSent: boolean;
  /** Name of the helper who pressed "Принял(а)" in the cabinet, once that happened. */
  acknowledgedBy?: string | null;
  /** Kept for older screens: same as serverAccepted. */
  serverDelivered: boolean;
  caregiversLinked: number;
  queued: boolean;
  deliveryText: string | null;
  sosId: number | null;
  smsOpened: boolean;
  smsResult: string | null;
  position: Fix | null;
  mapUrl: string | null;
  error: string | null;
}

export function sosMessage(fix: Fix | null, name: string, demo: boolean): string {
  const prefix = demo ? '[DEMO] ' : '';
  if (!fix) return `${prefix}SOS! ${name ? `${name}: ` : ''}мне нужна помощь. Координаты сейчас недоступны.`;
  const lat = fix.lat.toFixed(6);
  const lon = fix.lon.toFixed(6);
  const age = Math.round((Date.now() - fix.timestamp) / 60000);
  const when = fix.timestamp && age >= 2 ? ` Координаты измерены ${age} мин назад.` : '';
  return `${prefix}SOS! ${name ? `${name}: ` : ''}мне нужна помощь. Мои координаты: ${lat}, ${lon} (±${Math.round(fix.accuracy)} м).${when} Карта: https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=19/${lat}/${lon}`;
}

function newRef(): string {
  return `sos-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

async function readQueue(): Promise<Record<string, unknown>[]> {
  try {
    return JSON.parse((await AsyncStorage.getItem(QUEUE_KEY)) ?? '[]');
  } catch {
    return [];
  }
}

async function writeQueue(q: Record<string, unknown>[]) {
  await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify(q)).catch(() => undefined);
}

/** Send alerts that were pressed without internet. Idempotent thanks to client_ref. */
export async function flushSosQueue(): Promise<number> {
  if (!app().token || !app().online) return 0;
  const q = await readQueue();
  let sent = 0;
  const left = [];
  for (const body of q) {
    try {
      await api.sos(body);
      sent++;
    } catch (e: any) {
      if (e?.status === 0 || e?.status >= 500) left.push(body);
    }
  }
  await writeQueue(left);
  return sent;
}

export async function sendSos(opts: { demo: boolean; routeId: number | null; heading: number | null }): Promise<SosResult> {
  const fix = app().fix;
  let battery: number | null = null;
  try {
    battery = await Battery.getBatteryLevelAsync();
  } catch {
    battery = null;
  }
  const result: SosResult = {
    at: Date.now(),
    signedIn: !!app().token,
    serverAccepted: false,
    helperReached: false,
    pushSent: false,
    serverDelivered: false,
    caregiversLinked: 0,
    queued: false,
    deliveryText: null,
    sosId: null,
    smsOpened: false,
    smsResult: null,
    position: fix,
    mapUrl: null,
    error: null,
  };
  const body = {
    lat: fix?.lat ?? null,
    lon: fix?.lon ?? null,
    accuracy_m: fix?.accuracy ?? null,
    heading: opts.heading,
    speed_mps: fix?.speed ?? null,
    battery_level: battery != null && battery >= 0 ? battery : null,
    route_id: opts.routeId,
    is_demo: opts.demo,
    fix_at: fix?.timestamp ? new Date(fix.timestamp).toISOString() : null,
    client_ref: newRef(),
  };
  if (app().token) {
    try {
      if (!app().online) throw Object.assign(new Error('offline'), { status: 0 });
      const r = await api.sos(body);
      result.serverAccepted = result.serverDelivered = !!r.accepted || !!r.id;
      result.helperReached = r.delivered_online > 0;
      result.pushSent = r.push_accepted > 0;
      result.caregiversLinked = r.caregivers_linked;
      result.deliveryText = r.delivery_text ?? null;
      result.sosId = r.id;
      result.mapUrl = r.map_url;
    } catch (e: any) {
      result.error = e?.userMessage ?? null;
      if (e?.status === 0 || e?.status === undefined || e?.status >= 500) {
        await writeQueue([...(await readQueue()), { ...body, queued_at: new Date().toISOString() }]);
        result.queued = true;
      }
    }
  }
  const phone = settings().trustedPhone.trim();
  if (phone) {
    try {
      if (await SMS.isAvailableAsync()) {
        const r = await SMS.sendSMSAsync([phone], sosMessage(fix, app().user?.full_name ?? '', opts.demo));
        result.smsOpened = true;
        result.smsResult = r.result;
      }
    } catch {
      result.smsOpened = false;
    }
  }
  return result;
}

export function callNumber(phone: string) {
  return Linking.openURL(`tel:${phone.replace(/[^\d+]/g, '')}`);
}
