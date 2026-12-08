// "Что передо мной?": single-frame analysis (no video streaming). Quick mode re-analyses every few
// seconds and only speaks when something changed.
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';
import { useCallback, useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { fmt, S } from '../i18n';
import { type AiResult, api } from '../services/api';
import { vibrate } from '../services/haptics';
import { type RootParams, say } from '../session/controller';
import { useApp } from '../state/app';
import { useSettings } from '../state/settings';
import { AppText, BigButton, Card, Icon, Row, Screen, Toggle } from '../ui/components';
import { useTheme } from '../ui/theme';

type Props = NativeStackScreenProps<RootParams, 'Camera'>;

export function CameraScreen({ route }: Props) {
  const t = useTheme();
  const lang = useSettings((s) => s.lang);
  const demo = useSettings((s) => s.demoMode);
  const s = S(lang);
  const [perm, requestPerm] = useCameraPermissions();
  const cam = useRef<CameraView>(null);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<AiResult | null>(null);
  const [quick, setQuick] = useState(false);
  const [realAi, setRealAi] = useState<boolean | null>(null);
  const lastSpeech = useRef('');

  useEffect(() => {
    if (!perm?.granted) void requestPerm();
    api.aiStatus().then((r) => setRealAi(r.real_provider_available)).catch(() => setRealAi(false));
  }, []);

  const analyze = useCallback(
    async (fromQuick = false) => {
      if (busy || !cam.current || !ready) return;
      setBusy(true);
      if (!fromQuick) {
        vibrate('tick');
        void say(s.aiAnalyzing, 'low');
      }
      try {
        const photo = await cam.current.takePictureAsync({ quality: 0.6, skipProcessing: true, shutterSound: false });
        const small = await manipulateAsync(photo.uri, [{ resize: { width: 768 } }], { compress: 0.7, format: SaveFormat.JPEG });
        const fix = useApp.getState().fix;
        // The scripted DEMO answer is only used in Demo Mode when no real AI is configured.
        const useDemo = demo && realAi === false;
        const r = await api.analyzeImage(small.uri, lang, useDemo, fix ? { lat: String(fix.lat), lon: String(fix.lon) } : {});
        setResult(r);
        if (!fromQuick || r.speech !== lastSpeech.current) {
          lastSpeech.current = r.speech;
          if (r.warnings.length) vibrate('warning');
          void say(r.speech, r.warnings.length ? 'high' : 'normal');
        }
      } catch (e: any) {
        void say(e?.userMessage && e.code !== 'network' ? e.userMessage : s.aiUnavailable, 'high');
        setQuick(false);
      } finally {
        setBusy(false);
      }
    },
    [busy, ready, demo, realAi, lang],
  );

  useEffect(() => {
    if (route.params?.auto && ready && realAi !== null) void analyze();
  }, [ready, realAi]);

  useEffect(() => {
    if (!quick) return;
    const id = setInterval(() => void analyze(true), 4000);
    return () => clearInterval(id);
  }, [quick, analyze]);

  if (!perm?.granted) {
    return (
      <Screen title={s.camera}>
        <AppText variant="heading">{s.ui.noCameraPermission}</AppText>
        <BigButton label={s.ui.grant} icon="camera" variant="primary" onPress={() => void requestPerm()} />
      </Screen>
    );
  }

  return (
    <Screen title={s.camera}>
      <View style={{ height: 300, borderRadius: t.radius, overflow: 'hidden', borderWidth: t.borderWidth, borderColor: t.c.border }} accessible accessibilityLabel={s.camera}>
        <CameraView ref={cam} style={{ flex: 1 }} facing="back" onCameraReady={() => setReady(true)} animateShutter={false} />
      </View>
      <BigButton label={busy ? s.aiAnalyzing : s.ui.describe} icon="eye" variant="primary" disabled={busy || !ready} onPress={() => void analyze()} testID="describe" />
      <Toggle label={s.ui.quickMode} value={quick} onChange={setQuick} hint="Анализ кадра каждые 4 секунды, озвучиваются только изменения" />
      {result ? (
        <Card accessibilityLabel={result.speech}>
          {result.is_demo ? (
            <AppText variant="small" bold color={t.c.demo}>
              {s.ui.demoAiNote}
            </AppText>
          ) : null}
          <AppText variant="heading" bold>
            {result.speech}
          </AppText>
          {result.objects.map((o, i) => (
            <Row key={i} style={{ alignItems: 'center', flexWrap: 'nowrap' }}>
              <Icon name={o.hazard ? 'alert' : 'eye-outline'} size={22} color={o.hazard ? t.c.warning : t.c.textMuted} />
              <AppText variant="body" style={{ flex: 1 }}>
                {o.label_text} · {o.position} · {fmt(s.ui.confidence, { p: Math.round(o.confidence * 100) })}
              </AppText>
            </Row>
          ))}
          <AppText variant="small" color={t.c.textMuted}>
            {fmt(s.ui.aiProvider, { p: `${result.provider} (${result.model})` })}
          </AppText>
          {result.notes.map((n, i) => (
            <AppText key={i} variant="small" color={t.c.textMuted}>
              {n}
            </AppText>
          ))}
        </Card>
      ) : null}
    </Screen>
  );
}
