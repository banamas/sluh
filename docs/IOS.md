# SLUH на iPhone

Документ отвечает на вопрос «как поставить SLUH на iPhone» и фиксирует, что в проекте проверено,
что исправлено и что нельзя проверить без Mac и Apple Developer Program.

> Android-APK на iPhone установить нельзя — это разные платформы. Для iPhone нужна отдельная
> iOS-сборка (TestFlight / Xcode) или веб-версия (PWA).

## 1. Стек (определён по файлам проекта)

| Часть | Технология | Где видно |
|---|---|---|
| Мобильное приложение | **React Native 0.86 + Expo SDK 57** (managed workflow, нативные папки генерируются `expo prebuild`), TypeScript, React Navigation | `mobile/package.json`, `mobile/app.json`, `mobile/AGENTS.md` |
| Карта в приложении | MapLibre GL JS внутри `react-native-webview` (iOS: WKWebView); в веб-версии — MapLibre прямо в странице | `src/map/MapView.tsx`, `src/map/MapView.web.tsx` |
| Backend | FastAPI + PostgreSQL/PostGIS, REST + WebSocket | `backend/` |
| Кабинет помощника / админка | React + Vite (веб), устанавливается на экран «Домой» как PWA | `admin/` |

Expo — кроссплатформенный стек: iOS поддерживается архитектурно, отдельного Swift-кода в проекте нет.

## 2. Проверка совместимости с iOS

| Функция | Модуль | iOS | Что сделано / ограничения |
|---|---|---|---|
| Геолокация (передний план) | expo-location | ✅ | `NSLocationWhenInUseUsageDescription` задан |
| Навигация с выключенным экраном | expo-location + TaskManager | ✅ при разрешении «Всегда» | `UIBackgroundModes: location`, `isIosBackgroundLocationEnabled: true`, `NSLocationAlways…` |
| Голосовой ввод | expo-speech-recognition (SFSpeechRecognizer) | ✅ | **Исправлено:** плагин `expo-camera` с `microphonePermission: false` удалял `NSMicrophoneUsageDescription` из Info.plist — на iPhone приложение упало бы при первом нажатии «Куда идти?». Теперь ключ на месте (проверено `npx expo config --type introspect`). Казахское распознавание зависит от языков iOS. |
| Озвучивание | expo-speech (AVSpeechSynthesizer) | ✅ | **Исправлено:** по умолчанию iOS глушит речь приложения переключателем «Бесшумно». Добавлен `expo-audio` и аудиосессия `playback` (`playsInSilentMode`, `duckOthers`), речь слышна в беззвучном режиме и при заблокированном экране (`UIBackgroundModes: audio`). Файл `src/services/audio.ts`. |
| Вибрация | expo-haptics | ✅ (Taptic) | на iOS — последовательности Taptic вместо длительных паттернов Android |
| Карта | react-native-webview + MapLibre | ✅ | тайлы OSM по HTTPS |
| Связь с backend | fetch | ✅ при HTTPS | iOS ATS блокирует `http://` в интернете. Для демонстрации в одной Wi-Fi сети добавлены `NSAllowsLocalNetworking` и `NSLocalNetworkUsageDescription`; для реального использования нужен сервер с HTTPS. |
| BLE-маячки | react-native-ble-plx | ⚠️ не используются | iOS не отдаёт iBeacon-пакеты через CoreBluetooth (только через CoreLocation ranging — нужен отдельный нативный модуль). На iOS сканер честно возвращает «недоступно» и **не запрашивает Bluetooth**; навигация идёт по GPS. |
| Push-уведомления | expo-notifications → Expo Push → APNs | ✅ после настройки | нужны Apple Developer Program и APNs-ключ (создаётся `eas credentials`/EAS Build), `extra.eas.projectId`. Без них приложение показывает «push не настроен», а события всё равно сохраняются в кабинете. |
| Ярлыки запуска | Siri / Команды / «Коснуться задней панели» / кнопка «Действие» → `sluh://listen`, `sluh://where`, `sluh://route?to=…`, `sluh://repeat`, `sluh://sos` | ✅ | схема `sluh://` зарегистрирована (`CFBundleURLTypes`). См. SLUH_ACCESSIBILITY_GUIDE_RU.md |
| SMS для SOS | expo-sms | ✅ | открывается окно сообщения, пользователь подтверждает отправку |
| Хранение токена | expo-secure-store (Keychain) | ✅ | |
| Экспортное соответствие | — | ✅ | `ITSAppUsesNonExemptEncryption: false` (только стандартный HTTPS) |
| Bundle ID / версия | — | ✅ | `kz.sluh.app`, version `0.2.0`, buildNumber `1` |

