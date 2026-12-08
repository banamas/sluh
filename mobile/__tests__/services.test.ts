// SOS message, report outbox and haptic patterns.
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('../src/services/api', () => ({ api: { report: jest.fn(async () => ({ id: 1 })) } }));

import AsyncStorage from '@react-native-async-storage/async-storage';
import { api } from '../src/services/api';
import { PATTERNS, scaledPattern } from '../src/services/haptics';
import { buildReport, reports } from '../src/services/reports';
import { sosMessage } from '../src/services/sos';
import { app } from '../src/state/app';
import type { Fix } from '../src/types';

const fix: Fix = { lon: 69.3769255, lat: 53.2825673, accuracy: 6.4, timestamp: 0, source: 'gps' };

describe('SOS', () => {
  it('message carries coordinates, accuracy and a map link', () => {
    const m = sosMessage(fix, 'Айгерим', false);
    expect(m).toContain('53.282567, 69.376925');
    expect(m).toContain('±6 м');
    expect(m).toContain('https://www.openstreetmap.org/?mlat=53.282567&mlon=69.376925');
    expect(m.startsWith('SOS!')).toBe(true);
  });

  it('demo SOS is explicitly labelled', () => {
    expect(sosMessage(fix, '', true).startsWith('[DEMO] SOS!')).toBe(true);
  });

  it('says honestly when coordinates are unavailable', () => {
    expect(sosMessage(null, '', false)).toContain('Координаты сейчас недоступны');
  });
});

describe('obstacle report', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
    (api.report as jest.Mock).mockClear();
  });

  it('attaches GPS, time, type and comment', () => {
    const r = buildReport('pit', fix, '  открытый люк ', new Date('2026-10-01T10:00:00Z'));
    expect(r).toMatchObject({ report_type: 'pit', lat: fix.lat, lon: fix.lon, accuracy_m: 6, comment: 'открытый люк', created_at: '2026-10-01T10:00:00.000Z' });
    expect(r.client_ref).toMatch(/^r-/);
  });

  it('is sent immediately when online and signed in', async () => {
    app().set({ token: 't', online: true });
    expect(await reports.submit(buildReport('closed_passage', fix, null))).toBe('sent');
    expect(api.report).toHaveBeenCalledTimes(1);
  });

  it('is queued offline and flushed when the network returns', async () => {
    app().set({ token: 't', online: false });
    expect(await reports.submit(buildReport('construction_barrier', fix, null))).toBe('queued');
    expect(await reports.pending()).toBe(1);
    app().set({ online: true });
    expect(await reports.flush()).toBe(1);
    expect(await reports.pending()).toBe(0);
  });
});

describe('haptic patterns', () => {
  it('are distinct per meaning', () => {
    const keys = ['notify', 'turn', 'warning', 'danger', 'arrival'] as const;
    const sigs = keys.map((k) => PATTERNS[k].join(','));
    expect(new Set(sigs).size).toBe(keys.length);
    expect(PATTERNS.notify.length).toBe(2); // one short pulse
    expect(PATTERNS.turn.filter((_, i) => i % 2 === 1).length).toBe(2); // two pulses
    expect(PATTERNS.danger.filter((_, i) => i % 2 === 1).length).toBe(3); // three quick pulses
    expect(PATTERNS.warning[1]).toBeGreaterThan(500); // one long
  });

  it('intensity scales vibration durations only', () => {
    expect(scaledPattern('turn', 'high')).toEqual([0, 135, 120, 135]);
    expect(scaledPattern('turn', 'low')).toEqual([0, 54, 120, 54]);
  });
});
