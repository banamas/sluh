import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useState } from 'react';
import { TextInput, View } from 'react-native';
import { fmt, S } from '../i18n';
import { api } from '../services/api';
import { regionStore } from '../services/regionStore';
import { tts } from '../services/tts';
import { registerForPush } from '../services/push';
import { logout, type RootParams, say, setSharing } from '../session/controller';
import { useApp } from '../state/app';
import { useSettings } from '../state/settings';
import { AppText, BigButton, Card, Choice, Screen, Toggle } from '../ui/components';
import { useTheme } from '../ui/theme';

type Props = NativeStackScreenProps<RootParams, 'Settings'>;

function Field({ label, value, onChange, keyboard }: { label: string; value: string; onChange: (v: string) => void; keyboard?: 'phone-pad' | 'url' | 'default' }) {
  const t = useTheme();
  return (
    <View style={{ gap: 6 }}>
      <AppText variant="body" bold>
        {label}
      </AppText>
      <TextInput
        value={value}
        onChangeText={onChange}
        accessibilityLabel={label}
        keyboardType={keyboard ?? 'default'}
        autoCapitalize="none"
        autoCorrect={false}
        style={{ minHeight: 60, fontSize: t.size('body'), color: t.c.text, backgroundColor: t.c.surface, borderColor: t.c.border, borderWidth: Math.max(2, t.borderWidth), borderRadius: t.radius, paddingHorizontal: 14 }}
      />
    </View>
  );
}

