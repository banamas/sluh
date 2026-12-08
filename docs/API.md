# SLUH REST API

Базовый адрес: `http://<host>:8000`. Интерактивная документация: `/docs` (Swagger), `/redoc`.
Авторизация: `Authorization: Bearer <JWT>` (получить через `POST /auth/login`).
Ошибки всегда в формате `{"error": {"code": "...", "message": "понятное сообщение", "details": {}}}` —
`message` можно показывать и озвучивать пользователю как есть.

## Основные сценарии

```bash
# вход
curl -X POST $API/auth/login -H 'content-type: application/json' -d '{"email":"user@demo.sluh.kz","password":"SluhDemo2026!"}'
# поиск объекта по слову (категория или название)
curl "$API/map/search?q=университет&lat=53.28257&lon=69.37693"
# маршрут до главного входа
curl -X POST $API/routes/calculate -H "Authorization: Bearer $T" -H 'content-type: application/json' \
  -d '{"start":{"lat":53.2825673,"lon":69.3769255},"destination":{"poi_id":291},"lang":"ru"}'
# перестроение (отклонение / препятствие / смена входа)
curl -X POST $API/routes/recalculate -H "Authorization: Bearer $T" -H 'content-type: application/json' \
  -d '{"route_id":1,"position":{"lat":53.2826,"lon":69.3741},"reason":"obstacle"}'
# SOS
curl -X POST $API/sos -H "Authorization: Bearer $T" -H 'content-type: application/json' -d '{"lat":53.2834,"lon":69.3706,"accuracy_m":5}'
# анализ кадра
curl -X POST $API/ai/analyze-image -F image=@photo.jpg -F lang=ru
```

Ответ `/routes/calculate` (сокращённо):

```json
{
  "route_id": 1, "distance_m": 700.4, "duration_s": 637, "approach_m": 17.0,
  "geometry": {"type": "LineString", "coordinates": [[69.37692, 53.28256], "..."]},
  "destination": {"name": "…Главный корпус", "entrance": {"entrance_type": "main", "source": "osm"}, "entrances": ["…"]},
  "maneuvers": [{"type": "turn_right", "distance_along_m": 33.5, "street": "Сагдиева", "text": "Поверните направо на Сагдиева"}],
  "hazards": [{"type": "construction_barrier", "severity": "high", "distance_along_m": 120, "side": "right", "text": "…"}],
  "comparison": {"baseline_distance_m": 650.9, "safest_distance_m": 683.4, "extra_m": 32.5, "safer_alternative_chosen": true,
                 "message": "Есть более безопасный маршрут по доступным данным. Он на 33 метра длиннее."},
  "safety_note": "Маршрут построен с учётом доступных данных о препятствиях.",
  "disclaimer": "SLUH является вспомогательной системой навигации…"
}
```

## Доверенный контакт, уведомления, маячки (v0.2)

```bash
# пользователь: код для помощника
curl -X POST $API/trusted/invites -H "Authorization: Bearer $USER" -H 'content-type: application/json' -d '{}'
# помощник: ввести код
curl -X POST $API/trusted/accept -H "Authorization: Bearer $HELPER" -H 'content-type: application/json' -d '{"code":"ABCD-2345"}'
# пользователь: подтвердить и выбрать, что передавать
curl -X POST $API/trusted/invites/7/confirm -H "Authorization: Bearer $USER" -H 'content-type: application/json'   -d '{"can_view_location":true,"can_view_routes":true,"notify_routes":true}'
# позиция с временем измерения (fix_at); при выключенной передаче сервер её не сохраняет
curl -X POST $API/users/me/location -H "Authorization: Bearer $USER" -H 'content-type: application/json'   -d '{"lat":53.2826,"lon":69.3769,"accuracy_m":5,"nav_status":"navigating","fix_at":"2026-10-17T14:30:05+05:00"}'
# кабинет помощника: карточки, активный маршрут (пройдено/осталось/ETA), события
curl $API/caregiver/users -H "Authorization: Bearer $HELPER"
curl $API/caregiver/users/12/active-route -H "Authorization: Bearer $HELPER"
curl $API/caregiver/events -H "Authorization: Bearer $HELPER"
# push-токен устройства (Expo)
curl -X POST $API/users/me/push-tokens -H "Authorization: Bearer $HELPER" -H 'content-type: application/json'   -d '{"token":"ExponentPushToken[...]","platform":"android"}'
# админ: состояние карты и импорт маячков (сначала dry_run=true)
curl $API/admin/map/status -H "Authorization: Bearer $ADMIN"
curl -X POST $API/admin/beacons/import -H "Authorization: Bearer $ADMIN" -F file=@beacons.csv -F dry_run=true
```

