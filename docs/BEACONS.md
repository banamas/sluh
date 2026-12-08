# Маячки и ориентиры SLUH

## Разные сущности — не смешиваются

| Сущность | Что это | Где в системе |
|---|---|---|
| Физический BLE-маячок | радиопередатчик iBeacon на стене/столбе; статус `installed` или `verified`, обязательны UUID/major/minor | таблица `beacons` |
| Виртуальный ориентир (демо) | точка, которая «срабатывает» только в Demo Mode; статус `virtual_demo`, тип `virtual`, всегда `is_demo` | `beacons` + `demo_layer.json` |
| Запланированное место | предложение, где поставить маячок; статус `planned`, без UUID, никогда не срабатывает | `beacons` (source `plan`) + `beacon_plan.geojson` |
| Место, проверенное на карте | человек проверил место установки по карте/снимкам, устройства ещё нет; статус `map_checked`, никогда не срабатывает | `beacons` |
| GPS-координаты | позиция смартфона (expo-location), точность 3–10 м в городе | телефон → `users.last_location` |
| Объекты карты | входы, остановки, переходы и т. п. из OSM | слои `entrances`, `pois`, `path_segments` … |
| Трекер смартфона пользователя | сам телефон, передающий позицию помощнику | `/users/me/location` |
| Отдельное устройство-трекер | **в системе нет** (не реализовано и не заявляется) | — |

## Реестр (модель `Beacon`)

Поля: `id`, `name`, `beacon_type` (`ibeacon`/`eddystone`/`virtual`), координаты (`geom` → latitude/
longitude в API), `uuid`, `major`, `minor`, `installation_status`, `last_verified_at`, `verified_by`,
`source`, `confidence` (0–1, уверенность в координатах места), `description`, `entrance_id`
(associated_entrance), `purpose`, `active`, объявления на ru/kk/en.

Статусы реального места: `planned` (запланирован) → `map_checked` (проверен на карте) → `installed`
(установлен) → `verified` (проверен на месте); отдельно `virtual_demo` и `inactive`. Повторная загрузка
данных зоны (`seed`) заменяет только места в статусе `planned`: продвинутые человеком места
(`map_checked`/`installed`/`verified`) сохраняются. Ограничение в БД:
`installed`/`verified` без UUID/major/minor сохранить нельзя (`ck_beacons_physical_ids`).

Статистика (`GET /admin/beacons/stats`, страница «Маячки», «Состояние карты») показывает каждый
статус отдельно; «физически существуют» = installed + verified.

## План размещения

`python -m app.scripts.plan_beacons` выбирает места **только на реальных объектах OSM** пилотной
зоны и пишет `data/regions/kokshetau-pilot/beacon_plan.geojson` (сейчас 30 мест):
главные входы зданий с POI (10), входы на набережную озера Копа (6), остановки (6), бордюры
переходов через Абая/Ауэзова/Ауельбекова (7), лестница (1). В каждой записи `basis` — исходный
объект OSM. Это предложения: место крепления, питание и согласование проверяются на месте.

## Импорт CSV / GeoJSON

Админ-панель → «Маячки» → «Шаблон CSV» → заполнить → «Проверить файл» → «Импортировать».
Импорт «всё или ничего»: при любой ошибке в строке ничего не сохраняется.

```csv
name,beacon_type,latitude,longitude,uuid,major,minor,installation_status,last_verified_at,source,confidence,description,associated_entrance,purpose,announcement
Вход на набережную,ibeacon,53.29845,69.37935,E2C56DB5-DFFB-48D2-B060-D0F5A71096E0,500,1,installed,,field-2026-10,0.9,На столбе освещения,,embankment,Маячок: вход на набережную.
```

Правила проверки: координаты внутри зоны покрытия; UUID в формате 8-4-4-4-12; major/minor 0–65535;
`verified` требует `last_verified_at`; повтор UUID/major/minor запрещён; `purpose` из списка
entrance/stairs/stop/crossing/landmark/embankment/ramp. GeoJSON — FeatureCollection точек с теми
же свойствами. Экспорт реестра: «Экспорт реестра (CSV)».

## Работа BLE в приложении

- **Android:** сканирование react-native-ble-plx во время навигации; разрешения Android 12+
  `BLUETOOTH_SCAN`/`BLUETOOTH_CONNECT` (+ геолокация), на Android ≤11 — геолокация. Если Bluetooth
  выключен или разрешение не дано — статус в настройках, навигация продолжается по GPS.
- **iOS:** iBeacon через CoreBluetooth недоступен; SLUH не запрашивает Bluetooth и работает по GPS.
- Реальное сканирование сопоставляется **только** с `installed`/`verified`; `virtual_demo`
  срабатывают только из симулятора Demo Mode; `planned`/`inactive` в реестр телефона не попадают.
- Расстояние по RSSI — грубая оценка (модель log-distance, сглаживание, полосы
  «рядом/близко/далеко»), **не точные метры**: SLUH говорит «вы у входа», а не «2,3 метра».
  Для точных метров нужна калибровка каждого маячка на месте (TX power на 1 м).
- Слабый сигнал / потеря маячка: объявление звучит только при приближении к новой полосе и не чаще
  раза в 30 с; исчезновение маячка ничего не ломает — ведёт GPS.

## Как установить реальный маячок

1. Выберите место из плана (или новое) → настройте iBeacon: UUID, major, minor, TX power (RSSI на 1 м).
2. Админ-панель → «Карта и объекты» → маячок плана → статус `installed`, UUID/major/minor, TX power
   → «Сохранить». После проверки на месте с телефоном — статус `verified` и флажок «Проверено на месте».
3. Телефоны получат изменение при следующей синхронизации.
