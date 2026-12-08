// "Вызвать помощь": two clearly separate actions.
//  1. The SLUH SOS alert to confirmed trusted contacts — protected by a 3-second hold (or a countdown with
//     TalkBack/VoiceOver), with an honest delivery status. Opening this screen never sends anything.
//  2. An ordinary phone call (helper or 112) that the user confirms in the phone app.
// SLUH never contacts emergency services by itself.
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useEffect, useState } from 'react';
import { fmt, S } from '../i18n';
import { callNumber, type SosResult } from '../services/sos';
import { helperPhone, lastSosResult, type RootParams, triggerSos } from '../session/controller';
import { useApp } from '../state/app';
import { useSettings } from '../state/settings';
import { AppText, BigButton, Card, Icon, Row, Screen } from '../ui/components';
import { useTheme } from '../ui/theme';
import { SosButton } from '../ui/widgets';

type Props = NativeStackScreenProps<RootParams, 'Sos'>;

/** An alert older than this is history, not the current state of this screen. */
const RECENT_MS = 30 * 60_000;

/** Exactly what is known about delivery — never "delivered" before someone confirmed it. */
export function sosStatusText(res: SosResult, s: ReturnType<typeof S>): string {
  if (res.acknowledgedBy) return fmt(s.sosAcknowledged, { name: res.acknowledgedBy });
  if (!res.signedIn) return s.sosNotSignedIn;
  if (res.queued) return s.sosQueued;
  if (res.helperReached) return s.sosSentOnline;
  if (res.serverAccepted) return res.deliveryText ?? `${s.sosAccepted} ${res.pushSent ? s.sosPushSent : s.sosHelperOffline}`;
  return res.error ?? s.ui.sosServerFail;
}

function timeText(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function SosScreen({ route }: Props) {
  const t = useTheme();
  const lang = useSettings((s) => s.lang);
  const demo = useSettings((s) => s.demoMode);
  useSettings((s) => s.trustedPhone); // re-render when the typed number changes
  const fix = useApp((s) => s.fix);
  const user = useApp((s) => s.user);
  const online = useApp((s) => s.online);
  const contacts = useApp((s) => s.sosContacts);
  const s = S(lang);
  const [res, setRes] = useState<SosResult | null>(lastSosResult());
  const [, tick] = useState(0);

  useEffect(() => {
    // Demo screen only ("Показать SOS"): the demo explicitly asks to send a [DEMO] alert.
    if (route.params?.auto && demo) void triggerSos().then(setRes);
    const id = setInterval(() => {
      setRes(lastSosResult());
      tick((n) => n + 1);
    }, 1000);
    return () => clearInterval(id);
  }, []);

  const recent = res && Date.now() - res.at < RECENT_MS ? res : null;
  // "Sent" only when the server stored it or the phone queued it for sending; otherwise say it was not sent.
  const sentHeading = recent ? fmt(recent.serverAccepted || recent.queued ? s.ui.sosSentAt : s.ui.sosNotSentAt, { time: timeText(recent.at) }) : '';
  const phone = helperPhone();
  const recipients = !user
    ? s.ui.sosSignedOut
    : contacts == null
      ? s.ui.sosRecipientsUnknown
      : contacts.length
        ? fmt(s.ui.sosRecipients, { names: contacts.map((c) => c.name).join(', ') })
        : s.ui.sosNoRecipients;

  return (
    <Screen title={s.ui.mainHelp}>
      <AppText variant="body">{s.ui.sosIntro}</AppText>

      {recent ? (
        <Card accessibilityLabel={`${demo ? '[DEMO] ' : ''}${sentHeading} ${sosStatusText(recent, s)}`} style={{ borderColor: t.c.sos, borderWidth: 3 }}>
          <Row style={{ alignItems: 'center', flexWrap: 'nowrap' }}>
            <Icon name={recent.helperReached ? 'check-circle' : recent.serverAccepted || recent.queued ? 'clock-check-outline' : 'close-circle'} size={40} color={recent.helperReached ? t.c.safe : t.c.warning} />
            <AppText variant="heading" bold style={{ flex: 1 }}>
              {demo ? '[DEMO] ' : ''}
              {sentHeading}
            </AppText>
          </Row>
          <AppText variant="body">{sosStatusText(recent, s)}</AppText>
          {recent.smsOpened ? (
            <AppText variant="small" color={t.c.textMuted}>
              {s.ui.sosSms}
            </AppText>
          ) : null}
        </Card>
      ) : null}

      <Card>
        <AppText variant="heading" bold accessibilityRole="header">
          {s.ui.sosSignalTitle}
        </AppText>
        <AppText variant="body">{recipients}</AppText>
        {!online && user ? (
          <AppText variant="body" color={t.c.warning}>
            {s.ui.sosOfflineNote}
          </AppText>
        ) : null}
        <SosButton testID="sos-send" title={recent ? s.ui.sosAgainTitle : s.ui.sosButtonTitle} onTrigger={() => void triggerSos().then(setRes)} />
        {fix ? (
          <AppText variant="small" color={t.c.textMuted} selectable accessibilityLabel={`${s.ui.coordinates}: ${fix.lat.toFixed(5)}, ${fix.lon.toFixed(5)}, ±${Math.round(fix.accuracy)} м`}>
            {s.ui.coordinates}: {fix.lat.toFixed(5)}, {fix.lon.toFixed(5)} (±{Math.round(fix.accuracy)} м)
          </AppText>
        ) : null}
      </Card>

      <Card>
        <AppText variant="heading" bold accessibilityRole="header">
          {s.ui.sosCallTitle}
        </AppText>
        <AppText variant="small" color={t.c.textMuted}>
          {s.ui.sosCallNote}
        </AppText>
        {phone ? <BigButton label={`${s.ui.call}: ${phone.name}`} icon="phone" variant="primary" onPress={() => void callNumber(phone.phone)} /> : null}
        <BigButton label={s.ui.call112} icon="phone-alert" variant="danger" onPress={() => void callNumber('112')} />
        <AppText variant="small" color={t.c.textMuted}>
          {s.ui.sosNotEmergency}
        </AppText>
      </Card>
    </Screen>
  );
}
