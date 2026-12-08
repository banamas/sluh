// Helper (trusted contact) cabinet in the app: who is connected, where they are and how fresh that
// position is, where they are going, SOS with acknowledge and call, events, invite code entry.
// Push notifications open this screen; it also refreshes every 15 s while visible.
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useCallback, useEffect, useState } from 'react';
import { Alert, TextInput, View } from 'react-native';
import { fmt, S } from '../i18n';
import { SluhMap } from '../map/MapView';
import { api } from '../services/api';
import { regionStore } from '../services/regionStore';
import { callNumber } from '../services/sos';
import { logout, type RootParams, say, takePendingInvite } from '../session/controller';
import { useApp } from '../state/app';
import { useSettings } from '../state/settings';
import { AppText, BigButton, Card, Row, Screen } from '../ui/components';
import { useTheme } from '../ui/theme';

type Props = NativeStackScreenProps<RootParams, 'Helper'>;

const time = (v?: string | null) => (v ? new Date(v).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }) : '—');

export function ageText(updatedAt: string | null | undefined, now: number, s: ReturnType<typeof S>): { text: string; stale: boolean } {
  if (!updatedAt) return { text: s.ui.sharingPaused, stale: true };
  const sec = Math.max(0, (now - Date.parse(updatedAt)) / 1000);
  const rel = sec < 60 ? s.ui.updatedJustNow : fmt(s.ui.updatedMinAgo, { n: Math.floor(sec / 60) });
  return { text: fmt(s.ui.lastUpdate, { t: rel }), stale: sec > 120 };
}

