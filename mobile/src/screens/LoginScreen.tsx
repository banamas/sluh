import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useState } from 'react';
import { TextInput, View } from 'react-native';
import { S } from '../i18n';
import type { AuthUser } from '../state/app';
import { login, loginDemo, type RootParams, say, takePendingInvite } from '../session/controller';
import { useSettings } from '../state/settings';
import { AppText, BigButton, Screen } from '../ui/components';
import { useTheme } from '../ui/theme';

type Props = NativeStackScreenProps<RootParams, 'Login'>;

export function LoginScreen({ navigation }: Props) {
  const t = useTheme();
  const lang = useSettings((s) => s.lang);
  const s = S(lang);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (fn: () => Promise<AuthUser>) => {
    setBusy(true);
    setError(null);
    try {
      const u = await fn();
      if (u.role === 'CAREGIVER' || u.role === 'ADMIN') navigation.reset({ index: 0, routes: [{ name: 'Helper', params: { invite: takePendingInvite() ?? undefined } }] });
      else navigation.navigate('Home');
    } catch (e: any) {
      const msg = e?.userMessage ?? s.ui.errorGeneric;
      setError(msg);
      void say(msg, 'high');
    } finally {
      setBusy(false);
    }
  };

  const input = { minHeight: 64, fontSize: t.size('heading'), color: t.c.text, backgroundColor: t.c.surface, borderColor: t.c.border, borderWidth: Math.max(2, t.borderWidth), borderRadius: t.radius, paddingHorizontal: 16 };

  return (
    <Screen title={s.ui.login}>
      <View style={{ gap: 6 }}>
        <AppText variant="body" bold>
          {s.ui.email}
        </AppText>
        <TextInput value={email} onChangeText={setEmail} autoCapitalize="none" keyboardType="email-address" autoComplete="email" accessibilityLabel={s.ui.email} style={input} />
      </View>
      <View style={{ gap: 6 }}>
        <AppText variant="body" bold>
          {s.ui.password}
        </AppText>
        <TextInput value={password} onChangeText={setPassword} secureTextEntry autoComplete="password" accessibilityLabel={s.ui.password} style={input} />
      </View>
      {error ? (
        <AppText variant="body" color={t.c.danger} accessibilityRole="alert">
          {error}
        </AppText>
      ) : null}
      <BigButton label={s.ui.signIn} icon="login" variant="primary" disabled={busy || !email || !password} onPress={() => void run(() => login(email, password))} />
      <BigButton label={s.ui.demoLogin} icon="account-star" disabled={busy} onPress={() => void run(loginDemo)} />
      <BigButton label={s.ui.register} icon="account-plus" onPress={() => navigation.navigate('Register')} />
      <BigButton label={s.ui.continueOffline} icon="arrow-right" variant="ghost" onPress={() => navigation.navigate('Home')} />
    </Screen>
  );
}
