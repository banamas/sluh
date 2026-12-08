// Account creation for both sides: the assisted user and the helper (trusted contact).
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useState } from 'react';
import { TextInput, View } from 'react-native';
import { S } from '../i18n';
import { register, type RootParams, say, takePendingInvite } from '../session/controller';
import { useSettings } from '../state/settings';
import { AppText, BigButton, Choice, Screen } from '../ui/components';
import { useTheme } from '../ui/theme';

type Props = NativeStackScreenProps<RootParams, 'Register'>;

export function RegisterScreen({ navigation, route }: Props) {
  const t = useTheme();
  const lang = useSettings((s) => s.lang);
  const s = S(lang);
  const invite = route.params?.invite ?? null;
  const [role, setRole] = useState<'USER' | 'CAREGIVER'>(invite ? 'CAREGIVER' : 'USER');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = { minHeight: 64, fontSize: t.size('heading'), color: t.c.text, backgroundColor: t.c.surface, borderColor: t.c.border, borderWidth: Math.max(2, t.borderWidth), borderRadius: t.radius, paddingHorizontal: 16 };

  const field = (label: string, value: string, set: (v: string) => void, extra: Record<string, unknown> = {}) => (
    <View style={{ gap: 6 }}>
      <AppText variant="body" bold>
        {label}
      </AppText>
      <TextInput value={value} onChangeText={set} accessibilityLabel={label} style={input} {...extra} />
    </View>
  );

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const u = await register({ email, password, full_name: name.trim(), role, phone });
      if (u.role === 'CAREGIVER') navigation.reset({ index: 0, routes: [{ name: 'Helper', params: { invite: invite ?? takePendingInvite() ?? undefined } }] });
      else navigation.reset({ index: 1, routes: [{ name: 'Home' }, { name: 'Trusted' }] });
    } catch (e: any) {
      const msg = e?.userMessage ?? s.ui.errorGeneric;
      setError(msg);
      void say(msg, 'high');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen title={s.ui.registerTitle}>
      <Choice
        label={s.ui.registerTitle}
        value={role}
        onChange={setRole}
        options={[
          { value: 'USER', label: s.ui.roleUser },
          { value: 'CAREGIVER', label: s.ui.roleHelper },
        ]}
      />
      {field(s.ui.fullName, name, setName, { autoComplete: 'name', autoCapitalize: 'words' })}
      {field(s.ui.email, email, setEmail, { autoCapitalize: 'none', keyboardType: 'email-address', autoComplete: 'email' })}
      {field(s.ui.phone, phone, setPhone, { keyboardType: 'phone-pad', autoComplete: 'tel' })}
      {field(`${s.ui.password} (${s.ui.passwordHint})`, password, setPassword, { secureTextEntry: true, autoComplete: 'new-password' })}
      {error ? (
        <AppText variant="body" color={t.c.danger} accessibilityRole="alert">
          {error}
        </AppText>
      ) : null}
      <BigButton label={s.ui.createAccount} icon="account-plus" variant="primary" disabled={busy || !email || password.length < 8 || !name.trim()} onPress={() => void submit()} />
      <BigButton label={s.ui.haveAccount} icon="login" variant="ghost" onPress={() => navigation.navigate('Login')} />
    </Screen>
  );
}
