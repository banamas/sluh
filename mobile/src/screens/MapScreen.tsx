import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useWindowDimensions } from 'react-native';
import { hazardName, S } from '../i18n';
import { SluhMap } from '../map/MapView';
import { regionStore } from '../services/regionStore';
import { type RootParams, say, setDemoStart } from '../session/controller';
import { useApp } from '../state/app';
import { useSettings } from '../state/settings';
import { AppText, Screen } from '../ui/components';
import { useTheme } from '../ui/theme';

type Props = NativeStackScreenProps<RootParams, 'Map'>;

export function MapScreen({ route, navigation }: Props) {
  const t = useTheme();
  const lang = useSettings((s) => s.lang);
  const demo = useSettings((s) => s.demoMode);
  const s = S(lang);
  const fix = useApp((st) => st.fix);
  const navRoute = useApp((st) => st.nav.route);
  const dataRev = useApp((st) => st.dataRev);
  const { height } = useWindowDimensions();
  const pick = route.params?.pickStart && demo;

  return (
    <Screen title={s.map} scroll={false}>
      {pick ? (
        <AppText variant="body" bold color={t.c.demo}>
          {s.ui.tapMapToChooseStart}
        </AppText>
      ) : null}
      <SluhMap
        bundle={regionStore.get()?.bundle ?? null}
        dataRev={dataRev}
        route={navRoute?.geometry.coordinates ?? null}
        position={fix ? { lon: fix.lon, lat: fix.lat, accuracy: fix.accuracy } : null}
        height={Math.round(height * 0.68)}
        accessibilityLabel={s.ui.mapSummary}
        onFeature={(f) => {
          const p = f.props;
          const title = f.layer.startsWith('obstacles') ? hazardName(p.type, lang) : (p.name ?? p.type ?? '');
          void say(`${title}. ${p.description ?? ''}${p.is_demo === true || p.is_demo === 'true' ? ` ${s.demoData}.` : ''}`, 'high');
        }}
        onMapPress={(lon, lat) => {
          if (pick) {
            setDemoStart(null, [lon, lat]);
            void say('Стартовая точка демо выбрана.', 'normal');
            navigation.goBack();
          }
        }}
      />
      <AppText variant="small" color={t.c.textMuted}>
        © OpenStreetMap contributors · {s.demoData}: отмечены в описаниях объектов
      </AppText>
    </Screen>
  );
}
