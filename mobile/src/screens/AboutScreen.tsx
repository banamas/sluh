import Constants from 'expo-constants';
import { S } from '../i18n';
import { stt } from '../services/stt';
import { useApp } from '../state/app';
import { useSettings } from '../state/settings';
import { AppText, Card, Screen } from '../ui/components';
import { useTheme } from '../ui/theme';

export function AboutScreen() {
  const t = useTheme();
  const lang = useSettings((s) => s.lang);
  const region = useApp((s) => s.regionLabel);
  const ble = useApp((s) => s.bleStatus);
  const s = S(lang);
  return (
    <Screen title={s.ui.about}>
      <Card style={{ borderColor: t.c.warning, borderWidth: 2 }}>
        <AppText variant="body" bold>
          {s.disclaimer}
        </AppText>
        <AppText variant="body">{s.safetyNote}</AppText>
      </Card>
      <Card>
        <AppText variant="heading" bold accessibilityRole="header">
          {s.ui.sources}
        </AppText>
        <AppText variant="body">• {region}</AppText>
        <AppText variant="body">• Карта и пешеходная сеть: © OpenStreetMap contributors (ODbL).</AppText>
        <AppText variant="body">• {s.demoData}: препятствия, маячки, боковой вход и зоны помечены DEMO и требуют полевой проверки.</AppText>
        <AppText variant="body">• Анализ изображения: YOLOX-nano на сервере SLUH и/или Claude Vision (если настроен ключ).</AppText>
      </Card>
      <Card>
        <AppText variant="heading" bold accessibilityRole="header">
          Возможности этой сборки
        </AppText>
        <AppText variant="body">Голосовой ввод: {stt.available ? 'доступен' : 'недоступен (нужна сборка APK или установка Google-распознавания)'}</AppText>
        <AppText variant="body">BLE-маячки: {ble}</AppText>
        <AppText variant="body">SOS: уведомление помощнику через сервер SLUH, SMS с координатами, звонок. SLUH не вызывает экстренные службы сам.</AppText>
      </Card>
      <AppText variant="small" color={t.c.textMuted}>
        SLUH {Constants.expoConfig?.version ?? ''} · Sound-based Local Urban Help · AQMOLA POWER 2026
      </AppText>
    </Screen>
  );
}
