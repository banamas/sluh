// "Препятствие" -> "Что произошло?" -> one tap. GPS, time, user and comment are attached.
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useEffect, useState } from 'react';
import { TextInput } from 'react-native';
import { S } from '../i18n';
import { vibrate } from '../services/haptics';
import { buildReport, REPORT_TYPES, reports, type ReportType } from '../services/reports';
import { type RootParams, say } from '../session/controller';
import { useApp } from '../state/app';
import { useSettings } from '../state/settings';
import type { IconName } from '../ui/components';
import { AppText, BigButton, Card, Screen } from '../ui/components';
import { useTheme } from '../ui/theme';

type Props = NativeStackScreenProps<RootParams, 'Report'>;

const ICONS: Record<ReportType, IconName> = {
  construction_barrier: 'cone',
  pit: 'circle-slice-8',
  closed_passage: 'minus-circle',
  broken_pavement: 'texture-box',
  stairs: 'stairs',
  other: 'help-circle',
};

export function ReportScreen({ navigation }: Props) {
  const t = useTheme();
  const lang = useSettings((s) => s.lang);
  const s = S(lang);
  const fix = useApp((st) => st.fix);
  const [comment, setComment] = useState('');
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    void say(s.reportWhat, 'normal');
  }, []);

  const submit = async (type: ReportType) => {
    if (!fix) {
      void say(s.gpsUnavailable, 'high');
      return;
    }
    const status = await reports.submit(buildReport(type, fix, comment));
    const msg = status === 'sent' ? s.reportThanks : s.reportQueued;
    vibrate('notify');
    setDone(msg);
    await say(msg, 'high');
    setTimeout(() => navigation.goBack(), 1500);
  };

  return (
    <Screen title={s.report}>
      <AppText variant="title" bold accessibilityRole="header">
        {s.reportWhat}
      </AppText>
      {REPORT_TYPES.map((type) => (
        <BigButton key={type} label={s.reportTypes[type]} icon={ICONS[type]} onPress={() => void submit(type)} variant={type === 'construction_barrier' ? 'primary' : 'secondary'} />
      ))}
      <TextInput
        value={comment}
        onChangeText={setComment}
        placeholder={s.ui.reportComment}
        placeholderTextColor={t.c.textMuted}
        accessibilityLabel={s.ui.reportComment}
        multiline
        style={{ minHeight: 80, fontSize: t.size('body'), color: t.c.text, backgroundColor: t.c.surface, borderColor: t.c.border, borderWidth: Math.max(2, t.borderWidth), borderRadius: t.radius, padding: 14 }}
      />
      {fix ? (
        <AppText variant="small" color={t.c.textMuted}>
          GPS: {fix.lat.toFixed(5)}, {fix.lon.toFixed(5)} ±{Math.round(fix.accuracy)} м
        </AppText>
      ) : null}
      {done ? (
        <Card accessibilityLabel={done}>
          <AppText variant="heading" bold>
            {done}
          </AppText>
        </Card>
      ) : null}
    </Screen>
  );
}
