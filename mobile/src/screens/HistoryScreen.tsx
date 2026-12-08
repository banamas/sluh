import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { distanceText, fmt, S } from '../i18n';
import { api } from '../services/api';
import { history, type RouteRecord } from '../services/history';
import { navigateToPoi, type RootParams } from '../session/controller';
import { useApp } from '../state/app';
import { useSettings } from '../state/settings';
import { AppText, BigButton, Card, Screen } from '../ui/components';
import { useTheme } from '../ui/theme';

type Props = NativeStackScreenProps<RootParams, 'History'>;

interface Row {
  key: string;
  when: string;
  start: string;
  dest: string;
  poiId: number | null;
  distance: number;
  durationMin: number | null;
  deviations: number;
  warnings: number;
  reroutes: number;
  status: string;
  demo: boolean;
}

const fromLocal = (r: RouteRecord): Row => ({
  key: r.id,
  when: r.startedAt,
  start: r.startLabel ?? `${r.start[1].toFixed(4)}, ${r.start[0].toFixed(4)}`,
  dest: r.destination.name,
  poiId: r.destination.poiId,
  distance: r.distanceM,
  durationMin: r.durationS != null ? Math.max(1, Math.round(r.durationS / 60)) : null,
  deviations: r.deviations,
  warnings: r.warnings,
  reroutes: r.reroutes,
  status: r.status,
  demo: r.isDemo,
});

export function HistoryScreen(_: Props) {
  const t = useTheme();
  const lang = useSettings((s) => s.lang);
  const token = useApp((s) => s.token);
  const s = S(lang);
  const [rows, setRows] = useState<Row[]>([]);
  const [source, setSource] = useState<'local' | 'server'>('local');

  useEffect(() => {
    (async () => {
      const local = (await history.list()).map(fromLocal);
      setRows(local);
      if (token) {
        try {
          const server = await api.history();
          setSource('server');
          setRows(
            server.map((r: any) => ({
              key: `s-${r.id}`,
              when: r.started_at ?? r.created_at,
              start: r.start.label ?? `${r.start.lat.toFixed(4)}, ${r.start.lon.toFixed(4)}`,
              dest: r.destination.name,
              poiId: r.destination.poi_id,
              distance: r.distance_m,
              durationMin: r.actual_duration_s != null ? Math.max(1, Math.round(r.actual_duration_s / 60)) : null,
              deviations: r.deviations,
              warnings: r.warnings,
              reroutes: r.reroutes,
              status: r.status,
              demo: r.is_demo,
            })),
          );
        } catch {
          setSource('local');
        }
      }
    })();
  }, [token]);

  return (
    <Screen title={s.history}>
      <AppText variant="small" color={t.c.textMuted}>
        {source === 'server' ? s.ui.serverHistory : s.ui.localHistory}
      </AppText>
      {!rows.length ? <AppText variant="heading">{s.ui.noHistory}</AppText> : null}
      <View accessibilityRole="list" style={{ gap: 12 }}>
        {rows.map((r) => {
          const date = new Date(r.when);
          const when = `${date.toLocaleDateString('ru-RU')} ${date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`;
          const stats = [fmt(s.ui.warnings, { n: r.warnings }), fmt(s.ui.deviations, { n: r.deviations }), fmt(s.ui.reroutes, { n: r.reroutes }), r.durationMin != null ? fmt(s.ui.duration, { n: r.durationMin }) : null].filter(Boolean).join(', ');
          return (
            <Card key={r.key} accessibilityLabel={`${when}. ${r.start} → ${r.dest}. ${distanceText(r.distance, lang)}. ${stats}${r.demo ? '. DEMO' : ''}`}>
              <AppText variant="small" color={t.c.textMuted}>
                {when} · {r.status}
                {r.demo ? ' · DEMO' : ''}
              </AppText>
              <AppText variant="heading" bold>
                {r.dest}
              </AppText>
              <AppText variant="body">
                {r.start} → {distanceText(r.distance, lang)}
              </AppText>
              <AppText variant="small">{stats}</AppText>
              {r.poiId ? <BigButton compact label={s.ui.repeatRoute} icon="replay" onPress={() => void navigateToPoi(r.poiId!, r.dest)} /> : null}
            </Card>
          );
        })}
      </View>
    </Screen>
  );
}
