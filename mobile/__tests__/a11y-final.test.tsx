// Final accessibility pass: spoken street names, speech through the screen reader (no double voice),
// the SOS screen (opening it never sends; the SLUH alert and the phone call kept apart), web API address.
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));

import { fireEvent, render, screen } from '@testing-library/react-native';
import * as Speech from 'expo-speech';
import { AccessibilityInfo } from 'react-native';
import { resolveApiUrl } from '../src/config';
import { S, streetLocation } from '../src/i18n';
import { tts } from '../src/services/tts';
import { app } from '../src/state/app';
import { settings } from '../src/state/settings';

jest.mock('@react-navigation/native', () => ({
  ...jest.requireActual('@react-navigation/native'),
  useNavigation: () => ({ canGoBack: () => true, goBack: jest.fn(), navigate: jest.fn() }),
  useFocusEffect: () => undefined,
}));
jest.mock('react-native-webview', () => {
  const { View } = require('react-native');
  return { WebView: View };
});
jest.mock('react-native-safe-area-context', () => {
  const { View } = require('react-native');
  return { SafeAreaView: View, SafeAreaProvider: View, useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) };
});

// Host elements that react to touch (what Pressable renders) must carry a role and a label.
function touchables(root: any): any[] {
  return root.queryAll((n: any) => typeof n.props?.onResponderRelease === 'function' || typeof n.props?.onClick === 'function');
}

function unlabelled(nodes: any[]): string[] {
  return nodes
    .filter((n) => !(n.props.accessibilityLabel ?? n.props['aria-label']) || !(n.props.accessibilityRole ?? n.props.role))
    .map((n) => `${n.type}(${n.props.testID ?? n.props.accessibilityLabel ?? '?'})`);
}

describe('where am I: street names are not doubled', () => {
  it.each([
    ['улица Алихана Бокейхана', false, 'на улице Алихана Бокейхана'],
    ['улица Алихана Бокейхана', true, 'недалеко от улицы Алихана Бокейхана'],
    ['проспект Назарбаева', true, 'недалеко от проспекта Назарбаева'],
    ['Береговая улица', false, 'у объекта «Береговая улица»'],
    ['Абая', false, 'на улице Абая'],
  ])('ru: %s (near=%s)', (name, near, expected) => {
    expect(streetLocation(name, near, 'ru')).toBe(expected);
  });

  it('kk: the type word is not repeated', () => {
    expect(streetLocation('Абай көшесі', false, 'kk')).toBe('Абай көшесіндесіз');
    expect(streetLocation('улица Абая', true, 'kk')).toBe('Абая көшесінің жанындасыз');
  });
});

describe('speech output with TalkBack / VoiceOver', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    tts.stop();
  });
  afterEach(() => {
    tts.stop();
    settings().set({ speechOutput: 'app' });
    app().set({ screenReader: false });
    jest.useRealTimers();
  });

  it('own voice by default, even with a screen reader on', () => {
    const speak = jest.spyOn(Speech, 'speak').mockImplementation(() => undefined);
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions').mockImplementation(() => undefined);
    app().set({ screenReader: true });
    void tts.speak('Через 20 метров поверните направо');
    expect(speak).toHaveBeenCalledTimes(1);
    expect(announce).not.toHaveBeenCalled();
    speak.mockRestore();
    announce.mockRestore();
  });

  it('"Экранный диктор": the text goes to TalkBack/VoiceOver and SLUH does not speak it too', async () => {
    const speak = jest.spyOn(Speech, 'speak').mockImplementation(() => undefined);
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions').mockImplementation(() => undefined);
    settings().set({ speechOutput: 'screenReader' });
    app().set({ screenReader: true });
    const done = tts.speak('Внимание. Через 15 метров ограждение', 'high');
    expect(announce).toHaveBeenCalledWith('Внимание. Через 15 метров ограждение', { queue: true });
    expect(speak).not.toHaveBeenCalled();
    expect(tts.isSpeaking).toBe(true);
    jest.advanceTimersByTime(5000);
    await done;
    expect(tts.isSpeaking).toBe(false);
    speak.mockRestore();
    announce.mockRestore();
  });

  it('a critical warning interrupts the screen reader queue', () => {
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions').mockImplementation(() => undefined);
    settings().set({ speechOutput: 'screenReader' });
    app().set({ screenReader: true });
    void tts.speak('Длинное описание окружения', 'normal');
    void tts.speak('Стоп. Опасность впереди', 'critical');
    expect(announce).toHaveBeenLastCalledWith('Стоп. Опасность впереди', { queue: false });
    announce.mockRestore();
  });

  it('with the screen reader switched off the setting falls back to the own voice', () => {
    const speak = jest.spyOn(Speech, 'speak').mockImplementation(() => undefined);
    settings().set({ speechOutput: 'screenReader' });
    app().set({ screenReader: false });
    void tts.speak('Вы прибыли');
    expect(speak).toHaveBeenCalledTimes(1);
    speak.mockRestore();
  });
});