Ответ `POST /sos` содержит честный статус: `accepted` (сервер сохранил), `delivered_online` (кабинет
помощника онлайн или Telegram подтвердил), `push_accepted` (push принят сервисом, не подтверждён),
`delivery_text` — фраза, которую приложение показывает и озвучивает.

## Все эндпоинты

| Метод | Путь | |
|---|---|---|
| `POST` | `/admin/beacons/import` | Beacon Import |
| `GET` | `/admin/beacons/registry` | Beacon Registry |
| `GET` | `/admin/beacons/registry.csv` | Beacon Registry Csv |
| `GET` | `/admin/beacons/stats` | Get Beacon Stats |
| `GET` | `/admin/map/status` | Get Map Status |
| `GET` | `/admin/moderation/reports` | Reports |
| `POST` | `/admin/moderation/reports/{report_id}` | Review Report |
| `POST` | `/admin/routes/preview` | Preview Route |
| `GET` | `/admin/users/all` | Users |
| `GET` | `/admin/{layer}` | List Layer |
| `POST` | `/admin/{layer}` | Create |
| `DELETE` | `/admin/{layer}/{item_id}` | Delete |
| `PUT` | `/admin/{layer}/{item_id}` | Update |
| `POST` | `/ai/analyze-image` | Analyze |
| `GET` | `/ai/status` | Status |
| `POST` | `/auth/login` | Login |
| `POST` | `/auth/register` | Register |
| `GET` | `/caregiver/events` | Events |
| `POST` | `/caregiver/events/read` | Mark Read |
| `DELETE` | `/caregiver/links/{user_id}` | Leave |
| `GET` | `/caregiver/location` | Location |
| `GET` | `/caregiver/sos` | Sos Feed |
| `GET` | `/caregiver/users` | Users |
| `GET` | `/caregiver/users/{user_id}/active-route` | Active Route |
| `GET` | `/caregiver/users/{user_id}/history` | Location History |
| `GET` | `/caregiver/users/{user_id}/routes` | User Routes |
| `POST` | `/demo/obstacles/{obstacle_id}/activate` | Activate |
| `POST` | `/demo/reset` | Reset |
| `GET` | `/demo/scenario` | Scenario |
| `GET` | `/health` | Health |
| `GET` | `/map/beacons` | Beacons |
| `GET` | `/map/entrances` | Entrances |
| `GET` | `/map/layers/{layer}` | Layer |
| `GET` | `/map/nearby` | Nearby |
| `GET` | `/map/obstacles` | Obstacles |
| `GET` | `/map/regions` | Regions |
| `GET` | `/map/search` | Search |
| `GET` | `/map/where` | Where Am I |
| `POST` | `/reports` | Create Report |
| `GET` | `/reports/mine` | My Reports |
| `POST` | `/routes/calculate` | Calculate |
| `GET` | `/routes/history` | History |
| `POST` | `/routes/recalculate` | Recalculate |
| `GET` | `/routes/{route_id}` | Get Route |
| `POST` | `/routes/{route_id}/events` | Add Event |
| `POST` | `/routes/{route_id}/finish` | Finish |
| `POST` | `/routes/{route_id}/track` | Add Track |
| `POST` | `/sos` | Create Sos |
| `GET` | `/sos/mine` | My Sos |
| `GET` | `/sos/{sos_id}` | Get Sos |
| `PATCH` | `/sos/{sos_id}` | Update Sos |
| `GET` | `/stats/me` | My Stats |
| `GET` | `/stats/overview` | Overview |
| `GET` | `/sync/bundle` | Bundle |
| `GET` | `/sync/version` | Version |
| `POST` | `/trusted/accept` | Accept |
| `GET` | `/trusted/contacts` | Contacts |
| `DELETE` | `/trusted/contacts/{link_id}` | Remove Contact |
| `PATCH` | `/trusted/contacts/{link_id}` | Update Contact |
| `GET` | `/trusted/invites` | My Invites |
| `POST` | `/trusted/invites` | Create Invite |
| `DELETE` | `/trusted/invites/{invite_id}` | Revoke |
| `POST` | `/trusted/invites/{invite_id}/confirm` | Confirm |
| `POST` | `/trusted/invites/{invite_id}/decline` | Decline |
| `GET` | `/users/me` | Me |
| `PATCH` | `/users/me` | Update Me |
| `GET` | `/users/me/caregivers` | My Caregivers |
| `POST` | `/users/me/caregivers` | Add Caregiver Removed |
| `DELETE` | `/users/me/caregivers/{link_id}` | Remove Caregiver |
| `POST` | `/users/me/location` | Update Location |
| `DELETE` | `/users/me/location-history` | Clear History |
| `POST` | `/users/me/presence` | Presence |
| `DELETE` | `/users/me/push-tokens` | Unregister Push |
| `POST` | `/users/me/push-tokens` | Register Push |
| `WS` | `/ws` | Live-события помощника (токен первым сообщением `{"type":"auth","token":…}`) |
