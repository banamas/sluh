// Obstacle reports with an offline outbox: saved on the phone first, sent when the network is back.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { app } from '../state/app';
import type { Fix } from '../types';
import { api } from './api';

export const REPORT_TYPES = ['construction_barrier', 'pit', 'closed_passage', 'broken_pavement', 'stairs', 'other'] as const;
export type ReportType = (typeof REPORT_TYPES)[number];

export interface PendingReport {
  client_ref: string;
  report_type: ReportType;
  lat: number;
  lon: number;
  accuracy_m: number;
  comment: string | null;
  created_at: string;
}

const KEY = 'sluh-report-outbox';

async function outbox(): Promise<PendingReport[]> {
  try {
    return JSON.parse((await AsyncStorage.getItem(KEY)) ?? '[]');
  } catch {
    return [];
  }
}

export function buildReport(type: ReportType, fix: Fix, comment: string | null, now = new Date()): PendingReport {
  return {
    client_ref: `r-${now.getTime()}-${Math.random().toString(36).slice(2, 8)}`,
    report_type: type,
    lat: fix.lat,
    lon: fix.lon,
    accuracy_m: Math.round(fix.accuracy),
    comment: comment?.trim() || null,
    created_at: now.toISOString(),
  };
}

export const reports = {
  /** Returns "sent" when the server stored it, "queued" when kept for later. */
  async submit(report: PendingReport): Promise<'sent' | 'queued'> {
    if (app().token && app().online) {
      try {
        await api.report(report);
        return 'sent';
      } catch {
        // fall through to the outbox
      }
    }
    const box = await outbox();
    box.push(report);
    await AsyncStorage.setItem(KEY, JSON.stringify(box));
    return 'queued';
  },

  async flush(): Promise<number> {
    if (!app().token || !app().online) return 0;
    const box = await outbox();
    const left: PendingReport[] = [];
    let sent = 0;
    for (const r of box) {
      try {
        await api.report(r);
        sent++;
      } catch {
        left.push(r);
      }
    }
    await AsyncStorage.setItem(KEY, JSON.stringify(left));
    return sent;
  },

  pending: async () => (await outbox()).length,
};