describe('SOS screen', () => {
  const route = { key: 'Sos', name: 'Sos', params: { auto: false } } as any;

  it('opening it sends nothing and keeps the SLUH alert apart from the phone call', async () => {
    const controller = require('../src/session/controller');
    const trigger = jest.spyOn(controller, 'triggerSos');
    const { SosScreen } = require('../src/screens/SosScreen');
    const s = S('ru');
    app().set({ user: null, sosContacts: null });
    await render(<SosScreen navigation={{} as any} route={route} />);
    expect(trigger).not.toHaveBeenCalled();
    expect(screen.queryByText(s.sosActivated)).toBeNull();
    expect(screen.getByText(s.ui.sosSignalTitle)).toBeTruthy();
    expect(screen.getByText(s.ui.sosCallTitle)).toBeTruthy();
    expect(screen.getByText(s.ui.sosSignedOut)).toBeTruthy();
    const send = screen.getByTestId('sos-send');
    expect(send.props.accessibilityLabel).toBe(s.ui.sosButtonTitle); // not "Отправить SOS. SOS"
    // A short press without a screen reader sends nothing: the 3-second hold is required.
    await fireEvent(send, 'pressIn');
    await fireEvent(send, 'pressOut');
    expect(trigger).not.toHaveBeenCalled();
    expect(screen.getByLabelText(s.ui.call112)).toBeTruthy();
    expect(unlabelled(touchables(screen.root))).toEqual([]);
    await screen.unmount();
    trigger.mockRestore();
  });

  it('lists who receives the alert, or says that nobody does', async () => {
    const { SosScreen } = require('../src/screens/SosScreen');
    const s = S('ru');
    app().set({ user: { id: 1, email: 'u@x', full_name: 'U', role: 'USER' }, sosContacts: [{ name: 'Айгерим', phone: '+77001234567' }] });
    await render(<SosScreen navigation={{} as any} route={route} />);
    expect(screen.getByText('Сигнал получит: Айгерим.')).toBeTruthy();
    expect(screen.getByLabelText(`${s.ui.call}: Айгерим`)).toBeTruthy(); // the helper's account phone
    await screen.unmount();
    app().set({ sosContacts: [] });
    await render(<SosScreen navigation={{} as any} route={route} />);
    expect(screen.getByText(s.ui.sosNoRecipients)).toBeTruthy();
    await screen.unmount();
    app().set({ user: null, sosContacts: null });
  });
});

// Every screen a blind user can reach: each pressable has a role and a spoken name.
describe.each([
  ['Settings', 'SettingsScreen'],
  ['Trusted', 'TrustedScreen'],
  ['Destination', 'DestinationScreen'],
  ['Nearby', 'NearbyScreen'],
  ['Report', 'ReportScreen'],
  ['History', 'HistoryScreen'],
  ['About', 'AboutScreen'],
  ['Login', 'LoginScreen'],
  ['Register', 'RegisterScreen'],
  ['Onboarding', 'OnboardingScreen'],
  ['Demo', 'DemoScreen'],
  ['Navigation', 'NavigationScreen'],
])('%s screen', (name, file) => {
  it('every pressable has a role and a label', async () => {
    const mod = require(`../src/screens/${file}`);
    const Comp = mod[file];
    const nav = { navigate: jest.fn(), goBack: jest.fn(), canGoBack: () => true, replace: jest.fn(), setOptions: jest.fn(), addListener: () => () => undefined } as any;
    await render(<Comp navigation={nav} route={{ key: name, name } as any} />);
    const nodes = touchables(screen.root);
    expect(nodes.length).toBeGreaterThan(0);
    expect(unlabelled(nodes)).toEqual([]);
    await screen.unmount();
  });
});

describe('server address', () => {
  it('native builds keep the full URL; only a web build resolves /api against its origin', () => {
    expect(resolveApiUrl('http://192.168.1.10:8000/')).toBe('http://192.168.1.10:8000');
    expect(resolveApiUrl('/api')).toBe('/api'); // jest runs as a native platform: nothing to resolve
  });
});
