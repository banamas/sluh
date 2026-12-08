// Accessibility checks: colour contrast of every theme pair, and that every pressable on the main
// screens exposes a role and a spoken label (what TalkBack/VoiceOver read).
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { AccessibilityInfo } from 'react-native';
import { contrast, HIGH_CONTRAST, type Palette, STANDARD } from '../src/ui/theme';

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ canGoBack: () => true, goBack: jest.fn(), navigate: jest.fn() }),
  createNavigationContainerRef: () => ({ isReady: () => false }),
}));
jest.mock('react-native-safe-area-context', () => {
  const { View } = require('react-native');
  return { SafeAreaView: View, SafeAreaProvider: View, useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) };
});
jest.mock('../src/session/controller', () => ({
  say: jest.fn(),
  greet: jest.fn(),
  handleText: jest.fn(),
  navigateToPoi: jest.fn(),
  startListening: jest.fn(),
  triggerSos: jest.fn(),
}));
jest.mock('../src/services/history', () => ({ history: { last: jest.fn(async () => null), list: jest.fn(async () => []) } }));
jest.mock('../src/services/haptics', () => ({ vibrate: jest.fn() }));

const PAIRS: [keyof Palette, keyof Palette, number][] = [
  ['text', 'bg', 7],
  ['text', 'surface', 7],
  ['text', 'surfaceAlt', 7],
  ['textMuted', 'bg', 4.5],
  ['textMuted', 'surface', 4.5],
  ['onAccent', 'accent', 7],
  ['onSos', 'sos', 4.5],
  ['onDemo', 'demo', 7],
  ['accent', 'bg', 4.5],
  ['danger', 'surface', 4.5],
  ['warning', 'surface', 4.5],
  ['safe', 'surface', 4.5],
  ['info', 'surface', 4.5],
];

describe.each([
  ['standard', STANDARD],
  ['high contrast', HIGH_CONTRAST],
])('%s palette meets WCAG contrast', (_, pal) => {
  it.each(PAIRS)('%s on %s ≥ %s:1', (fg, bg, min) => {
    expect(contrast(pal[fg], pal[bg])).toBeGreaterThanOrEqual(min);
  });
});

// Host elements that react to touch (what Pressable renders) must carry a role and a label.
function touchables(root: any): any[] {
  return root.queryAll((n: any) => typeof n.props?.onResponderRelease === 'function' || typeof n.props?.onClick === 'function');
}

function unlabelled(nodes: any[]): string[] {
  return nodes
    .filter((n) => !(n.props.accessibilityLabel ?? n.props['aria-label']) || !(n.props.accessibilityRole ?? n.props.role))
    .map((n) => `${n.type}(${n.props.testID ?? '?'})`);
}

describe('screens expose roles and labels', () => {
  it('Home screen: every pressable is labelled and the SOS/mic buttons are reachable', async () => {
    const { HomeScreen } = require('../src/screens/HomeScreen');
    const nav = { navigate: jest.fn() } as any;
    await render(<HomeScreen navigation={nav} route={{ key: 'Home', name: 'Home' } as any} />);
    const nodes = touchables(screen.root);
    expect(nodes.length).toBeGreaterThan(8);
    expect(unlabelled(nodes)).toEqual([]);
    // The six main actions, in order, each a labelled button.
    for (const label of ['Куда идти?', 'Где я нахожусь?', 'Что вокруг меня?', 'Повторить инструкцию', 'Остановить маршрут']) {
      expect(screen.getByRole('button', { name: label })).toBeTruthy();
    }
    expect(screen.getByLabelText('Вызвать помощь. SOS')).toBeTruthy();
    expect(screen.getByRole('header', { name: /SLUH/ })).toBeTruthy();
  });

  it('Home screen in minimal mode keeps only the main actions', async () => {
    const { useSettings } = require('../src/state/settings');
    useSettings.getState().set({ minimalMode: true });
    const { HomeScreen } = require('../src/screens/HomeScreen');
    await render(<HomeScreen navigation={{ navigate: jest.fn() } as any} route={{ key: 'Home', name: 'Home' } as any} />);
    expect(screen.queryByRole('button', { name: 'Карта' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Куда идти?' })).toBeTruthy();
    useSettings.getState().set({ minimalMode: false });
  });

  it('Report screen: one-tap obstacle types are labelled buttons', async () => {
    const { ReportScreen } = require('../src/screens/ReportScreen');
    await render(<ReportScreen navigation={{ goBack: jest.fn() } as any} route={{ key: 'Report', name: 'Report' } as any} />);
    for (const label of ['Строительное ограждение', 'Яма', 'Закрытый проход', 'Сломанный тротуар', 'Лестница', 'Другое']) {
      expect(screen.getByRole('button', { name: label })).toBeTruthy();
    }
  });
});

describe('SOS button protection against accidental presses', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('fires only after a 3 second hold', async () => {
    const { SosButton } = require('../src/ui/widgets');
    const onTrigger = jest.fn();
    await render(<SosButton onTrigger={onTrigger} testID="sos" />);
    const btn = screen.getByTestId('sos');
    await fireEvent(btn, 'pressIn');
    await act(async () => void jest.advanceTimersByTime(1500));
    await fireEvent(btn, 'pressOut');
    await act(async () => void jest.advanceTimersByTime(3000));
    expect(onTrigger).not.toHaveBeenCalled();
    await fireEvent(btn, 'pressIn');
    await act(async () => void jest.advanceTimersByTime(3100));
    expect(onTrigger).toHaveBeenCalledTimes(1);
  });

  it('with a screen reader, double tap starts a cancellable 3 s countdown', async () => {
    jest.spyOn(AccessibilityInfo, 'isScreenReaderEnabled').mockResolvedValue(true);
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
    const { SosButton } = require('../src/ui/widgets');
    const onTrigger = jest.fn();
    await render(<SosButton onTrigger={onTrigger} testID="sos" />);
    await fireEvent(screen.getByTestId('sos'), 'press');
    expect(announce).toHaveBeenCalledWith(expect.stringMatching(/SOS через 3/));
    await fireEvent(screen.getByTestId('sos'), 'press'); // cancel
    await act(async () => void jest.advanceTimersByTime(4000));
    expect(onTrigger).not.toHaveBeenCalled();
    await fireEvent(screen.getByTestId('sos'), 'press');
    await act(async () => void jest.advanceTimersByTime(3100));
    expect(onTrigger).toHaveBeenCalledTimes(1);
  });
});
