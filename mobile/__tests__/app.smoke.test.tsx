// Integration smoke test: the whole app (navigation, controller, services, region data) boots
// with mocked native modules, shows the first screen, and the voice dialogue plans a route.
import { render, screen, waitFor } from '@testing-library/react-native';

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('@react-native-community/netinfo', () => require('@react-native-community/netinfo/jest/netinfo-mock.js'));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('react-native-webview', () => {
  const { View } = require('react-native');
  return { WebView: View };
});
jest.mock('expo-file-system', () => ({ File: class { exists = false; text = async () => ''; write() {} }, Paths: { document: '/doc' } }));
jest.mock('expo-speech', () => ({ speak: jest.fn((_t: string, o: any) => o?.onDone?.()), stop: jest.fn(async () => undefined), getAvailableVoicesAsync: jest.fn(async () => []) }));
jest.mock('expo-location', () => ({
  requestForegroundPermissionsAsync: jest.fn(async () => ({ granted: true })),
  hasServicesEnabledAsync: jest.fn(async () => true),
  watchPositionAsync: jest.fn(async (_o: any, cb: any) => {
    cb({ coords: { longitude: 69.3769255, latitude: 53.2825673, accuracy: 5, heading: -1, speed: 0 }, timestamp: Date.now() });
    return { remove: jest.fn() };
  }),
  watchHeadingAsync: jest.fn(async () => ({ remove: jest.fn() })),
  Accuracy: { BestForNavigation: 6 },
  ActivityType: { OtherNavigation: 4 },
}));
jest.mock('expo-task-manager', () => ({ defineTask: jest.fn() }));
jest.mock('expo-secure-store', () => ({ getItemAsync: jest.fn(async () => null), setItemAsync: jest.fn(), deleteItemAsync: jest.fn() }));
jest.mock('../src/services/api', () => {
  const actual = jest.requireActual('../src/services/api');
  const fail = async () => {
    throw new actual.ApiError('Не удалось связаться с сервером. Проверьте подключение к интернету.', 0, 'network');
  };
  return { ...actual, api: new Proxy({}, { get: () => fail }) };
});

afterAll(async () => {
  await require('../src/session/controller').shutdown();
});

describe('app boot', () => {
  it('starts offline, shows onboarding, and the voice dialogue plans a route on the device', async () => {
    const App = require('../App').default;
    await render(<App />);
    await waitFor(() => expect(screen.getByText('SLUH')).toBeTruthy(), { timeout: 10000 });
    const { app } = require('../src/state/app');
    await waitFor(() => expect(app().fix).not.toBeNull());
    const { handleText } = require('../src/session/controller');
    await handleText('Отведи меня в университет');
    expect(app().dialog).toBe('confirm_route');
    const route = app().pendingRoute;
    expect(route.computed_offline).toBe(true); // server unreachable -> on-device planner
    expect(route.destination.entrance.entrance_type).toBe('main');
    expect(app().message).toMatch(/^Нашёл: .* Начать навигацию\?$/);
  }, 30000);
});