export function SettingsScreen({ navigation }: Props) {
  const st = useSettings();
  const t = useTheme();
  const s = S(st.lang);
  const user = useApp((a) => a.user);
  const regionSource = useApp((a) => a.regionSource);
  const ble = useApp((a) => a.bleStatus);
  const push = useApp((a) => a.push);
  const [server, setServer] = useState(st.serverUrl);
  // http:// is fine on a local Wi-Fi demo, but over the internet coordinates must travel over https.
  const insecure = /^http:\/\//i.test(server.trim()) && !/^http:\/\/(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(server.trim());
  const pushLabel = push.status === 'registered' ? s.ui.pushRegistered : push.status === 'denied' ? s.ui.pushDenied : (push.detail ?? s.ui.pushUnknown);
  const [conn, setConn] = useState<string | null>(null);

  return (
    <Screen title={s.settings}>
      <Card>
        <AppText variant="body">{user ? fmt(s.ui.signedInAs, { name: user.full_name || user.email }) : s.ui.notSignedIn}</AppText>
        {user ? <BigButton compact label={s.ui.logout} icon="logout" onPress={() => void logout()} /> : <BigButton compact label={s.ui.login} icon="login" variant="primary" onPress={() => navigation.navigate('Login')} />}
        {!user ? <BigButton compact label={s.ui.register} icon="account-plus" onPress={() => navigation.navigate('Register')} /> : null}
        {user ? (
          <>
            <AppText variant="small" accessibilityLiveRegion="polite">
              {fmt(s.ui.pushState, { s: pushLabel })}
            </AppText>
            {push.status !== 'registered' ? <BigButton compact label="Включить уведомления" icon="bell-ring" onPress={() => void registerForPush()} /> : null}
          </>
        ) : null}
      </Card>

      <Card>
        <AppText variant="heading" bold accessibilityRole="header">
          {s.ui.accessibility}
        </AppText>
        <Toggle label={s.ui.minimalMode} value={st.minimalMode} onChange={(minimalMode) => st.set({ minimalMode })} />
        <Toggle label={s.ui.reduceMotion} value={st.reduceMotion} onChange={(reduceMotion) => st.set({ reduceMotion })} />
        <Choice
          label={s.ui.speechOutput}
          value={st.speechOutput}
          onChange={(speechOutput) => {
            st.set({ speechOutput });
            void say(speechOutput === 'screenReader' ? s.ui.speechOutputSr : s.ui.speechOutputApp, 'high');
          }}
          options={[{ value: 'app', label: s.ui.speechOutputApp }, { value: 'screenReader', label: s.ui.speechOutputSr }]}
        />
        <AppText variant="small" color={t.c.textMuted}>
          {s.ui.speechOutputHint}
        </AppText>
      </Card>

      {user?.role === 'USER' ? (
        <Card>
          <AppText variant="heading" bold accessibilityRole="header">
            {s.ui.privacy}
          </AppText>
          <Toggle label={s.ui.shareLocation} value={st.locationSharing} onChange={(v) => void setSharing({ location_sharing: v }).catch(() => say(s.ui.errorGeneric, 'high'))} />
          <Toggle label={s.ui.shareRoutes} value={st.routeNotifications} onChange={(v) => void setSharing({ route_notifications: v }).catch(() => say(s.ui.errorGeneric, 'high'))} />
          <BigButton compact label={s.ui.trustedTitle} icon="account-heart" onPress={() => navigation.navigate('Trusted')} />
        </Card>
      ) : null}

      <Choice label={s.ui.language} value={st.lang} onChange={(lang) => st.set({ lang })} options={[{ value: 'ru', label: 'Русский' }, { value: 'kk', label: 'Қазақша' }, { value: 'en', label: 'English' }]} />
      {st.lang === 'kk' && tts.hasKazakhVoice === false ? (
        <AppText variant="small" color={t.c.warning}>
          {s.ui.kazakhVoiceMissing}
        </AppText>
      ) : null}
      <Choice label={s.ui.speechRate} value={st.speechRate} onChange={(speechRate) => { st.set({ speechRate }); void say(s.greeting, 'critical'); }} options={[{ value: 0.75, label: '0.75×' }, { value: 0.95, label: '1×' }, { value: 1.2, label: '1.25×' }, { value: 1.5, label: '1.5×' }]} />
      <Choice label={s.ui.volume} value={st.volume} onChange={(volume) => st.set({ volume })} options={[{ value: 0.5, label: '50%' }, { value: 0.75, label: '75%' }, { value: 1, label: '100%' }]} />
      <Choice label={s.ui.warningFrequency} value={st.warningFrequency} onChange={(warningFrequency) => st.set({ warningFrequency })} options={[{ value: 'minimal', label: s.ui.freqMinimal }, { value: 'normal', label: s.ui.freqNormal }, { value: 'frequent', label: s.ui.freqFrequent }]} />
      <Toggle label={s.ui.haptics} value={st.hapticsEnabled} onChange={(hapticsEnabled) => st.set({ hapticsEnabled })} />
      <Choice label={s.ui.hapticIntensity} value={st.hapticIntensity} onChange={(hapticIntensity) => st.set({ hapticIntensity })} options={[{ value: 'low', label: s.ui.freqMinimal }, { value: 'normal', label: s.ui.freqNormal }, { value: 'high', label: s.ui.freqFrequent }]} />
      <Toggle label={s.ui.highContrast} value={st.highContrast} onChange={(highContrast) => st.set({ highContrast })} />
      <Choice label={s.ui.textScale} value={st.textScale} onChange={(textScale) => st.set({ textScale })} options={[{ value: 1, label: 'A' }, { value: 1.25, label: 'A+' }, { value: 1.5, label: 'A++' }, { value: 1.8, label: 'A+++' }]} />
      <Toggle label={s.ui.autoListen} value={st.autoListen} onChange={(autoListen) => st.set({ autoListen })} />
      <Toggle label="Навигация при выключенном экране" hint="Android: постоянное уведомление и разрешение «Всегда»" value={st.backgroundNavigation} onChange={(backgroundNavigation) => st.set({ backgroundNavigation })} />
      <Toggle label={fmt(s.ui.bleState, { s: ble })} value={st.beaconScanning} onChange={(beaconScanning) => st.set({ beaconScanning })} />

      <Card>
        <AppText variant="heading" bold accessibilityRole="header">
          {s.ui.trustedContact}
        </AppText>
        <Field label={s.ui.contactName} value={st.trustedName} onChange={(trustedName) => st.set({ trustedName })} />
        <Field label={s.ui.contactPhone} value={st.trustedPhone} onChange={(trustedPhone) => st.set({ trustedPhone })} keyboard="phone-pad" />
      </Card>

      <Card>
        <Field label={s.ui.serverUrl} value={server} onChange={setServer} keyboard="url" />
        {insecure ? (
          <AppText variant="small" color={t.c.warning} accessibilityRole="alert">
            {s.ui.insecureServer}
          </AppText>
        ) : null}
        <BigButton
          compact
          label={s.ui.testConnection}
          icon="lan-connect"
          onPress={async () => {
            st.set({ serverUrl: server.trim().replace(/\/$/, '') });
            try {
              await api.health();
              setConn(s.ui.connectionOk);
              void regionStore.sync();
            } catch {
              setConn(s.ui.connectionFail);
            }
          }}
        />
        {conn ? (
          <AppText variant="body" accessibilityLiveRegion="polite">
            {conn}
          </AppText>
        ) : null}
        <AppText variant="small" color={t.c.textMuted}>
          {fmt(s.ui.regionSource, { src: regionSource === 'server' ? s.ui.srcServer : regionSource === 'cache' ? s.ui.srcCache : s.ui.srcAsset })}
        </AppText>
      </Card>

      <BigButton label={s.demo} icon="test-tube" onPress={() => navigation.navigate('Demo')} />
      <BigButton label={s.ui.commandsHelp} icon="help-circle" onPress={() => void say(s.help, 'high')} />
      <BigButton label={s.ui.about} icon="information" onPress={() => navigation.navigate('About')} />
    </Screen>
  );
}
