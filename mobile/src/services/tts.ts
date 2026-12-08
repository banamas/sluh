// Speech output with priorities: critical interrupts everything, high jumps the queue,
// low is dropped if something else is being said. Voice settings come from Settings.
// With TalkBack/VoiceOver on, the user chooses who speaks: SLUH's own voice (default) or the screen
// reader (the text is handed over with announceForAccessibility). Never both, so nothing is read twice.
import * as Speech from 'expo-speech';
import { AccessibilityInfo } from 'react-native';
import { sttLocale } from '../i18n';
import { app } from '../state/app';
import { settings } from '../state/settings';
import type { Lang, SpeechPriority } from '../types';

interface Item {
  text: string;
  priority: SpeechPriority;
  resolve: () => void;
}

const RANK: Record<SpeechPriority, number> = { critical: 3, high: 2, normal: 1, low: 0 };

class TtsService {
  private queue: Item[] = [];
  private speaking: Item | null = null;
  private kazakhVoice: boolean | null = null;
  private listeners = new Set<(speaking: boolean) => void>();
  private srTimer: ReturnType<typeof setTimeout> | null = null;
  lastText = '';

  async init() {
    try {
      const voices = await Speech.getAvailableVoicesAsync();
      this.kazakhVoice = voices.some((v) => v.language?.toLowerCase().startsWith('kk'));
    } catch {
      this.kazakhVoice = false;
    }
  }

  /** Kazakh TTS voices are not installed on many Android phones; we then fall back to Russian. */
  get hasKazakhVoice(): boolean | null {
    return this.kazakhVoice;
  }

  onSpeaking(cb: (speaking: boolean) => void) {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  get isSpeaking() {
    return this.speaking != null;
  }

  speak(text: string, priority: SpeechPriority = 'normal'): Promise<void> {
    if (!text) return Promise.resolve();
    return new Promise((resolve) => {
      const item: Item = { text, priority, resolve };
      if (priority === 'critical') {
        for (const q of this.queue) q.resolve();
        this.queue = [item];
        if (this.srTimer) clearTimeout(this.srTimer);
        this.srTimer = null;
        if (this.speaking) {
          const s = this.speaking;
          this.speaking = null;
          void Speech.stop();
          s.resolve();
        }
      } else if (priority === 'low' && (this.speaking || this.queue.length)) {
        resolve();
        return;
      } else {
        const idx = this.queue.findIndex((q) => RANK[q.priority] < RANK[priority]);
        if (idx === -1) this.queue.push(item);
        else this.queue.splice(idx, 0, item);
        if (priority === 'high') this.queue = this.queue.filter((q) => q.priority !== 'low' || q === item);
      }
      this.pump();
    });
  }

  /** TalkBack/VoiceOver is running and the user asked SLUH to speak through it. */
  get viaScreenReader(): boolean {
    return settings().speechOutput === 'screenReader' && app().screenReader;
  }

  stop() {
    if (this.srTimer) clearTimeout(this.srTimer);
    this.srTimer = null;
    for (const q of this.queue) q.resolve();
    this.queue = [];
    if (this.speaking) this.speaking.resolve();
    this.speaking = null;
    void Speech.stop();
    this.notify();
  }

  private pump() {
    if (this.speaking || !this.queue.length) return;
    const item = this.queue.shift()!;
    this.speaking = item;
    this.lastText = item.text;
    this.notify();
    const s = settings();
    const lang: Lang = s.lang === 'kk' && this.kazakhVoice === false ? 'ru' : s.lang;
    const done = () => {
      if (this.speaking === item) this.speaking = null;
      item.resolve();
      this.notify();
      this.pump();
    };
    if (this.viaScreenReader) {
      // The screen reader talks with its own voice and rate. We wait about as long as it speaks so that
      // the next phrase or the microphone does not cut it off (no completion event exists for this).
      try {
        AccessibilityInfo.announceForAccessibilityWithOptions(item.text, { queue: item.priority !== 'critical' });
      } catch {
        AccessibilityInfo.announceForAccessibility(item.text);
      }
      this.srTimer = setTimeout(() => {
        this.srTimer = null;
        done();
      }, Math.max(900, item.text.length * 70));
      return;
    }
    Speech.speak(item.text, {
      language: sttLocale(lang),
      rate: s.speechRate,
      volume: s.volume,
      onDone: done,
      onStopped: done,
      onError: done,
    });
  }

  private notify() {
    for (const l of this.listeners) l(this.speaking != null);
  }
}

export const tts = new TtsService();
