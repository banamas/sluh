// Text search for low-vision users (and fallback when voice input is unavailable).
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useMemo, useState } from 'react';
import { Pressable, TextInput, View } from 'react-native';
import { haversine } from '../geo/geo';
import { distanceText, S } from '../i18n';
import { regionStore } from '../services/regionStore';
import { handleText, navigateToPoi, type RootParams } from '../session/controller';
import { useApp } from '../state/app';
import { useSettings } from '../state/settings';
import type { LonLat } from '../types';
import { AppText, BigButton, Card, Icon, Row, Screen } from '../ui/components';
import { useTheme } from '../ui/theme';
import { categoryFor } from '../voice/vocabulary';
import { resolveDestination } from '../voice/resolver';

type Props = NativeStackScreenProps<RootParams, 'Destination'>;

const QUICK = ['university', 'pharmacy', 'shop', 'bus_stop', 'clinic', 'cafe'];

export function DestinationScreen({ navigation, route }: Props) {
  const t = useTheme();
  const lang = useSettings((s) => s.lang);
  const s = S(lang);
  const fix = useApp((st) => st.fix);
  const dialog = useApp((st) => st.dialog);
  const pending = useApp((st) => st.pendingRoute);
  const [q, setQ] = useState(route.params?.query ?? '');
  const here: LonLat | null = fix ? [fix.lon, fix.lat] : null;

  const results = useMemo(() => {
    const region = regionStore.get();
    if (!region || q.trim().length < 2) return [];
    return resolveDestination(region.pois, q, categoryFor(q), here, true).slice(0, 12);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, here?.[0], here?.[1]]);

  return (
    <Screen title={s.whereTo}>
      <View style={{ gap: 8 }}>
        <AppText variant="body" bold nativeID="searchLabel">
          {s.ui.search}
        </AppText>
        <TextInput
          value={q}
          onChangeText={setQ}
          placeholder={s.ui.searchPlaceholder}
          placeholderTextColor={t.c.textMuted}
          accessibilityLabel={s.ui.search}
          accessibilityHint={s.ui.typeCommand}
          returnKeyType="search"
          onSubmitEditing={() => q.trim() && void handleText(q)}
          style={{ minHeight: 64, fontSize: t.size('heading'), color: t.c.text, backgroundColor: t.c.surface, borderColor: t.c.accent, borderWidth: t.hc ? 3 : 2, borderRadius: t.radius, paddingHorizontal: 16 }}
        />
      </View>
      <Row>
        {QUICK.map((c) => (
          <BigButton key={c} compact label={s.categories[c] ?? c} onPress={() => setQ(s.categories[c] ?? c)} style={{ flexGrow: 1 }} />
        ))}
      </Row>

      {dialog === 'confirm_route' && pending ? (
        <Card accessibilityLabel={`${pending.destination.name}. ${distanceText(pending.distance_m, lang)}. ${s.ui.confirmRoute}`}>
          <AppText variant="heading" bold>
            {pending.destination.name}
          </AppText>
          <AppText variant="body">{distanceText(pending.distance_m, lang)}</AppText>
          <Row>
            <BigButton label={s.ui.startRoute} icon="navigation-variant" variant="primary" onPress={() => void handleText(lang === 'kk' ? 'иә' : lang === 'en' ? 'yes' : 'да')} style={{ flex: 1 }} />
            <BigButton label={s.ui.cancel} icon="close" onPress={() => void handleText(lang === 'kk' ? 'жоқ' : lang === 'en' ? 'no' : 'нет')} style={{ flex: 1 }} />
          </Row>
        </Card>
      ) : null}

      <View accessibilityRole="list" style={{ gap: 10 }}>
        {results.map(({ poi, distance }) => {
          const p = poi.properties;
          const label = `${p.name ?? s.categories[p.category] ?? ''}${distance != null ? `, ${distanceText(distance, lang)}` : ''}${p.address ? `, ${p.address}` : ''}`;
          return (
            <Pressable
              key={p.id}
              accessibilityRole="button"
              accessibilityLabel={label}
              accessibilityHint={s.ui.startRoute}
              onPress={() => void navigateToPoi(p.id, p.name ?? q)}
              style={({ pressed }) => ({ minHeight: 72, padding: 14, gap: 4, backgroundColor: t.c.surface, borderRadius: t.radius, borderWidth: t.borderWidth, borderColor: t.c.border, opacity: pressed ? 0.75 : 1, flexDirection: 'row', alignItems: 'center' })}
            >
              <Icon name="map-marker" color={t.c.accent} />
              <View style={{ flex: 1, marginLeft: 10 }}>
                <AppText variant="heading" bold>
                  {p.name}
                </AppText>
                <AppText variant="small" color={t.c.textMuted}>
                  {[s.categories[p.category] ?? p.category, distance != null ? distanceText(distance, lang) : null, p.address].filter(Boolean).join(' · ')}
                </AppText>
              </View>
            </Pressable>
          );
        })}
        {q.trim().length >= 2 && !results.length ? <AppText variant="body">{s.notFound.replace('{q}', q)}</AppText> : null}
      </View>
      <BigButton label={s.map} icon="map" onPress={() => navigation.navigate('Map')} />
    </Screen>
  );
}
