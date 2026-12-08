// Active route: one huge instruction, the next hazard, progress, and the essential controls.
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { distanceText, entranceLabel, fmt, S } from '../i18n';
import { SluhMap } from '../map/MapView';
import { regionStore } from '../services/regionStore';
import { tts } from '../services/tts';
import { currentSession, handleText, type RootParams, say, startListening, stopNavigation, triggerSos } from '../session/controller';
import { useApp } from '../state/app';
import { useSettings } from '../state/settings';
import { AppText, BigButton, Card, DemoBanner, Icon, Row } from '../ui/components';
import { useTheme } from '../ui/theme';
import { HazardBanner, InstructionCard, SosButton } from '../ui/widgets';
import { ScrollView } from 'react-native';

type Props = NativeStackScreenProps<RootParams, 'Navigation'>;

export function NavigationScreen({ navigation }: Props) {
  const t = useTheme();
  const lang = useSettings((s) => s.lang);
  const minimal = useSettings((s) => s.minimalMode);
  const s = S(lang);
  const nav = useApp((st) => st.nav);
  const fix = useApp((st) => st.fix);
  const beacon = useApp((st) => st.lastBeacon);
  const dataRev = useApp((st) => st.dataRev);
  const st = nav.state;
  const route = nav.route;
  const session = currentSession();
  const mode = st?.mode ?? 'navigating';

  const title = mode === 'last_meters' ? s.ui.lastMeters : mode === 'arrived' ? s.ui.arrived : mode === 'rerouting' ? s.ui.rerouting : s.ui.navigating;
  const recentBeacon = beacon && Date.now() - beacon.at < 15_000 ? beacon : null;

  return (
    <SafeAreaView
      style={{ flex: 1, backgroundColor: t.c.bg }}
      edges={['top', 'bottom']}
      // VoiceOver Magic Tap: stop speaking, otherwise repeat the current instruction.
      onMagicTap={() => (tts.isSpeaking ? tts.stop() : void say(session?.engine.repeat() ?? s.notNavigating, 'high'))}
      onAccessibilityEscape={() => navigation.canGoBack() && navigation.goBack()}
    >
      <DemoBanner />
      <ScrollView contentContainerStyle={{ padding: 16, gap: 14 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }} accessible accessibilityRole="header" accessibilityLabel={`${title}. ${route?.destination.name ?? ''}`}>
          <Icon name={mode === 'last_meters' ? 'door' : mode === 'arrived' ? 'flag-checkered' : 'navigation-variant'} color={t.c.accent} size={32} />
          <View style={{ flex: 1 }}>
            <AppText variant="title" bold>
              {title}
            </AppText>
            <AppText variant="small" color={t.c.textMuted} numberOfLines={2}>
              {route?.destination.name}
            </AppText>
          </View>
        </View>

        {mode === 'last_meters' || mode === 'arrived' ? (
          <Card accessibilityLabel={st?.instruction ?? ''} style={{ borderColor: t.c.safe, borderWidth: 3 }}>
            <Row style={{ alignItems: 'center', flexWrap: 'nowrap' }}>
              <Icon name="door-open" size={56} color={t.c.safe} />
              <View style={{ flex: 1 }}>
                <AppText variant="display" bold>
                  {st?.entranceDistance != null ? distanceText(st.entranceDistance, lang) : ''}
                </AppText>
                <AppText variant="heading">{entranceLabel(st?.entrance?.entrance_type, lang)}</AppText>
              </View>
            </Row>
            <AppText variant="body">{st?.instruction}</AppText>
          </Card>
        ) : (
          <InstructionCard maneuver={st?.nextManeuver ?? null} distance={st?.distanceToNext ?? null} instruction={st?.instruction ?? ''} />
        )}

        <HazardBanner hazard={st?.upcomingHazard ?? null} />

        {recentBeacon ? (
          <Card accessibilityLabel={`${recentBeacon.source === 'demo' ? 'DEMO BEACON. ' : ''}${recentBeacon.beacon.properties.name}`}>
            <Row style={{ alignItems: 'center', flexWrap: 'nowrap' }}>
              <Icon name="bluetooth-audio" color={t.c.info} />
              <View style={{ flex: 1 }}>
                {recentBeacon.source === 'demo' ? (
                  <AppText variant="small" bold color={t.c.demo}>
                    DEMO BEACON
                  </AppText>
                ) : null}
                <AppText variant="body">{recentBeacon.beacon.properties.name}</AppText>
              </View>
            </Row>
          </Card>
        ) : null}

        {st ? (
          <View accessible accessibilityLabel={fmt(s.ui.remaining, { d: distanceText(st.remaining, lang), min: Math.max(1, Math.round(st.remaining / 1.1 / 60)) })}>
            <View style={{ height: 14, backgroundColor: t.c.surfaceAlt, borderRadius: 7, overflow: 'hidden', borderWidth: t.hc ? 2 : 0, borderColor: t.c.border }}>
              <View style={{ width: `${Math.min(100, (st.progress / Math.max(1, st.total)) * 100)}%`, height: '100%', backgroundColor: t.c.accent }} />
            </View>
            <AppText variant="body" style={{ marginTop: 6 }}>
              {fmt(s.ui.remaining, { d: distanceText(st.remaining, lang), min: Math.max(1, Math.round(st.remaining / 1.1 / 60)) })}
              {nav.offline ? ` · ${s.ui.offlineRoute}` : ''}
            </AppText>
          </View>
        ) : null}

        <Row>
          <BigButton label={s.ui.repeat} icon="replay" variant="primary" onPress={() => void say(session?.engine.repeat() ?? s.notNavigating, 'high')} style={{ flexGrow: 1 }} />
          <BigButton label={s.ui.nextTurn} icon="arrow-decision" onPress={() => void say(session?.engine.nextTurn() ?? s.notNavigating, 'high')} style={{ flexGrow: 1 }} />
        </Row>
        <Row>
          <BigButton label={s.ui.voiceCommand} icon="microphone" onPress={() => void startListening()} style={{ flexGrow: 1 }} hint={s.help} />
          <BigButton label={s.camera} icon="camera" onPress={() => navigation.navigate('Camera', { auto: true })} style={{ flexGrow: 1 }} />
        </Row>
        {route && route.destination.entrances.length > 1 && (mode === 'last_meters' || mode === 'navigating') ? (
          <Row>
            {route.destination.entrances
              .filter((e, i, arr) => arr.findIndex((x) => x.entrance_type === e.entrance_type) === i)
              .map((e) => (
                <BigButton
                  key={e.id}
                  compact
                  label={entranceLabel(e.entrance_type, lang) + (e.is_demo ? ' (DEMO)' : '')}
                  icon={route.destination.entrance?.id === e.id ? 'door-open' : 'door'}
                  variant={route.destination.entrance?.id === e.id ? 'primary' : 'secondary'}
                  onPress={() => void handleText(e.entrance_type === 'side' ? 'боковой вход' : 'главный вход')}
                  style={{ flexGrow: 1 }}
                />
              ))}
          </Row>
        ) : null}

        {nav.demo && session?.simulator ? (
          <Card>
            <AppText variant="small" bold color={t.c.demo}>
              DEMO
            </AppText>
            <Row>
              <BigButton compact label={s.ui.demoObstacle} icon="cone" onPress={() => session.demoObstacleAhead()} style={{ flexGrow: 1 }} />
              <BigButton compact label={s.ui.demoBeacon} icon="bluetooth-audio" onPress={() => session.demoBeaconNearby()} style={{ flexGrow: 1 }} />
              <BigButton compact label={s.ui.demoDeviate} icon="call-split" onPress={() => session.simulator?.deviate(10)} style={{ flexGrow: 1 }} />
              <BigButton
                compact
                label={session.simulator.running ? s.ui.demoPause : s.ui.demoResume}
                icon={session.simulator.running ? 'pause' : 'play'}
                onPress={() => (session.simulator?.running ? session.simulator.pause() : session.simulator?.start())}
                style={{ flexGrow: 1 }}
              />
              <BigButton compact label="×2" icon="fast-forward" onPress={() => session.simulator && (session.simulator.speed = session.simulator.speed >= 4 ? 1.4 : session.simulator.speed * 2)} style={{ flexGrow: 1 }} />
            </Row>
          </Card>
        ) : null}

        {!minimal ? (
          <SluhMap
            bundle={regionStore.get()?.bundle ?? null}
            dataRev={dataRev}
            route={route?.geometry.coordinates ?? null}
            position={fix ? { lon: fix.lon, lat: fix.lat, accuracy: fix.accuracy, heading: fix.heading } : null}
            height={300}
            accessibilityLabel={s.ui.mapSummary}
            onFeature={(f) => void say(`${f.props.name ?? ''} ${f.props.description ?? ''}`.trim() || f.layer, 'normal')}
          />
        ) : null}

        <BigButton
          label={mode === 'arrived' ? s.ui.save : s.ui.mainStop}
          icon={mode === 'arrived' ? 'check' : 'stop-circle'}
          onPress={async () => {
            await stopNavigation();
            if (mode !== 'arrived') void say(s.navStopped, 'high');
            navigation.navigate('Home');
          }}
        />
      </ScrollView>
      <View style={{ paddingHorizontal: 16, paddingBottom: 12 }}>
        <SosButton onTrigger={() => void triggerSos()} />
      </View>
    </SafeAreaView>
  );
}
