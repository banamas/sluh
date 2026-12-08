// Expo config plugin: system-supported ways to start SLUH without finding a small button.
//
// 1. Static app shortcuts (long-press the SLUH icon, or ask the launcher/TalkBack for "Ярлыки"):
//    "Куда идти?" -> sluh://listen, "Где я?" -> sluh://where, "Вызвать помощь" -> sluh://sos
//    (the SOS shortcut opens the protected SOS screen; it never sends an alert by itself).
// 2. Accessibility shortcut target (Android 11+, API 30): SLUH appears in
//    Settings -> Accessibility as a shortcut target, so the user can bind it to the accessibility
//    button or to "hold both volume keys". Implemented with an <activity-alias> that carries the
//    android.accessibilityshortcut.target meta-data (AccessibilityShortcutInfo). No Java code, no
//    special permissions; older Android versions simply ignore it.
//
// The power button cannot be intercepted by a normal app and this plugin does not try to.
const { AndroidConfig, withAndroidManifest, withDangerousMod, withStringsXml } = require('expo/config-plugins');
const fs = require('fs');
const path = require('path');

const STRINGS = {
  sluh_shortcut_listen_short: 'Куда идти?',
  sluh_shortcut_listen_long: 'SLUH: сказать, куда идти',
  sluh_shortcut_where_short: 'Где я?',
  sluh_shortcut_where_long: 'SLUH: где я нахожусь',
  sluh_shortcut_sos_short: 'Вызвать помощь',
  sluh_shortcut_sos_long: 'SLUH: экран SOS (удержание 3 секунды)',
  sluh_a11y_label: 'SLUH — голосовая навигация',
  sluh_a11y_summary: 'Открывает SLUH: скажите, куда вам нужно',
  sluh_a11y_description:
    'Назначьте SLUH на кнопку специальных возможностей или на одновременное удержание обеих клавиш громкости, чтобы открывать голосовую навигацию без поиска иконки.',
};

function shortcutsXml(pkg) {
  const item = (id, url, icon) => `  <shortcut
    android:shortcutId="${id}"
    android:enabled="true"
    android:icon="@mipmap/ic_launcher"
    android:shortcutShortLabel="@string/sluh_shortcut_${id}_short"
    android:shortcutLongLabel="@string/sluh_shortcut_${id}_long">
    <intent
      android:action="android.intent.action.VIEW"
      android:targetPackage="${pkg}"
      android:targetClass="${pkg}.MainActivity"
      android:data="${url}" />
  </shortcut>`;
  return `<?xml version="1.0" encoding="utf-8"?>
<shortcuts xmlns:android="http://schemas.android.com/apk/res/android">
${item('listen', 'sluh://listen')}
${item('where', 'sluh://where')}
${item('sos', 'sluh://sos')}
</shortcuts>
`;
}

const A11Y_XML = `<?xml version="1.0" encoding="utf-8"?>
<accessibility-shortcut-target xmlns:android="http://schemas.android.com/apk/res/android"
  android:description="@string/sluh_a11y_description"
  android:summary="@string/sluh_a11y_summary" />
`;

const withSluhLaunchers = (config) => {
  config = withStringsXml(config, (cfg) => {
    for (const [name, value] of Object.entries(STRINGS)) {
      cfg.modResults = AndroidConfig.Strings.setStringItem([{ $: { name, translatable: 'false' }, _: value }], cfg.modResults);
    }
    return cfg;
  });

  config = withDangerousMod(config, [
    'android',
    async (cfg) => {
      const pkg = cfg.android?.package;
      const xmlDir = path.join(cfg.modRequest.platformProjectRoot, 'app', 'src', 'main', 'res', 'xml');
      fs.mkdirSync(xmlDir, { recursive: true });
      fs.writeFileSync(path.join(xmlDir, 'sluh_shortcuts.xml'), shortcutsXml(pkg));
      fs.writeFileSync(path.join(xmlDir, 'sluh_accessibility_shortcut.xml'), A11Y_XML);
      return cfg;
    },
  ]);

  config = withAndroidManifest(config, (cfg) => {
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(cfg.modResults);
    const main = AndroidConfig.Manifest.getMainActivityOrThrow(cfg.modResults);
    main['meta-data'] = (main['meta-data'] ?? []).filter((m) => m.$['android:name'] !== 'android.app.shortcuts');
    main['meta-data'].push({ $: { 'android:name': 'android.app.shortcuts', 'android:resource': '@xml/sluh_shortcuts' } });

    app['activity-alias'] = (app['activity-alias'] ?? []).filter((a) => a.$['android:name'] !== '.SluhAccessibilityShortcut');
    app['activity-alias'].push({
      $: {
        'android:name': '.SluhAccessibilityShortcut',
        'android:targetActivity': '.MainActivity',
        'android:label': '@string/sluh_a11y_label',
        'android:exported': 'true',
      },
      // Settings -> Accessibility lists only activities that resolve ACTION_MAIN together with
      // Intent.CATEGORY_ACCESSIBILITY_SHORTCUT_TARGET. Without the category SLUH is never offered as a
      // shortcut target (found on an Android 14 emulator with the 0.2.0 APK).
      'intent-filter': [
        {
          action: [{ $: { 'android:name': 'android.intent.action.MAIN' } }],
          category: [{ $: { 'android:name': 'android.intent.category.ACCESSIBILITY_SHORTCUT_TARGET' } }],
        },
      ],
      'meta-data': [{ $: { 'android:name': 'android.accessibilityshortcut.target', 'android:resource': '@xml/sluh_accessibility_shortcut' } }],
    });
    return cfg;
  });
  return config;
};

module.exports = withSluhLaunchers;
