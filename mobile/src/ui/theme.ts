// Accessibility-first theme. All text/background pairs meet WCAG AA (most AAA); verified by
// __tests__/a11y.test.tsx. Colour is never the only carrier of meaning: icons + words everywhere.
import { useSettings } from '../state/settings';

export interface Palette {
  bg: string;
  surface: string;
  surfaceAlt: string;
  border: string;
  text: string;
  textMuted: string;
  accent: string;
  onAccent: string;
  safe: string;
  danger: string;
  warning: string;
  info: string;
  sos: string;
  onSos: string;
  demo: string;
  onDemo: string;
  focus: string;
}

export const STANDARD: Palette = {
  bg: '#0B0F14',
  surface: '#151B23',
  surfaceAlt: '#1E2630',
  border: '#2E3A49',
  text: '#F4F6F8',
  textMuted: '#AEB9C6',
  accent: '#FFC93C',
  onAccent: '#0B0F14',
  safe: '#3DDC97',
  danger: '#FF7A7A',
  warning: '#FFB547',
  info: '#7CC2FF',
  sos: '#C81E1E',
  onSos: '#FFFFFF',
  demo: '#FFC93C',
  onDemo: '#0B0F14',
  focus: '#FFFFFF',
};

export const HIGH_CONTRAST: Palette = {
  bg: '#000000',
  surface: '#000000',
  surfaceAlt: '#111111',
  border: '#FFFFFF',
  text: '#FFFFFF',
  textMuted: '#FFFFFF',
  accent: '#FFE600',
  onAccent: '#000000',
  safe: '#00FF85',
  danger: '#FF5C5C',
  warning: '#FFE600',
  info: '#66CCFF',
  sos: '#E00000',
  onSos: '#FFFFFF',
  demo: '#FFE600',
  onDemo: '#000000',
  focus: '#FFE600',
};

export const TYPE = { display: 34, title: 27, heading: 22, body: 19, small: 16 } as const;
export type TypeVariant = keyof typeof TYPE;

export interface Theme {
  c: Palette;
  hc: boolean;
  scale: number;
  size: (v: TypeVariant) => number;
  borderWidth: number;
  radius: number;
  gap: number;
}

export function makeTheme(highContrast: boolean, textScale: number): Theme {
  return {
    c: highContrast ? HIGH_CONTRAST : STANDARD,
    hc: highContrast,
    scale: textScale,
    size: (v) => Math.round(TYPE[v] * textScale),
    borderWidth: highContrast ? 3 : 1,
    radius: 18,
    gap: 14,
  };
}

export function useTheme(): Theme {
  const hc = useSettings((s) => s.highContrast);
  const scale = useSettings((s) => s.textScale);
  return makeTheme(hc, scale);
}

/** WCAG relative-luminance contrast ratio. */
export function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const n = parseInt(hex.slice(1), 16);
    const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  };
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}