Проверено на этой машине (Windows): `npm run check:ios` (21 проверка итогового Info.plist и
entitlements — все проходят; убраны заглушки Face ID и «Движение», которые добавляли библиотеки),
`npx tsc`, 140 тестов jest. **iOS-проект на Windows сгенерировать и собрать нельзя** (`expo prebuild -p ios`
пропускается на Windows) — сборка iOS **не выполнялась**. Для проверки компиляции без Mac подготовлен
`.github/workflows/ios-build.yml` (Mac GitHub Actions, без подписи). Минимальная iOS для нативной
сборки — 16.4 (требование `expo-modules-core` SDK 57).

> Пошаговые инструкции для пользователя: [IOS_INSTALLATION_RU.md](../IOS_INSTALLATION_RU.md) (веб-версия,
> выбранный вариант сейчас) и [IOS_TESTFLIGHT_RU.md](../IOS_TESTFLIGHT_RU.md) (нативное приложение).

## 3. Варианты установки на iPhone

### Вариант 1 — TestFlight через EAS Build (Mac не нужен) — рекомендуемый для конкурса

Нужно: **Apple Developer Program** (99 USD/год, оформление и проверка аккаунта занимают от одного дня),
аккаунт Expo (бесплатный), доступ в интернет. Mac не требуется — сборка идёт в облаке Expo.

```bash
cd mobile
npm install -g eas-cli          # или используйте npx eas-cli@latest
eas login                       # аккаунт Expo
eas init                        # создаст проект и пропишет extra.eas.projectId в app.json (нужно и для push)
```

1. Поднимите backend с HTTPS (см. раздел 5) и укажите адрес сервера для сборки:
   `eas env:create --name EXPO_PUBLIC_API_URL --value https://<ваш-домен> --environment production`
   (или добавьте `"env": {"EXPO_PUBLIC_API_URL": "https://…"}` в профиль `testflight` в `eas.json`).
2. Сборка:
   ```bash
   eas build -p ios --profile testflight
   ```
   EAS предложит войти в Apple ID, сам создаст Distribution Certificate, Provisioning Profile и
   APNs-ключ (ответьте «да» на вопрос про push-уведомления).
3. Загрузка в App Store Connect:
   ```bash
   eas submit -p ios --profile testflight --latest
   ```
   При первом запуске EAS создаст запись приложения в App Store Connect (или укажите `ascAppId`).
4. В App Store Connect → TestFlight: дождитесь обработки сборки (обычно 10–30 минут), заполните
   «Test Information», добавьте внутренних тестировщиков (до 100 человек из команды — без проверки
   Apple) или внешних (нужна проверка Beta App Review, обычно до 1–2 суток).
5. На iPhone: установить приложение **TestFlight** из App Store → открыть приглашение → «Установить».

Для каждой новой сборки увеличивайте `ios.buildNumber` в `mobile/app.json`.

**Статус:** проект подготовлен (bundle ID, разрешения, иконка, версия, `eas.json` с профилем
`testflight`), но **в App Store Connect ничего не загружалось** — это требует вашего Apple Developer
аккаунта.

### Вариант 2 — PWA через Safari (сегодня, без Apple Developer)

Веб-версия — это то же приложение, собранное для браузера (`npx expo export -p web`). Проверено в
браузере: онбординг, главный экран, регистрация, подключение помощника, голосовой диалог
«Отведи меня в университет» → «Нашёл… Начать навигацию?» → навигация (демо-режим), SOS с
подтверждением помощником, кабинет помощника видит маршрут и позицию.

Сборка и публикация:

