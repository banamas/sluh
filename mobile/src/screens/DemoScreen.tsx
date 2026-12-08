// Demo Mode control panel for presentations: simulated movement, scripted live obstacle, virtual
// beacons, AI and SOS — every artefact is labelled DEMO.
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useState } from 'react';
import { S } from '../i18n';
import { api } from '../services/api';
import { regionStore } from '../services/regionStore';
import { demoScenario, type RootParams, runDemoScenario, say, setDemoMode, setDemoStart } from '../session/controller';
import { useApp } from '../state/app';
import { useSettings } from '../state/settings';
import { AppText, BigButton, Card, Choice, Screen, Toggle } from '../ui/components';
import { useTheme } from '../ui/theme';

type Props = NativeStackScreenProps<RootParams, 'Demo'>;

export function DemoScreen({ navigation }: Props) {
  const t = useTheme();
  const lang = useSettings((s) => s.lang);
  const demo = useSettings((s) => s.demoMode);
  const token = useApp((s) => s.token);
  const s = S(lang);
  const sc = demoScenario();
  const [start, setStart] = useState<string>(sc?.default_start ?? '');

  return (
    <Screen title={s.demo}>
      <AppText variant="body">{s.ui.demoExplain}</AppText>
      <Toggle label={s.ui.demoMode} value={demo} onChange={(on) => void setDemoMode(on)} />
      {sc ? (
        <Card>
          <AppText variant="heading" bold>
            {sc.title}
          </AppText>
          <Choice
            label={s.ui.demoChooseStart}
            value={start}
            onChange={(id) => {
              setStart(id);
              setDemoStart(id);
            }}
            options={(sc.start_points ?? []).map((p: any) => ({ value: p.id, label: p.name }))}
          />
          <BigButton compact label={s.ui.tapMapToChooseStart} icon="map-marker-plus" onPress={() => navigation.navigate('Map', { pickStart: true })} />
          <BigButton
            label={s.ui.demoStart}
            icon="play-circle"
            variant="primary"
            onPress={() => {
              if (!demo) void setDemoMode(true).then(() => runDemoScenario());
              else void runDemoScenario();
            }}
          />
          <AppText variant="small" color={t.c.textMuted}>
            «{sc.voice_destination_example}» → маршрут → живое препятствие → переход → последние метры → вход.
          </AppText>
        </Card>
      ) : (
        <AppText variant="body">Демо-сценарий для этой зоны не настроен.</AppText>
      )}
      <BigButton label={s.ui.demoAi} icon="eye" onPress={() => navigation.navigate('Camera', { auto: true })} />
      <BigButton label={s.ui.demoSos} icon="alarm-light" variant="danger" onPress={() => navigation.navigate('Sos', { auto: true })} />
      <BigButton
        label={s.ui.demoReset}
        icon="restore"
        onPress={async () => {
          regionStore.get()?.resetLocal();
          regionStore.touch();
          if (token) await api.resetDemo().catch(() => undefined);
          void say('Демо-сценарий сброшен.', 'normal');
        }}
      />
    </Screen>
  );
}
