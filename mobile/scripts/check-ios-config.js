#!/usr/bin/env node
// Checks the iOS configuration that `expo prebuild` / EAS Build will produce, without a Mac:
//   npm run check:ios
// Reads `expo config --type introspect` (Info.plist and entitlements after all config plugins) and fails
// when something an iPhone build needs is missing or when a permission string is a placeholder.
// It does NOT compile the app: only Xcode (Mac or EAS Build) can do that.
const { execFileSync } = require('child_process');
const path = require('path');

const root = path.join(__dirname, '..');
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const out = execFileSync(npx, ['expo', 'config', '--type', 'introspect', '--json'], {
  cwd: root,
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
  shell: process.platform === 'win32',
});
const cfg = JSON.parse(out.slice(out.indexOf('{')));
const ios = cfg.ios ?? {};
const plist = ios.infoPlist ?? {};
const ent = ios.entitlements ?? {};
const errors = [];
const ok = [];
const check = (cond, good, bad) => (cond ? ok.push(good) : errors.push(bad));

check(ios.bundleIdentifier === 'kz.sluh.app', `bundle id ${ios.bundleIdentifier}`, 'ios.bundleIdentifier must be kz.sluh.app');
check(/^\d+$/.test(String(ios.buildNumber ?? '')), `buildNumber ${ios.buildNumber}`, 'ios.buildNumber must be an integer string');
check(plist.CFBundleShortVersionString === cfg.version, `version ${cfg.version}`, 'CFBundleShortVersionString differs from expo.version');

// Permissions SLUH asks for on iOS: each needs a real Russian purpose string (App Review reads them).
const needed = {
  NSLocationWhenInUseUsageDescription: 'геолокация при использовании',
  NSLocationAlwaysAndWhenInUseUsageDescription: 'геолокация «Всегда» (навигация при выключенном экране)',
  NSMicrophoneUsageDescription: 'микрофон (голосовой ввод)',
  NSSpeechRecognitionUsageDescription: 'распознавание речи',
  NSCameraUsageDescription: 'камера («Что передо мной?»)',
  // react-native-ble-plx is linked, so the binary references CoreBluetooth and App Store Connect requires
  // the string. SLUH never asks for Bluetooth on iOS (iBeacon is not visible to CoreBluetooth).
  NSBluetoothAlwaysUsageDescription: 'Bluetooth (строка нужна для библиотеки BLE, запрос на iOS не показывается)',
  NSLocalNetworkUsageDescription: 'локальная сеть (сервер на демонстрации)',
};
for (const [key, what] of Object.entries(needed)) {
  const v = plist[key];
  check(typeof v === 'string' && /[а-яё]/i.test(v) && !/\$\(PRODUCT_NAME\)/.test(v), `${key}: ${what}`, `${key} missing or not a real purpose string (${what})`);
}
// Placeholders from library plugins for features SLUH does not use must not ship.
for (const key of ['NSFaceIDUsageDescription', 'NSMotionUsageDescription', 'NSContactsUsageDescription', 'NSPhotoLibraryUsageDescription']) {
  check(!(key in plist), `no ${key}`, `${key} is present but SLUH does not use it`);
}
const modes = plist.UIBackgroundModes ?? [];
check(modes.includes('location'), 'background mode: location', 'UIBackgroundModes must include location');
check(modes.includes('audio'), 'background mode: audio (speech with the screen locked)', 'UIBackgroundModes must include audio');
const schemes = (plist.CFBundleURLTypes ?? []).flatMap((t) => t.CFBundleURLSchemes ?? []);
check(schemes.includes('sluh'), 'URL scheme sluh:// (Siri, Shortcuts, Back Tap, Action Button)', 'CFBundleURLTypes must contain sluh');
check(plist.ITSAppUsesNonExemptEncryption === false, 'export compliance: no non-exempt encryption', 'ITSAppUsesNonExemptEncryption must be false');
const ats = plist.NSAppTransportSecurity ?? {};
check(!ats.NSAllowsArbitraryLoads, 'ATS: HTTPS required on the internet (local network allowed)', 'NSAllowsArbitraryLoads must not be set');
check('aps-environment' in ent, `push entitlement aps-environment (${ent['aps-environment']})`, 'aps-environment entitlement missing (expo-notifications)');
check(!cfg.ios?.supportsTablet, 'iPhone only', 'supportsTablet should stay false (UI is tuned for phones)');

for (const line of ok) console.log(`  ok  ${line}`);
for (const line of errors) console.log(`  FAIL ${line}`);
console.log(errors.length ? `\niOS config: ${errors.length} problem(s)` : `\niOS config: all ${ok.length} checks passed`);
process.exit(errors.length ? 1 : 0);
