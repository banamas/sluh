// Main screen, voice first: six large actions in a fixed order (same for TalkBack/VoiceOver swipes),
// the current spoken message, and — only when needed — the destination choice or confirmation.
// Secondary tools live under "Ещё" and disappear in minimal mode.
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useEffect, useState } from 'react';
import { Platform, Pressable, ScrollView, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { distanceText, minutesText, S } from '../i18n';
import { tts } from '../services/tts';
import { chooseDestination, currentSession, greet, handleText, nearbyText, type RootParams, say, startListening, stopNavigation, triggerSos, whereAmI } from '../session/controller';
import { useApp } from '../state/app';
import { useSettings } from '../state/settings';
import { AppText, BigButton, Card, DemoBanner, Disclaimer, Icon, Row, StatusPills } from '../ui/components';
import { useTheme } from '../ui/theme';
import { MicButton, SosButton } from '../ui/widgets';

type Props = NativeStackScreenProps<RootParams, 'Home'>;

let greeted = false;
// Web only: sound is allowed after the first user gesture in this page session.
let audioUnlockedOnce = Platform.OS !== 'web' || (globalThis as any).navigator?.userActivation?.hasBeenActive === true;

export function HomeScreen({ navigation }: Props) {
  const t = useTheme();
  const lang = useSettings((s) => s.lang);
  const demo = useSettings((s) => s.demoMode);
  const minimal = useSettings((s) => s.minimalMode);
  const s = S(lang);
  const message = useApp((st) => st.message);
  const transcript = useApp((st) => st.partialTranscript);
  const dialog = useApp((st) => st.dialog);
  const pending = useApp((st) => st.pendingRoute);
  const choices = useApp((st) => st.choices);
  const navActive = useApp((st) => st.nav.active);
  const user = useApp((st) => st.user);
  const fix = useApp((st) => st.fix);
  const speaking = useSpeaking();
  // Browsers (PWA) only allow sound after a tap: show one big "turn voice on" button first.
  const [audioUnlocked, setUnlocked] = useState(audioUnlockedOnce || (globalThis as any).navigator?.userActivation?.hasBeenActive === true);
  const setAudioUnlocked = (v: boolean) => {
    audioUnlockedOnce = v;
    setUnlocked(v);
  };

  useEffect(() => {
    if (!greeted && audioUnlocked) {
      greeted = true;
      setTimeout(() => void greet(), 600);
    }
  }, [audioUnlocked]);

  useEffect(() => {
    if (user && (user.role === 'CAREGIVER' || user.role === 'ADMIN')) navigation.navigate('Helper');
  }, [user?.role]);

  const yes = lang === 'kk' ? 'иә' : lang === 'en' ? 'yes' : 'да';
  const no = lang === 'kk' ? 'жоқ' : lang === 'en' ? 'no' : 'нет';

  if (!audioUnlocked) {
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: t.c.bg, padding: 16, justifyContent: 'center', gap: 20 }}>
        <AppText variant="display" bold color={t.c.accent} accessibilityRole="header" style={{ textAlign: 'center', letterSpacing: 4 }}>
          SLUH
        </AppText>
        <BigButton label={s.ui.voiceStartWeb} hint={s.ui.voiceStartWebHint} icon="volume-high" variant="primary" onPress={() => setAudioUnlocked(true)} style={{ minHeight: 160 }} />
        <AppText variant="body" color={t.c.textMuted} style={{ textAlign: 'center' }}>
          {s.ui.voiceStartWebHint}
        </AppText>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView
      style={{ flex: 1, backgroundColor: t.c.bg }}
      edges={['top', 'bottom']}
      // VoiceOver "Magic Tap" (two-finger double tap): the standard iOS gesture for the main action.
      onMagicTap={() => (tts.isSpeaking ? tts.stop() : void startListening())}
    >
      <DemoBanner />
      <ScrollView contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 24 }}>
        {/* Wraps on narrow phones and with large text, so "Настройки" is never cut off at the edge. */}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <View accessible accessibilityRole="header" accessibilityLabel={`SLUH. ${s.tagline}`} style={{ flexShrink: 1 }}>
            <AppText variant="display" bold color={t.c.accent} style={{ letterSpacing: 4 }}>
              SLUH
            </AppText>
            {!minimal ? (
              <AppText variant="small" color={t.c.textMuted}>
                {s.tagline}
              </AppText>
            ) : null}
          </View>
          <BigButton compact label={s.settings} icon="cog" variant="ghost" onPress={() => navigation.navigate('Settings')} style={{ minWidth: 56, paddingHorizontal: 12 }} />
        </View>
        <StatusPills />

        {navActive ? <BigButton label={s.ui.navigating} icon="navigation-variant" variant="primary" onPress={() => navigation.navigate('Navigation')} /> : null}

        {transcript ? (
          <AppText variant="body" color={t.c.textMuted} style={{ textAlign: 'center' }} accessibilityLabel={`«${transcript}»`}>
            «{transcript}»
          </AppText>
        ) : null}
        {message ? (
          <Card accessibilityLabel={message}>
            <Row style={{ alignItems: 'center', flexWrap: 'nowrap' }}>
              <Icon name="volume-high" color={t.c.accent} />
              <AppText variant="body" style={{ flex: 1 }}>
                {message}
              </AppText>
            </Row>
            {speaking ? <BigButton compact label={s.ui.stopSpeech} icon="volume-off" variant="ghost" onPress={() => tts.stop()} /> : null}
          </Card>
        ) : null}

        {dialog === 'confirm_sos' ? (
          <Card style={{ borderColor: t.c.sos, borderWidth: 3 }}>
            <AppText variant="heading" bold accessibilityRole="header">
              {s.ui.sosConfirmTitle}
            </AppText>
            <Row>
              <BigButton label={s.ui.sosConfirmYes} icon="alarm-light" variant="danger" onPress={() => void handleText(yes)} style={{ flex: 1 }} />
              <BigButton label={s.ui.no} icon="close-thick" onPress={() => void handleText(no)} style={{ flex: 1 }} />
            </Row>
          </Card>
        ) : null}

        {dialog === 'choose_destination' && choices.length ? (
          <Card>
            <AppText variant="heading" bold accessibilityRole="header">
              {s.ui.choose}
            </AppText>
            {choices.map((c, i) => (
              <BigButton
                key={c.poiId}
                compact
                label={`${i + 1}. ${c.name}${c.address ? `, ${c.address}` : ''}${c.distance != null ? ` — ${distanceText(c.distance, lang)}` : ''}`}
                onPress={() => void chooseDestination(i)}
              />
            ))}
            <BigButton compact label={s.ui.cancel} icon="close-thick" variant="ghost" onPress={() => void handleText(no)} />
          </Card>
        ) : null}

        {dialog === 'confirm_route' && pending ? (
          <Card>
            <AppText variant="heading" bold>
              {pending.destination.name}
            </AppText>
            <AppText variant="body" color={t.c.textMuted}>
              {distanceText(pending.distance_m, lang)} · ~{minutesText(pending.duration_s, lang).min} {minutesText(pending.duration_s, lang).minw}
            </AppText>
            <Row>
              <BigButton label={s.ui.yes} icon="check-bold" variant="primary" onPress={() => void handleText(yes)} style={{ flex: 1 }} />
              <BigButton label={s.ui.no} icon="close-thick" onPress={() => void handleText(no)} style={{ flex: 1 }} />
            </Row>
          </Card>
        ) : null}

        {/* 1. Куда идти? — voice destination (the largest target on the screen) */}
        <MicButton onPress={() => void startListening()} testID="mic" label={s.ui.mainWhereTo} hint={s.ui.mainWhereToHint} />
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
          <MainAction label={s.ui.mainWhereAmI} icon="crosshairs-gps" onPress={async () => (fix ? void say(await whereAmI(fix), 'high') : void say(s.gpsUnavailable, 'high'))} />
          <MainAction label={s.ui.mainNearby} icon="radar" onPress={() => void say(nearbyText(), 'high')} />
          <MainAction label={s.ui.mainRepeat} icon="replay" onPress={() => void say(currentSession()?.engine.repeat() ?? (message || s.notNavigating), 'high')} />
          <MainAction
            label={s.ui.mainStop}
            icon="stop-circle"
            onPress={async () => {
              const was = !!currentSession();
              await stopNavigation();
              void say(was ? s.navStopped : s.notNavigating, 'high');
            }}
          />
        </View>
        {/* 6. Вызвать помощь — protected SOS (3 s hold / countdown with a screen reader) */}
        <SosButton onTrigger={() => void triggerSos()} testID="sos" title={s.ui.mainHelp} />

        {!minimal ? (
          <>
            <AppText variant="heading" bold accessibilityRole="header" style={{ marginTop: 8 }}>
              {s.ui.more}
            </AppText>
            <Row>
              <BigButton compact label={s.ui.findInList} icon="map-search" onPress={() => navigation.navigate('Destination')} style={{ flexGrow: 1 }} />
              <BigButton compact label={s.ui.trustedTitle} icon="account-heart" onPress={() => navigation.navigate('Trusted')} style={{ flexGrow: 1 }} />
              <BigButton compact label={s.camera} icon="camera" onPress={() => navigation.navigate('Camera')} style={{ flexGrow: 1 }} />
              <BigButton compact label={s.report} icon="alert-plus" onPress={() => navigation.navigate('Report')} style={{ flexGrow: 1 }} />
              <BigButton compact label={s.map} icon="map" onPress={() => navigation.navigate('Map')} style={{ flexGrow: 1 }} />
              <BigButton compact label={s.history} icon="format-list-bulleted" onPress={() => navigation.navigate('History')} style={{ flexGrow: 1 }} />
              <BigButton compact label={s.demo} icon="test-tube" variant={demo ? 'primary' : 'secondary'} onPress={() => navigation.navigate('Demo')} style={{ flexGrow: 1 }} />
              {!user ? <BigButton compact label={s.ui.login} icon="account" onPress={() => navigation.navigate('Login')} style={{ flexGrow: 1 }} /> : null}
            </Row>
            <Disclaimer />
          </>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

/** True while SLUH's own voice is speaking (for the "Остановить речь" button). */
function useSpeaking(): boolean {
  const [speaking, setSpeaking] = useState(tts.isSpeaking);
  useEffect(() => {
    const off = tts.onSpeaking(setSpeaking);
    return () => {
      off();
    };
  }, []);
  return speaking;
}

function MainAction({ label, icon, onPress }: { label: string; icon: React.ComponentProps<typeof Icon>['name']; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => ({
        flexBasis: '47%',
        flexGrow: 1,
        minHeight: 112,
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
        padding: 12,
        backgroundColor: t.c.surface,
        borderColor: t.c.border,
        borderWidth: Math.max(t.borderWidth, 2),
        borderRadius: t.radius,
        opacity: pressed ? 0.75 : 1,
      })}
    >
      <Icon name={icon} size={38} color={t.c.accent} />
      <AppText variant="heading" bold style={{ textAlign: 'center' }}>
        {label}
      </AppText>
    </Pressable>
  );
}