```bash
cd mobile
EXPO_PUBLIC_API_URL=https://<ваш-api> npx expo export -p web --output-dir dist-web --clear
# опубликуйте папку dist-web на любом HTTPS-хостинге статики (Netlify, Vercel, GitHub Pages, nginx)
```

Backend должен разрешать origin веб-версии: `CORS_ORIGINS=https://<адрес-pwa>`.

Установка на iPhone: Safari → открыть адрес → «Поделиться» → «На экран «Домой»». Иконка, имя
«SLUH», полноэкранный режим и офлайн-оболочка (service worker) уже настроены (`mobile/public/`).

Что работает в PWA на iPhone и чего нет:

| Возможность | PWA на iOS |
|---|---|
| Геолокация | ✅ только при открытом приложении и только по HTTPS |
| Фоновая геолокация / навигация с выключенным экраном | ❌ Safari не позволяет |
| Карта | ✅ (MapLibre в странице) |
| Голосовой ввод | ⚠️ Web Speech API в Safari работает частично и требует сети; при отказе — поиск и кнопки |
| Озвучивание | ✅ speechSynthesis; звук разрешается после первого нажатия (экран «Включить голос») |
| Вибрация | ❌ в Safari нет Vibration API |
| Push | ❌ в этой версии (Web Push на iOS 16.4+ возможен для PWA, не реализован) — события видны в кабинете |
| Авторизация, маршруты, доверенный контакт, SOS | ✅ |
| Кабинет помощника | ✅ отдельной PWA (`admin/`), ставится так же через «На экран Домой» |

Итог: PWA — хороший способ **показать** SLUH на iPhone жюри уже сегодня, но для реального
маршрута незрячего человека с заблокированным экраном нужна нативная сборка (вариант 1 или 3).

### Вариант 3 — локальная сборка на Mac (Xcode)

Нужно: Mac с macOS 14+ и Xcode 16+ (актуальная версия для SDK 57), Node.js 20+, CocoaPods,
iPhone с кабелем. Бесплатный Apple ID позволяет поставить сборку на свой iPhone на 7 дней;
для постоянной установки и TestFlight нужен Apple Developer Program.

```bash
git clone <репозиторий> && cd sluh/mobile
npm install
EXPO_PUBLIC_API_URL=https://<ваш-api> npx expo prebuild -p ios --clean
cd ios && pod install && cd ..
npx expo run:ios --device          # выберите подключённый iPhone
# или откройте ios/SLUH.xcworkspace в Xcode → Signing & Capabilities → Team → ▶ Run
```

На iPhone: Настройки → Основные → VPN и управление устройством → доверять разработчику; в iOS 16+
включить «Режим разработчика» (Настройки → Конфиденциальность и безопасность).

## 4. Что проверить на реальном iPhone (чек-лист)

- [ ] Первый запуск: приветствие звучит при включённом переключателе «Бесшумно».
- [ ] «Куда идти?» → запрос микрофона и распознавания речи → «Мне нужно в университет» распознаётся.
- [ ] Разрешение геолокации «При использовании», затем «Всегда» для навигации с заблокированным экраном.
- [ ] Навигация: голосовые подсказки продолжаются при заблокированном экране.
- [ ] VoiceOver: шесть главных кнопок читаются по порядку; SOS — двойное касание запускает отсчёт 3 с.
- [ ] Push: помощник получает «маршрут начат» и SOS (после настройки APNs).
- [ ] BLE: в настройках статус «BLE-маячки: unavailable» — ожидаемо для iOS.

## 5. Backend по HTTPS (обязательно для iPhone вне локальной сети)

Самый простой путь — сервер с Docker и обратным прокси с автоматическим сертификатом
(Caddy/nginx + Let's Encrypt) перед `docker compose up -d`. Например, Caddyfile:

```
api.<ваш-домен> {
  reverse_proxy localhost:8000
}
cabinet.<ваш-домен> {
  reverse_proxy localhost:8080
}
```

В `.env`: `ENVIRONMENT=production`, длинный `JWT_SECRET`, `CORS_ORIGINS=https://cabinet.<домен>,https://<адрес-pwa>`,
`ADMIN_PUBLIC_URL=https://cabinet.<домен>`, `SEED_DEMO_ACCOUNTS=false` для публичного стенда.