export function HelperScreen({ navigation, route }: Props) {
  const t = useTheme();
  const lang = useSettings((s) => s.lang);
  const s = S(lang);
  const user = useApp((a) => a.user);
  const dataRev = useApp((a) => a.dataRev);
  const [users, setUsers] = useState<any[]>([]);
  const [events, setEvents] = useState<any[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [active, setActive] = useState<any>(null);
  const [code, setCode] = useState(route.params?.invite ?? takePendingInvite() ?? '');
  const [msg, setMsg] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());

  const load = useCallback(async () => {
    try {
      const [u, ev] = await Promise.all([api.assisted(), api.helperEvents()]);
      setUsers(u);
      setEvents(ev.events);
      setSelected((cur) => cur ?? u[0]?.user_id ?? null);
      setMsg(null);
    } catch (e: any) {
      setMsg(e?.userMessage ?? s.ui.errorGeneric);
    }
  }, [s]);

  useEffect(() => {
    if (!user) return;
    void load();
    void say(s.helperIntro, 'low');
    const poll = setInterval(() => void load(), 15_000);
    const tick = setInterval(() => setNow(Date.now()), 10_000);
    return () => {
      clearInterval(poll);
      clearInterval(tick);
    };
  }, [user, load]);

  useEffect(() => {
    if (selected == null) return setActive(null);
    api.assistedRoute(selected).then((r) => setActive(r.active ? r : null)).catch(() => setActive(null));
  }, [selected, users]);

  if (!user) {
    return (
      <Screen title={s.ui.helperCabinet}>
        <AppText variant="body">{s.ui.needAccount}</AppText>
        <BigButton label={s.ui.register} icon="account-plus" variant="primary" onPress={() => navigation.navigate('Register', { invite: code || undefined })} />
        <BigButton label={s.ui.login} icon="login" onPress={() => navigation.navigate('Login')} />
      </Screen>
    );
  }

  const sel = users.find((u) => u.user_id === selected);
  const sos = users.filter((u) => u.active_sos);

  return (
    <Screen title={s.ui.helperCabinet} back={false}>
      {msg ? (
        <AppText variant="body" color={t.c.danger} accessibilityRole="alert">
          {msg}
        </AppText>
      ) : null}

      {sos.map((u) => (
        <Card key={u.active_sos.id} style={{ borderColor: t.c.sos, borderWidth: 3 }}>
          <AppText variant="heading" bold accessibilityRole="alert">
            {u.active_sos.is_demo ? '[DEMO] ' : ''}SOS: {u.name} · {time(u.active_sos.created_at)}
          </AppText>
          <AppText variant="body">
            {u.active_sos.lat != null ? `${u.active_sos.lat.toFixed(5)}, ${u.active_sos.lon.toFixed(5)} (±${Math.round(u.active_sos.accuracy_m ?? 0)} м), ${time(u.active_sos.fix_at ?? u.active_sos.created_at)}` : 'Координаты недоступны'}
          </AppText>
          <Row>
            {u.phone ? <BigButton compact label={`${s.ui.call}: ${u.phone}`} icon="phone" variant="primary" onPress={() => void callNumber(u.phone)} style={{ flexGrow: 1 }} /> : null}
            {u.active_sos.status === 'active' ? (
              <BigButton compact label={s.ui.acknowledge} icon="check" onPress={async () => void (await api.ackSos(u.active_sos.id, 'acknowledged').catch(() => undefined), await load())} style={{ flexGrow: 1 }} />
            ) : null}
            <BigButton compact label={s.ui.resolve} icon="close" variant="ghost" onPress={async () => void (await api.ackSos(u.active_sos.id, 'resolved').catch(() => undefined), await load())} style={{ flexGrow: 1 }} />
          </Row>
          <AppText variant="small" color={t.c.textMuted}>
            {s.ui.sosNotEmergency}
          </AppText>
        </Card>
      ))}

      {users.map((u) => {
        const age = u.sharing_paused || !u.permissions?.location ? { text: s.ui.sharingPaused, stale: true } : ageText(u.location?.updated_at, now, s);
        const ar = u.active_route;
        const label = `${u.name}. ${age.text}. ${ar ? `${fmt(s.ui.goingTo, { name: ar.destination.name ?? '' })}${ar.eta_at ? `, ${fmt(s.ui.eta, { t: time(ar.eta_at) })}` : ''}` : ''}`;
        return (
          <Card key={u.user_id} style={{ borderColor: selected === u.user_id ? t.c.accent : t.c.border, borderWidth: selected === u.user_id ? 3 : t.borderWidth }}>
            <BigButton compact label={label} variant="ghost" onPress={() => setSelected(u.user_id)} accessibilityState={{ selected: selected === u.user_id }} />
            <AppText variant="body" color={age.stale ? t.c.warning : t.c.safe}>
              {age.text}
              {u.location?.accuracy_m != null ? ` · ±${Math.round(u.location.accuracy_m)} м` : ''}
              {u.battery_level != null ? ` · ${Math.round(u.battery_level * 100)}%` : ''}
            </AppText>
            {u.client_state === 'background' ? <AppText variant="small" color={t.c.textMuted}>Приложение у пользователя свёрнуто — обновления могут приходить реже.</AppText> : null}
            {ar ? (
              <AppText variant="body">
                {fmt(s.ui.goingTo, { name: ar.destination.name ?? '' })} · {Math.round(ar.distance_m)} м · {time(ar.started_at)}
                {ar.remaining_m != null ? ` · ~${Math.round(ar.remaining_m)} м` : ''}
                {ar.eta_at ? ` · ${fmt(s.ui.eta, { t: time(ar.eta_at) })}` : ''}
              </AppText>
            ) : null}
            <Row>
              {u.phone ? <BigButton compact label={`${s.ui.call}: ${u.phone}`} icon="phone" onPress={() => void callNumber(u.phone)} style={{ flexGrow: 1 }} /> : null}
              <BigButton
                compact
                label={s.ui.leave}
                icon="account-remove"
                variant="ghost"
                onPress={() =>
                  Alert.alert(s.ui.leave, u.name, [
                    { text: s.ui.cancel, style: 'cancel' },
                    { text: s.ui.leave, style: 'destructive', onPress: () => void api.leaveUser(u.user_id).then(load) },
                  ])
                }
                style={{ flexGrow: 1 }}
              />
            </Row>
          </Card>
        );
      })}

      {sel?.location ? (
        <SluhMap
          bundle={regionStore.get()?.bundle ?? null}
          dataRev={dataRev}
          route={active?.remaining?.coordinates ?? active?.geometry?.coordinates ?? null}
          position={{ lon: sel.location.lon, lat: sel.location.lat, accuracy: sel.location.accuracy_m ?? 10 }}
          height={300}
          accessibilityLabel={`${sel.name}: ${sel.location.lat.toFixed(5)}, ${sel.location.lon.toFixed(5)}`}
        />
      ) : null}

      {!users.length ? (
        <Card>
          <AppText variant="body">{s.ui.noAssisted}</AppText>
        </Card>
      ) : null}

      <Card>
        <AppText variant="heading" bold accessibilityRole="header">
          {s.ui.acceptInvite}
        </AppText>
        <TextInput
          value={code}
          onChangeText={(v) => setCode(v.toUpperCase())}
          accessibilityLabel={s.ui.inviteCodeLabel}
          placeholder="ABCD-2345"
          autoCapitalize="characters"
          autoCorrect={false}
          style={{ minHeight: 64, fontSize: t.size('heading'), color: t.c.text, backgroundColor: t.c.surface, borderColor: t.c.border, borderWidth: Math.max(2, t.borderWidth), borderRadius: t.radius, paddingHorizontal: 16, letterSpacing: 3 }}
        />
        <BigButton
          label={s.ui.acceptInvite}
          icon="account-check"
          variant="primary"
          disabled={code.replace(/[^A-Za-z0-9]/g, '').length < 8}
          onPress={async () => {
            try {
              const r = await api.acceptInvite(code);
              setCode('');
              void say(r.message, 'high');
              setMsg(r.message);
            } catch (e: any) {
              void say(e?.userMessage ?? s.ui.errorGeneric, 'high');
              setMsg(e?.userMessage ?? s.ui.errorGeneric);
            }
          }}
        />
      </Card>

      <Card>
        <AppText variant="heading" bold accessibilityRole="header">
          {s.ui.events}
        </AppText>
        <View style={{ gap: 10 }}>
          {events.slice(0, 15).map((e) => (
            <View key={e.id} accessible accessibilityLabel={`${e.title}. ${e.body}`}>
              <AppText variant="body" bold>
                {e.title}
              </AppText>
              <AppText variant="small">{e.body}</AppText>
              <AppText variant="small" color={t.c.textMuted}>
                {new Date(e.created_at).toLocaleString('ru-RU')}
              </AppText>
            </View>
          ))}
        </View>
      </Card>

      <BigButton compact label={s.settings} icon="cog" onPress={() => navigation.navigate('Settings')} />
      <BigButton compact label={s.ui.logout} icon="logout" variant="ghost" onPress={async () => void (await logout(), navigation.reset({ index: 0, routes: [{ name: 'Home' }] }))} />
    </Screen>
  );
}
