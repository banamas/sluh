// First launch: a short spoken wizard. One question per screen, large controls, every optional
// step can be skipped, and the whole setup can be skipped at once.
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useEffect, useState } from 'react';
import { TextInput, View } from 'react-native';
import { fmt, S } from '../i18n';
import { vibrate } from '../services/haptics';
import { location } from '../services/location';
import { tts } from '../services/tts';
import { type RootParams, say } from '../session/controller';
import { useApp } from '../state/app';
import { useSettings } from '../state/settings';
import { AppText, BigButton, Card, Choice, Screen, Toggle } from '../ui/components';
import { useTheme } from '../ui/theme';

type Props = NativeStackScreenProps<RootParams, 'Onboarding'>;

const STEPS = ['welcome', 'lang', 'rate', 'volume', 'vibration', 'location', 'sos', 'helper', 'tutorial'] as const;
type Step = (typeof STEPS)[number];
const TOTAL = STEPS.length - 1; // the welcome screen is not counted

export function OnboardingScreen({ navigation }: Props) {
  const t = useTheme();
  const st = useSettings();
  const s = S(st.lang);
  const user = useApp((a) => a.user);
  const [i, setI] = useState(0);
  const [locStatus, setLocStatus] = useState<string | null>(null);
  const step: Step = STEPS[i];

  const finish = (then?: 'Login' | 'Trusted' | 'Register') => {
    tts.stop();
    st.set({ onboarded: true });
    navigation.reset({ index: then ? 1 : 0, routes: then ? [{ name: 'Home' }, { name: then }] : [{ name: 'Home' }] });
  };
  const next = () => setI((x) => Math.min(STEPS.length - 1, x + 1));
  const back = () => setI((x) => Math.max(0, x - 1));

  const spoken: Record<Step, string> = {
    welcome: `${s.welcome} ${s.disclaimer}`,
    lang: `${s.ui.onbLangTitle}.`,
    rate: `${s.ui.onbRateTitle}.`,
    volume: `${s.ui.onbVolumeTitle}.`,
    vibration: `${s.ui.onbVibrationTitle}.`,
    location: s.ui.onbLocationText,
    sos: s.ui.onbSosText,
    helper: s.ui.onbHelperText,
    tutorial: s.ui.onbTutorialText,
  };

  useEffect(() => {
    void say(i === 0 ? spoken.welcome : `${fmt(s.ui.onbStep, { n: i, total: TOTAL })}. ${spoken[step]}`, 'critical');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [i, st.lang]);

  const title = step === 'welcome' ? 'SLUH' : fmt(s.ui.onbStep, { n: i, total: TOTAL });
  const nav = (
    <View style={{ gap: 12 }}>
      <BigButton label={step === 'tutorial' ? s.ui.onbDone : s.ui.next} icon="arrow-right" variant="primary" onPress={() => (step === 'tutorial' ? finish() : next())} />
      {i > 0 ? <BigButton compact label={s.ui.back} icon="arrow-left" variant="ghost" onPress={back} /> : null}
    </View>
  );

  return (
    <Screen title={title} back={false}>
      {step === 'welcome' ? (
        <>
          <AppText variant="title" bold color={t.c.accent} accessibilityRole="header">
            {s.tagline}
          </AppText>
          <Card>
            <AppText variant="body">{s.welcome}</AppText>
          </Card>
          <Card style={{ borderColor: t.c.warning, borderWidth: 2 }}>
            <AppText variant="body" bold>
              {s.disclaimer}
            </AppText>
          </Card>
          <BigButton label={s.ui.onbStart} icon="play" variant="primary" onPress={next} />
          <BigButton label={s.ui.onbSkipAll} icon="skip-next" onPress={() => finish()} />
        </>
      ) : null}

      {step === 'lang' ? (
        <>
          <AppText variant="title" bold accessibilityRole="header">
            {s.ui.onbLangTitle}
          </AppText>
          <Choice label={s.ui.language} value={st.lang} onChange={(lang) => st.set({ lang })} options={[{ value: 'ru', label: 'Русский' }, { value: 'kk', label: 'Қазақша' }, { value: 'en', label: 'English' }]} />
          {nav}
        </>
      ) : null}

      {step === 'rate' ? (
        <>
          <AppText variant="title" bold accessibilityRole="header">
            {s.ui.onbRateTitle}
          </AppText>
          <Choice
            label={s.ui.speechRate}
            value={st.speechRate}
            onChange={(speechRate) => {
              st.set({ speechRate });
              void say(s.greeting, 'critical');
            }}
            options={[{ value: 0.75, label: '0.75×' }, { value: 0.95, label: '1×' }, { value: 1.2, label: '1.25×' }, { value: 1.5, label: '1.5×' }]}
          />
          <BigButton compact label={s.ui.listen} icon="volume-high" onPress={() => void say(s.greeting, 'critical')} />
          {nav}
        </>
      ) : null}

      {step === 'volume' ? (
        <>
          <AppText variant="title" bold accessibilityRole="header">
            {s.ui.onbVolumeTitle}
          </AppText>
          <Choice
            label={s.ui.volume}
            value={st.volume}
            onChange={(volume) => {
              st.set({ volume });
              void say(s.greeting, 'critical');
            }}
            options={[{ value: 0.5, label: '50%' }, { value: 0.75, label: '75%' }, { value: 1, label: '100%' }]}
          />
          {nav}
        </>
      ) : null}

      {step === 'vibration' ? (
        <>
          <AppText variant="title" bold accessibilityRole="header">
            {s.ui.onbVibrationTitle}
          </AppText>
          <Toggle label={s.ui.haptics} value={st.hapticsEnabled} onChange={(hapticsEnabled) => st.set({ hapticsEnabled })} />
          <Choice label={s.ui.hapticIntensity} value={st.hapticIntensity} onChange={(hapticIntensity) => st.set({ hapticIntensity })} options={[{ value: 'low', label: s.ui.freqMinimal }, { value: 'normal', label: s.ui.freqNormal }, { value: 'high', label: s.ui.freqFrequent }]} />
          <BigButton compact label={s.ui.testVibration} icon="vibrate" onPress={() => vibrate('turn')} />
          {nav}
        </>
      ) : null}

      {step === 'location' ? (
        <>
          <AppText variant="title" bold accessibilityRole="header">
            {s.ui.onbLocationTitle}
          </AppText>
          <AppText variant="body">{s.ui.onbLocationText}</AppText>
          <BigButton
            label={s.ui.grantLocation}
            icon="crosshairs-gps"
            variant="primary"
            onPress={async () => {
              const status = await location.start();
              const text = status === 'denied' || status === 'off' ? s.ui.onbLocationDenied : s.ui.onbLocationGranted;
              setLocStatus(text);
              void say(text, 'high');
            }}
          />
          {locStatus ? (
            <AppText variant="body" accessibilityLiveRegion="polite">
              {locStatus}
            </AppText>
          ) : null}
          {nav}
        </>
      ) : null}

      {step === 'sos' ? (
        <>
          <AppText variant="title" bold accessibilityRole="header">
            {s.ui.onbSosTitle}
          </AppText>
          <AppText variant="body">{s.ui.onbSosText}</AppText>
          <View style={{ gap: 6 }}>
            <AppText variant="body" bold>
              {s.ui.contactPhone}
            </AppText>
            <TextInput
              value={st.trustedPhone}
              onChangeText={(trustedPhone) => st.set({ trustedPhone })}
              accessibilityLabel={s.ui.contactPhone}
              keyboardType="phone-pad"
              autoComplete="tel"
              style={{ minHeight: 64, fontSize: t.size('heading'), color: t.c.text, backgroundColor: t.c.surface, borderColor: t.c.border, borderWidth: Math.max(2, t.borderWidth), borderRadius: t.radius, paddingHorizontal: 16 }}
            />
          </View>
          <BigButton compact label={s.ui.skip} icon="skip-next" variant="ghost" onPress={next} />
          {nav}
        </>
      ) : null}

      {step === 'helper' ? (
        <>
          <AppText variant="title" bold accessibilityRole="header">
            {s.ui.onbHelperTitle}
          </AppText>
          <AppText variant="body">{s.ui.onbHelperText}</AppText>
          <BigButton label={s.ui.connectHelper} icon="account-heart" variant="primary" onPress={() => finish(user ? 'Trusted' : 'Register')} />
          <BigButton label={s.ui.onbHelperLater} icon="skip-next" onPress={next} />
          <BigButton compact label={s.ui.back} icon="arrow-left" variant="ghost" onPress={back} />
        </>
      ) : null}

      {step === 'tutorial' ? (
        <>
          <AppText variant="title" bold accessibilityRole="header">
            {s.ui.onbTutorialTitle}
          </AppText>
          <Card>
            <AppText variant="body">{s.ui.onbTutorialText}</AppText>
          </Card>
          <BigButton compact label={s.ui.listen} icon="volume-high" onPress={() => void say(s.ui.onbTutorialText, 'critical')} />
          {nav}
        </>
      ) : null}
    </Screen>
  );
}
