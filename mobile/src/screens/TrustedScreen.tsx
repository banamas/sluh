// Trusted contact (helper) management for the assisted user. The user decides who is connected and
// what each helper receives; nothing is shared before the user confirms a specific person.
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Share, View } from 'react-native';
import { fmt, S } from '../i18n';
import { api, type Invite, type TrustedContacts } from '../services/api';
import { refreshContacts, type RootParams, say, setSharing } from '../session/controller';
import { useApp } from '../state/app';
import { useSettings } from '../state/settings';
import { AppText, BigButton, Card, Row, Screen, Toggle } from '../ui/components';
import { useTheme } from '../ui/theme';

type Props = NativeStackScreenProps<RootParams, 'Trusted'>;

export function TrustedScreen({ navigation }: Props) {
  const t = useTheme();
  const lang = useSettings((s) => s.lang);
  const s = S(lang);
  const user = useApp((a) => a.user);
  const [data, setData] = useState<TrustedContacts | null>(null);
  const [invites, setInvites] = useState<Invite[]>([]);
  const [perms, setPerms] = useState({ can_view_location: true, can_view_routes: true, notify_routes: true });
  const [error, setError] = useState<string | null>(null);
  const announced = useRef(new Set<number>());

  const load = useCallback(async () => {
    try {
      const [c, inv] = await Promise.all([refreshContacts(), api.invites()]);
      if (c) setData(c);
      setInvites(inv);
      for (const i of inv) {
        if (i.status === 'awaiting_confirmation' && i.helper && !announced.current.has(i.id)) {
          announced.current.add(i.id);
          void say(fmt(s.ui.helperAwaiting, { name: i.helper.name }), 'high');
        }
      }
      setError(null);
    } catch (e: any) {
      setError(e?.userMessage ?? s.ui.errorGeneric);
    }
  }, [s]);

  useEffect(() => {
    if (!user || user.role !== 'USER') return;
    void load();
    const id = setInterval(() => void load(), 8000); // notice when the helper has entered the code
    return () => clearInterval(id);
  }, [user, load]);

  if (!user || user.role !== 'USER') {
    return (
      <Screen title={s.ui.trustedTitle}>
        <AppText variant="body">{s.ui.needAccount}</AppText>
        <BigButton label={s.ui.register} icon="account-plus" variant="primary" onPress={() => navigation.navigate('Register')} />
        <BigButton label={s.ui.login} icon="login" onPress={() => navigation.navigate('Login')} />
      </Screen>
    );
  }

  const pending = invites.find((i) => i.status === 'pending');
  const awaiting = invites.filter((i) => i.status === 'awaiting_confirmation');

  const createInvite = async () => {
    try {
      const inv = await api.createInvite();
      setInvites([inv, ...invites.filter((i) => i.status === 'awaiting_confirmation')]);
      void say(fmt(s.inviteCode, { code: inv.spoken_code }), 'high');
      await Share.share({ message: inv.share_text }).catch(() => undefined);
    } catch (e: any) {
      void say(e?.userMessage ?? s.ui.errorGeneric, 'high');
    }
  };

  return (
    <Screen title={s.ui.trustedTitle}>
      {error ? (
        <AppText variant="body" color={t.c.danger} accessibilityRole="alert">
          {error}
        </AppText>
      ) : null}

      <Card>
        <AppText variant="heading" bold accessibilityRole="header">
          {s.ui.privacy}
        </AppText>
        <Toggle label={s.ui.shareLocation} value={data?.location_sharing ?? true} onChange={(v) => void setSharing({ location_sharing: v }).then(load)} />
        <Toggle label={s.ui.shareRoutes} value={data?.route_notifications ?? true} onChange={(v) => void setSharing({ route_notifications: v }).then(load)} />
        <AppText variant="small" color={t.c.textMuted}>
          {s.ui.sosAlwaysShared}
        </AppText>
      </Card>

      {awaiting.map((inv) => (
        <Card key={inv.id} style={{ borderColor: t.c.accent, borderWidth: 3 }}>
          <AppText variant="heading" bold accessibilityRole="header">
            {fmt(s.ui.helperAwaiting, { name: inv.helper?.name ?? '' })}
          </AppText>
          <AppText variant="body">{inv.helper?.email}</AppText>
          <AppText variant="body" bold>
            {s.ui.shareWithHelper}
          </AppText>
          <Toggle label={s.ui.permLocation} value={perms.can_view_location} onChange={(v) => setPerms({ ...perms, can_view_location: v })} />
          <Toggle label={s.ui.permRoutes} value={perms.can_view_routes} onChange={(v) => setPerms({ ...perms, can_view_routes: v })} />
          <Toggle label={s.ui.permRouteNotify} value={perms.notify_routes} onChange={(v) => setPerms({ ...perms, notify_routes: v })} />
          <AppText variant="small" color={t.c.textMuted}>
            {s.ui.sosAlwaysShared}
          </AppText>
          <BigButton
            label={s.ui.confirmHelper}
            icon="check-bold"
            variant="primary"
            onPress={async () => {
              try {
                await api.confirmInvite(inv.id, perms);
                void say(s.ui.confirmHelper, 'normal');
                await load();
              } catch (e: any) {
                void say(e?.userMessage ?? s.ui.errorGeneric, 'high');
              }
            }}
          />
          <BigButton compact label={s.ui.declineHelper} icon="close-thick" onPress={async () => void (await api.declineInvite(inv.id).catch(() => undefined), await load())} />
        </Card>
      ))}

      {pending ? (
        <Card>
          <AppText variant="heading" bold accessibilityRole="header">
            {s.ui.inviteTitle}
          </AppText>
          <AppText variant="display" bold selectable accessibilityLabel={pending.spoken_code} style={{ letterSpacing: 4, textAlign: 'center' }}>
            {pending.code}
          </AppText>
          <AppText variant="small" color={t.c.textMuted}>
            {s.ui.inviteHowTo}
          </AppText>
          <Row>
            <BigButton compact label={s.ui.shareCode} icon="share-variant" variant="primary" onPress={() => void Share.share({ message: `SLUH: ${pending.code} — ${pending.link} ${pending.web_link}` }).catch(() => undefined)} style={{ flexGrow: 1 }} />
            <BigButton compact label={s.ui.speakCode} icon="volume-high" onPress={() => void say(fmt(s.inviteCode, { code: pending.spoken_code }), 'high')} style={{ flexGrow: 1 }} />
          </Row>
          <BigButton compact label={s.ui.cancelCode} icon="close" variant="ghost" onPress={async () => void (await api.declineInvite(pending.id).catch(() => undefined), await load())} />
        </Card>
      ) : (
        <BigButton label={s.ui.connectHelper} icon="account-plus" variant="primary" onPress={() => void createInvite()} />
      )}

      {data && !data.contacts.length && !awaiting.length ? (
        <Card>
          <AppText variant="body">{s.ui.noHelpers}</AppText>
        </Card>
      ) : null}

      {data?.contacts.map((c) => (
        <Card key={c.id}>
          <AppText variant="heading" bold>
            {c.name}
            {c.relation ? ` (${c.relation})` : ''}
          </AppText>
          <AppText variant="body" accessibilityLiveRegion="polite">
            {c.shared_now.length ? fmt(s.ui.sharedNow, { list: c.shared_now.join('; ') }) : s.ui.nothingShared}
          </AppText>
          <View style={{ gap: 8 }}>
            <Toggle label={s.ui.permLocation} value={c.can_view_location} onChange={(v) => void api.updateContact(c.id, { can_view_location: v }).then(load)} />
            <Toggle label={s.ui.permRoutes} value={c.can_view_routes} onChange={(v) => void api.updateContact(c.id, { can_view_routes: v }).then(load)} />
            <Toggle label={s.ui.permRouteNotify} value={c.notify_routes} onChange={(v) => void api.updateContact(c.id, { notify_routes: v }).then(load)} />
          </View>
          <BigButton
            compact
            label={`${s.ui.removeHelper}: ${c.name}`}
            icon="account-remove"
            variant="danger"
            onPress={() =>
              Alert.alert(s.ui.removeHelper, c.name, [
                { text: s.ui.cancel, style: 'cancel' },
                { text: s.ui.removeHelper, style: 'destructive', onPress: () => void api.removeContact(c.id).catch(() => undefined).then(load) },
              ])
            }
          />
        </Card>
      ))}
    </Screen>
  );
}
