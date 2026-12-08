// Speech recognition via Android SpeechRecognizer / iOS SFSpeechRecognizer (expo-speech-recognition).
// The native module exists only in a development/production build — in Expo Go the app falls back to
// the text field and quick-command buttons and says so instead of pretending to listen.
import { sttLocale } from '../i18n';
import type { Lang } from '../types';

type Module = typeof import('expo-speech-recognition').ExpoSpeechRecognitionModule;
let mod: Module | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  mod = require('expo-speech-recognition').ExpoSpeechRecognitionModule as Module;
} catch {
  mod = null;
}

export interface SttHandlers {
  onPartial?: (text: string) => void;
  onFinal: (text: string, alternatives: string[]) => void;
  onError: (code: string, message: string) => void;
  onEnd?: () => void;
}

const ERROR_TEXT: Record<string, string> = {
  'no-speech': 'Не удалось распознать адрес. Повторите.',
  'speech-timeout': 'Не удалось распознать адрес. Повторите.',
  'not-allowed': 'Нет доступа к микрофону. Разрешите его в настройках телефона.',
  'language-not-supported': 'Распознавание речи на этом языке не установлено на телефоне.',
  network: 'Для распознавания речи нужен интернет или офлайн-пакет языка.',
  'service-not-allowed': 'Служба распознавания речи недоступна на этом телефоне.',
  busy: 'Распознавание уже запущено.',
};

class SttService {
  private subs: { remove: () => void }[] = [];
  private active = false;

  get available(): boolean {
    if (!mod) return false;
    try {
      return mod.isRecognitionAvailable();
    } catch {
      return false;
    }
  }

  get listening() {
    return this.active;
  }

  async ensurePermission(): Promise<boolean> {
    if (!mod) return false;
    const res = await mod.requestPermissionsAsync();
    return res.granted;
  }

  async start(lang: Lang, handlers: SttHandlers, hints: string[] = []): Promise<void> {
    if (!mod) {
      handlers.onError('unavailable', 'Голосовой ввод недоступен в этой сборке. Используйте поле поиска или кнопки.');
      return;
    }
    if (!(await this.ensurePermission())) {
      handlers.onError('not-allowed', ERROR_TEXT['not-allowed']);
      return;
    }
    this.cleanup();
    let finished = false;
    this.subs.push(
      mod.addListener('result', (e) => {
        const alts = e.results.map((r) => r.transcript).filter(Boolean);
        if (!alts.length) return;
        if (e.isFinal) {
          finished = true;
          handlers.onFinal(alts[0], alts);
        } else handlers.onPartial?.(alts[0]);
      }),
      mod.addListener('error', (e) => {
        if (e.error === 'aborted') return;
        finished = true;
        handlers.onError(e.error, ERROR_TEXT[e.error] ?? 'Не удалось распознать речь. Повторите.');
      }),
      mod.addListener('end', () => {
        this.active = false;
        this.cleanup();
        if (!finished) handlers.onError('no-speech', ERROR_TEXT['no-speech']);
        handlers.onEnd?.();
      }),
    );
    this.active = true;
    mod.start({
      lang: sttLocale(lang),
      interimResults: true,
      maxAlternatives: 3,
      continuous: false,
      contextualStrings: hints.slice(0, 100),
      androidIntentOptions: { EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS: 1500 } as any,
    });
  }

  stop() {
    if (mod && this.active) mod.stop();
  }

  abort() {
    if (mod && this.active) mod.abort();
    this.active = false;
    this.cleanup();
  }

  private cleanup() {
    for (const s of this.subs) s.remove();
    this.subs = [];
  }
}

export const stt = new SttService();
