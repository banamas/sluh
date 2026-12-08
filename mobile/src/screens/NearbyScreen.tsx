// "Что вокруг?": nearby places, entrances, obstacles and beacons as a spoken, focusable list.
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useEffect, useMemo } from 'react';
import { Pressable, View } from 'react-native';
import { bearing } from '../geo/geo';
import { distanceText, fmt, hazardName, S } from '../i18n';
import { relativeDirection } from '../navigation/phrases';
import { featurePoint, nearestFeatures } from '../routing/regionData';
import { regionStore } from '../services/regionStore';
import { navigateToPoi, nearbyText, type RootParams, say } from '../session/controller';
import { useApp } from '../state/app';
import { useSettings } from '../state/settings';
import type { Feature, LonLat } from '../types';
import { AppText, BigButton, Icon, type IconName, Screen } from '../ui/components';
import { useTheme } from '../ui/theme';

type Props = NativeStackScreenProps<RootParams, 'Nearby'>;
const RADIUS = 150;

export function NearbyScreen({ navigation }: Props) {
  const t = useTheme();
  const lang = useSettings((s) => s.lang);
  const s = S(lang);
  const fix = useApp((st) => st.fix);
  const compass = useApp((st) => st.compass);

  useEffect(() => {
    void say(nearbyText(), 'high');
  }, []);

  const items = useMemo(() => {
    const region = regionStore.get();
    if (!region || !fix) return [];
    const here: LonLat = [fix.lon, fix.lat];
    const layers: [string, Feature[], IconName][] = [
      ['poi', region.pois, 'map-marker'],
      ['entrance', region.bundle.layers.entrances.features.filter((f) => f.properties.active), 'door'],
      ['obstacle', region.obstacles.filter((o) => region.isObstacleActive(o)), 'alert'],
      ['beacon', region.beacons, 'bluetooth-audio'],
    ];
    return layers
      .flatMap(([layer, fs, icon]) => nearestFeatures(fs, here, RADIUS).map((x) => ({ ...x, layer, icon })))
      .sort((a, b) => a.d - b.d)
      .slice(0, 25)
      .map((x) => {
        const p = x.f.properties as any;
        const dir = s.dir[relativeDirection(compass, bearing(here, featurePoint(x.f))).dir];
        const name = x.layer === 'obstacle' ? hazardName(p.type, lang) : x.layer === 'entrance' ? (p.name ?? s.entranceGeneric) : (p.name ?? s.categories[p.category] ?? '');
        return { ...x, name, dir, demo: !!p.is_demo, id: p.id as number };
      });
  }, [fix?.lon, fix?.lat, compass, lang]);

  return (
    <Screen title={s.whatAround}>
      <AppText variant="body" color={t.c.textMuted}>
        {fmt(s.ui.nearbyRadius, { r: RADIUS })}
      </AppText>
      <View accessibilityRole="list" style={{ gap: 10 }}>
        {items.map((it) => {
          const label = `${it.name}, ${distanceText(it.d, lang)}${compass != null ? `, ${it.dir}` : ''}${it.demo ? `. ${s.demoData}` : ''}`;
          return (
            <Pressable
              key={`${it.layer}-${it.id}`}
              accessibilityRole="button"
              accessibilityLabel={label}
              onPress={() => (it.layer === 'poi' ? void navigateToPoi(it.id, it.name) : void say(label, 'high'))}
              style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 64, padding: 12, borderRadius: t.radius, backgroundColor: t.c.surface, borderWidth: t.borderWidth, borderColor: it.layer === 'obstacle' ? t.c.danger : t.c.border, opacity: pressed ? 0.75 : 1 })}
            >
              <Icon name={it.icon} color={it.layer === 'obstacle' ? t.c.danger : t.c.accent} />
              <View style={{ flex: 1 }}>
                <AppText variant="heading" bold>
                  {it.name}
                </AppText>
                <AppText variant="small" color={t.c.textMuted}>
                  {distanceText(it.d, lang)}
                  {compass != null ? ` · ${it.dir}` : ''}
                  {it.demo ? ' · DEMO' : ''}
                </AppText>
              </View>
            </Pressable>
          );
        })}
        {!items.length ? <AppText variant="body">{fix ? fmt(s.nearbyNone, { r: RADIUS }) : s.gpsUnavailable}</AppText> : null}
      </View>
      <BigButton label={s.camera} icon="camera" variant="primary" onPress={() => navigation.navigate('Camera', { auto: true })} />
    </Screen>
  );
}
