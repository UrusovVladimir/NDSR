# REST API для тестовых приложений (`/api/v1`)

API позволяет внешней программе (автотесту, стенду CI) делать с устройствами NDSR то же, что инженер делает в портале:

- взять и снять бронь;
- узнать режим устройства;
- перевести устройство в режим роутера или точки доступа (extender);
- подключить его к роутеру (MWS) и отключить.

Если устройство уже работает точкой доступа, подключение к роутеру проходит без смены режима и перезагрузки: сервер сам выбирает нужный путь (см. [Подключение к роутеру](#подключение-к-роутеру)).

API есть только в ветке `feature/portal-auth` (стенд 196). Как перенести его на другие ветки и стенды — в разделе [Перенос на другие ветки](#перенос-на-другие-ветки-ndsrv2-7778).

Содержание:

- [Адрес и вход](#адрес-и-вход)
- [Как работать: бронь → операция → задача](#как-работать-бронь--операция--задача)
- [Методы](#методы)
- [Задачи](#задачи)
- [Ошибки](#ошибки)
- [Пример сценария](#пример-сценария)
- [Как устроено в бэкенде](#как-устроено-в-бэкенде)
- [Выкатка на 196](#выкатка-на-196)
- [Перенос на другие ветки (NDSRv2, 77/78)](#перенос-на-другие-ветки-ndsrv2-7778)

## Адрес и вход

| Стенд | Адрес |
|---|---|
| 196 | `https://ndsr-stand.ru:4343/api/v1` |
| dev | `https://ndsr.localhost:18443/api/v1` (`docs/auth/dev.md`) |

Вход только по токену, в заголовке `Authorization`:

```
Authorization: Bearer ndsr_XXXXXXXX…
```

Вход через Authentik для `/api/v1` не нужен: NPM пропускает этот путь мимо него, а токен проверяет бэкенд. Весь остальной портал (`/api/…`, `/socket.io/`) по-прежнему открывается только после входа через Authentik, и токен API туда не пускает.

**Токен выдаёт администратор стенда**, программой в контейнере бэкенда:

```bash
docker exec -it ndsr-app-back node scripts/api-token.mjs create autotest-mws
# только к некоторым устройствам:
docker exec -it ndsr-app-back node scripts/api-token.mjs create ci-4210 --devices 4210,2710
docker exec -it ndsr-app-back node scripts/api-token.mjs list
docker exec -it ndsr-app-back node scripts/api-token.mjs disable autotest-mws   # enable — вернуть
docker exec -it ndsr-app-back node scripts/api-token.mjs delete autotest-mws
```

- Токен печатается **один раз** при создании. Бэкенд хранит только его sha256 в файле `API_TOKENS_PATH`, поэтому потерянный токен восстановить нельзя: создайте новый.
- Изменения в файле бэкенд подхватывает сам, без перезапуска.
- Имя токена — строчные латинские буквы, цифры и `. _ -`, до 48 символов.
- Под токеном работает пользователь `api:<имя>`. Так он виден в портале: в столбце Booked by, в журнале бэкенда. Права у него те же, что у человека в портале: операции разрешены только над устройствами в его собственной брони.
- `--devices` ограничивает токен перечисленными устройствами. Остальные он не видит в списке, а запрос к ним получает `403 device_not_allowed`. При подключении к роутеру в списке должны быть и устройство, и роутер.

Проверка токена:

```bash
curl -s -H "Authorization: Bearer $NDSR_TOKEN" https://ndsr-stand.ru:4343/api/v1/me
# {"name":"autotest-mws","userId":"api:autotest-mws","devices":null}
```

## Как работать: бронь → операция → задача

1. **Бронь.** Без неё операции запрещены: `403 not_booked`. Если устройство занято человеком или другим токеном, ответ будет `403 booked_by_other`. Для подключения к роутеру нужна бронь и устройства, и роутера.
2. **Операция.** Смена режима, подключение и отключение длятся от десятков секунд до десятков минут: сюда входят перезагрузки и ожидание MWS. Поэтому `POST` не ждёт окончания операции, а отвечает так:
   - `202` и задача (`job`), если проверки пройдены и изменения на устройстве начались;
   - `4xx`, если операция отклонена **до любых изменений**: нет брони, аппаратный переключатель, неверный пароль, устройство недоступно и т. п. Задачи в этом случае нет.
3. **Задача.** `GET /api/v1/jobs/<id>` показывает состояние, прогресс и журнал шагов. С параметром `?wait=<сек>` запрос ждёт окончания задачи, но не дольше указанного времени.
4. Когда тест закончен, бронь нужно **снять** (`DELETE …/booking`).

Пока идёт задача, вторая операция с тем же устройством получает `409 device_busy`. Подключение и отключение занимают и роутер.

Операции API — те же, что у кнопок портала. Инженер, у которого открыт портал, видит их прогресс и итог в таблице, как будто операцию запустил другой пользователь.

## Методы

Все тела запросов — JSON (`Content-Type: application/json`). Даты в ответах — ISO 8601 (UTC).

| Метод | Что делает |
|---|---|
| `GET /me` | кто я (имя токена, пользователь, разрешённые устройства) |
| `GET /devices` | все доступные токену устройства |
| `GET /devices/:id` | одно устройство |
| `GET /devices/:id/mode` | режим, который знает портал; `?refresh=1` — спросить у самого устройства |
| `GET /devices/:id/booking` | бронь устройства (`null` — свободно) |
| `POST /devices/:id/booking` | взять бронь: `{"duration": <сек>}` |
| `POST /devices/:id/booking/extend` | продлить свою бронь: `{"duration": <сек>}` |
| `DELETE /devices/:id/booking` | снять свою бронь (`204`) |
| `POST /devices/:id/mode` | сменить режим: `{"mode": "router" \| "extender"}` → задача |
| `GET /devices/:id/connection` | подключено ли устройство на самом деле: проверка коммутатора, роутера и устройства, без изменений |
| `POST /devices/:id/connect` | подключить к роутеру: `{"routerId": "…"}` → задача |
| `POST /devices/:id/disconnect` | отключить от роутера → задача |
| `GET /jobs` | мои задачи |
| `GET /jobs/:id` | задача с журналом; `?wait=<сек>` (до 600) — дождаться окончания |

`:id` — `id` устройства из `devices.json`, например `4210`.

### Устройство

```json
{
  "id": "4210", "hwId": "KN-4210", "name": "Hero 4G+", "type": "router",
  "connectMethod": "mode",
  "hardwareSwitch": false, "relay": false, "rival": false,
  "mode": "extender_connect", "routerId": "2710", "modeUpdatedAt": "2026-12-04T15:20:11.000Z",
  "switchPosition": null,
  "httpStatus": 200,
  "booking": { "bookedBy": "api:autotest-mws", "mine": true, "expiresAt": "2026-12-04T17:00:00.000Z" }
}
```

| Поле | Значение |
|---|---|
| `connectMethod` | `mode`: устройство подключается к роутеру сменой режима (обычный Keenetic). `switch`: только коммутатором, без смены режима (точка доступа с аппаратным переключателем, relay) |
| `hardwareSwitch` | режим задаёт аппаратный переключатель A/B, программно он не меняется |
| `relay` | LTE-модем в постоянном режиме relay: режим не меняется, роутером для подключения быть не может |
| `rival` | устройство конкурента: доступны только бронь и статус, операции запрещены |
| `mode` | режим по данным портала: `router`, `extender`, `extender_connect` (подключён к `routerId`) или `null` (неизвестен) |
| `switchPosition` | последнее известное положение переключателя: `router` (A), `extender` (B), `null` |
| `httpStatus` | последний HTTP-статус веб-интерфейса (`200` — доступно, `0` — нет ответа) |

### Режим

```bash
curl -s -H "Authorization: Bearer $T" "$API/devices/4210/mode"            # что знает портал
curl -s -H "Authorization: Bearer $T" "$API/devices/4210/mode?refresh=1"  # спросить устройство
```

При `?refresh=1` бэкенд входит на устройство с паролем брони, конфига или дневным. Если пароль другой, передайте его заголовком `X-Device-Password`.

### Смена режима

```bash
curl -s -X POST -H "Authorization: Bearer $T" -H 'Content-Type: application/json' \
     -d '{"mode":"extender"}' "$API/devices/4210/mode"
```

- `mode`: `router` или `extender` (точка доступа без роутера). При переходе в `extender` WAN выключается, как в портале.
- `password` (необязательно): пароль устройства. Без него бэкенд перебирает известные пароли (бронь, конфиг, дневной).
- `router` для устройства, подключённого к роутеру, означает отключение от роутера (как `POST …/disconnect`).
- Устройства с `hardwareSwitch` и relay режим не меняют: `409 hardware_switch` / `409 relay_permanent`.

### Подключение к роутеру

```bash
curl -s -X POST -H "Authorization: Bearer $T" -H 'Content-Type: application/json' \
     -d '{"routerId":"2710"}' "$API/devices/4210/connect"
```

| Поле | Значение |
|---|---|
| `routerId` | обязательно; `id` роутера (`type: router`, не relay) |
| `routerPassword` | пароль роутера. Без него бэкенд берёт его с самого роутера по известным паролям. Не нашёл — `409 router_auth_failed` с просьбой указать пароль |
| `password` | пароль подключаемого устройства (как у смены режима) |
| `extenderPasswordMode` | `router` (по умолчанию): после подключения у устройства будет пароль роутера. `custom`: пароль из `extenderPassword` (не короче 4 символов) |

Путь подключения сервер выбирает сам, по `connectMethod` устройства, так же как портал:

- **`mode`** — смена режима `extender_connect`. Если устройство в режиме роутера, оно переводится в extender (с перезагрузкой) и захватывается контроллером роутера. Если устройство **уже точка доступа** (extender), смена режима и перезагрузка пропускаются, остаётся только захват по MWS.
- **`switch`** — MWS Connect коммутатором: порт устройства переводится в VLAN роутера, ставятся пробросы. У точки доступа с переключателем он должен стоять в положении B, иначе `409 switch_position_a`. Сервер сам проверяет положение на устройстве до любых изменений.

Чем закончилось подключение — в [результате задачи](#результат-подключения-и-отключения).

Устройство уже подключено к этому роутеру — `409 already_connected`, к другому — `409 connected_to_router`: сначала отключите.

### Отключение от роутера

```bash
curl -s -X POST -H "Authorization: Bearer $T" "$API/devices/4210/disconnect"
```

- `mode`: устройство отключается и переводится в режим роутера.
- `switch`: порт возвращается в свой VLAN, пробросы снимаются, устройство перезагружается. Точка доступа с переключателем остаётся в режиме extender.
- Тело необязательно:
  - `password` — пароль устройства;
  - `routerId` — от какого роутера отключать, если портал связку уже не помнит, а `GET …/connection` показывает, что она осталась.
- Чем закончилось отключение — в [результате задачи](#результат-подключения-и-отключения).
- Не подключено — `409 not_connected`.
- Нужна бронь устройства. Роутер может быть свободен, но не в чужой брони.

## Задачи

```json
{
  "job": {
    "id": "dc969168-0423-41c7-8bc4-68ff15ea56d4",
    "type": "connect", "deviceId": "4210", "routerId": "2710",
    "owner": "api:autotest-mws",
    "request": { "routerId": "2710", "method": "mode" },
    "state": "running",
    "progress": 60, "step": "rebooting",
    "createdAt": "…", "startedAt": "…", "finishedAt": null,
    "result": null, "error": null,
    "events": [
      { "at": "…", "event": "device:modeChangeProgress", "progress": 10, "step": "initializing" },
      { "at": "…", "event": "device:modeChangeProgress", "progress": 35, "step": "wan_off" }
    ]
  }
}
```

- `state`: `running` → `succeeded` или `failed`.
- При `failed` в `error` есть `code` и `message`. Коды подключения и отключения — ниже.
- `events` — шаги операции в том же виде, что получает портал. Хранятся последние 300.
- `?wait=N` держит запрос, пока задача не закончится, но не дольше N секунд (до 600). Таймаут клиента ставьте больше N.
- Задачи живут в памяти бэкенда: 24 часа после окончания, не больше 500. После перезапуска бэкенда их нет, `GET` ответит `404`. Операция, прерванная перезапуском, не завершится. Тогда проверьте состояние (`GET …/connection`) и повторите.
- Задачу видит только тот токен, который её создал.

### Результат подключения и отключения

После операции сервер сам проверяет, что получилось, и только потом завершает задачу (шаг `verifying`, до 3 минут):

| `check` | Что проверяется |
|---|---|
| `port` | VLAN порта устройства на коммутаторе: роутера или свой |
| `mws` | числится ли устройство у роутера: `member`, `candidate`, `none` (для relay не проверяется) |
| `forward` | пробросы порта устройства на хосте и в контейнере роутера |
| `web` | отвечает ли веб-интерфейс устройства |
| `mode` | режим, который сообщает само устройство |

**`state: "succeeded"` значит, что результат подтверждён. Всё остальное — `failed`.** Пример успешного отключения:

```json
"state": "succeeded", "error": null,
"result": {
  "confirmed": true, "method": "mode",
  "state": "disconnected", "routerId": null, "online": true, "mode": "router",
  "checks": [
    { "check": "port", "value": "disconnected", "detail": "Switch port is in the device's own VLAN 2020" },
    { "check": "mws", "value": "none", "detail": "KN-2710 has no such device in MWS" },
    { "check": "forward", "value": "disconnected", "detail": "Port forwarding: host rule absent, rule in KN-2710 container absent" },
    { "check": "web", "value": true, "detail": "Web interface answers (HTTP 200)" },
    { "check": "mode", "value": "router", "detail": "Device reports mode router" }
  ],
  "checkedAt": "2026-12-07T13:04:43.505Z"
}
```

`result.state` — где устройство сейчас. Он есть и при `failed`:

| `result.state` | Значит |
|---|---|
| `connected` | подключено к `routerId` |
| `disconnected` | отключено |
| `incomplete` | часть связки есть, части нет (смотрите `checks`) |
| `unknown` | проверить не удалось |

Коды `failed`:

| `error.code` | Что произошло | Что делать |
|---|---|---|
| `still_connected` | отключение не прошло, устройство всё ещё подключено | повторить `disconnect` |
| `disconnect_incomplete` | отключено не до конца: остались проброс или запись у роутера | повторить `disconnect`, указав `routerId` |
| `not_connected` | подключение не прошло, устройство отключено | повторить `connect` |
| `connect_incomplete` | подключено не до конца | `disconnect`, затем `connect` |
| `device_offline` | подключено или отключено (см. `result.state`), но веб устройства не отвечает | подождать, проверить `GET …/connection` |
| `wrong_mode` | то же, но режим устройства не тот | сменить режим (`POST …/mode`) |
| `unconfirmed` | проверить не удалось: недоступен коммутатор, не подошёл пароль и т. п. | проверить `GET …/connection` |
| `operation_failed` | операция сообщила об ошибке, но состояние в итоге нужное | решать по `result` |

Если роутер после отключения недоступен, `mws` не проверить (`value: null`). Отключению это не мешает считаться подтверждённым: порт уже в своём VLAN.

Ту же проверку в любой момент делает `GET /devices/:id/connection`: `{"connection": {"state", "routerId", "online", "mode", "checks", "checkedAt"}}`. Она занимает 5–15 секунд. Пароли, если сервер их не знает, передаются заголовками `X-Device-Password` и `X-Router-Password`.

## Ошибки

Все ошибки в одном формате:

```json
{ "error": { "code": "not_booked", "message": "Device is not booked. Book it before performing this operation." } }
```

| HTTP | `code` | Что значит |
|---|---|---|
| 400 | `bad_request` | неверные параметры или JSON |
| 401 | `unauthorized` | нет токена, неверный или отключённый токен |
| 401 | `auth_failed` | ни один пароль устройства не подошёл; на устройстве ничего не менялось. Следующая попытка — не раньше чем через минуту |
| 403 | `device_not_allowed` | токен ограничен другими устройствами (`--devices`) |
| 403 | `not_booked` / `booked_by_other` | нет своей брони на устройство (или роутер) |
| 403 | `rival_device` | устройство конкурента, операции запрещены |
| 404 | `not_found` / `router_not_found` | нет такого устройства, роутера, задачи или пути |
| 409 | `device_busy` | у устройства уже идёт задача API (`error.jobId`) |
| 409 | `hardware_switch` | режим задаёт аппаратный переключатель (используйте `connect`) |
| 409 | `switch_position_a` | переключатель в положении A (Router): переведите в B |
| 409 | `relay_permanent` / `router_is_relay` | relay не меняет режим и не может быть роутером |
| 409 | `connected_to_router` / `already_connected` / `not_connected` | состояние подключения не подходит для операции |
| 409 | `wan_chain` | устройство — звено схемы «LAN как WAN», сначала разберите схему в портале |
| 409 | `router_auth_failed` | не удалось войти на роутер: передайте `routerPassword` |
| 409 | `device_config` | в `devices.json` не хватает данных устройства (свич, VLAN, URL) |
| 429 | `auth_cooldown` | недавно не подошёл пароль: подождите минуту (защита Keenetic от перебора) |
| 502 | `device_unreachable` | устройство не отвечает; изменений не было |
| 500 | `internal` | ошибка бэкенда, подробности в его журнале |

## Пример сценария

```bash
API=https://ndsr-stand.ru:4343/api/v1; T=$NDSR_TOKEN
H=(-H "Authorization: Bearer $T" -H 'Content-Type: application/json')

# 1. бронь экстендера и роутера на час
curl -sf "${H[@]}" -d '{"duration":3600}' $API/devices/4210/booking >/dev/null
curl -sf "${H[@]}" -d '{"duration":3600}' $API/devices/2710/booking >/dev/null

# 2. подключить 4210 к 2710 и дождаться (до 10 минут за один запрос)
JOB=$(curl -s "${H[@]}" -d '{"routerId":"2710"}' $API/devices/4210/connect | jq -r .job.id)
until [ "$(curl -s "${H[@]}" "$API/jobs/$JOB?wait=600" | tee /tmp/job.json | jq -r .job.state)" != running ]; do :; done
jq '.job | {state, error, result}' /tmp/job.json

# … тесты …

# 3. отключить, дождаться, снять брони
JOB=$(curl -s "${H[@]}" -X POST $API/devices/4210/disconnect | jq -r .job.id)
curl -s "${H[@]}" "$API/jobs/$JOB?wait=600" | jq '.job | {state, error, now: .result.state}'
curl -s "${H[@]}" -X DELETE $API/devices/4210/booking
curl -s "${H[@]}" -X DELETE $API/devices/2710/booking
```

## Как устроено в бэкенде

| Файл | Что в нём |
|---|---|
| `ndsr-app/api/src/api/v1/router.js` | маршруты, проверка токена, выбор пути подключения, ответы и ошибки |
| `ndsr-app/api/src/api/v1/jobs.js` | задачи в памяти, блокировка устройства, `?wait`, журнал через обёртку над `io` |
| `ndsr-app/api/src/api/v1/tokens.js` | файл токенов (`API_TOKENS_PATH`), sha256, перечитывание по mtime |
| `ndsr-app/api/scripts/api-token.mjs` | создание, список, отключение и удаление токенов |
| `ndsr-app/api/src/services/modeOps.js` | `changeMode`, `mwsConnection`, `detectMode` — бывшие тела `device:changeMode`, `device:mwsConnected`, `device:getCurrentMode` |
| `ndsr-app/api/src/services/linkVerify.js` | проверка фактического состояния подключения (только чтение) |
| `ndsr-app/api/src/services/bookingOps.js` | `bookDevice`, `extendBooking`, `releaseBooking` — бывшие тела `device:book/extend/release` |
| `ndsr-app/api/src/socket/handlers/mode.js`, `booking.js` | обработчики портала, теперь тонкие обёртки над сервисами выше; формат ответов не менялся |
| `ndsr-app/api/server.js` | `app.use('/api/v1', …)` до общего JSON-парсера, CORS и проверки пользователя портала |
| `ndsr-deploy/edge/npm/custom/ndsr/api_token_location.conf`, `scripts/npm-sync.mjs` | location `/api/v1/` хоста портала в NPM без forward auth |

Устройство логики:

- **Одна реализация на портал и API.** Портал и API вызывают одни и те же функции (`modeOps`, `bookingOps`), поэтому все проверки одинаковы: бронь, переключатель, relay, cooldown паролей, схема «LAN как WAN», подбор пароля до изменений.
- **Кто выполняет операцию — `actor`.** Сервис получает его вместо сокета: `{ userId }`, у портала это `socket.userId`, у API — `api:<имя>`.
- **Отказы.** Отказ до старта — исключение `OpRefused` с `code` и `status`. Его же получают и окна портала: сервис сам шлёт `device:modeChangeResult`, как раньше.
- **Журнал задачи.** API передаёт операции не `io`, а `Proxy` над ним (`tapIo`). Все события уходят в портал как обычно, а события этого устройства ещё и пишутся в задачу.

Переменная окружения: `API_TOKENS_PATH` — файл токенов (по умолчанию `./api_tokens.json` от рабочего каталога бэкенда). В git и в образ он не попадает (`.gitignore`, `.dockerignore`).

Локальная проверка без железа:
1. Запустить бэкенд с `DEVICES_CONFIG_PATH` и путями состояния во временном каталоге.
2. В этом `devices.json` указать устройства с адресом `127.0.0.1:<порт>`, где отвечает заглушка, возвращающая `200 {}` на любой запрос.

Так смена режима проходит до `succeeded`, ни разу не обратившись к стенду.

## Выкатка на 196

План перед выкаткой согласовать, как обычно: dev → 196.

1. **Бэкенд.** Собрать образ по `docs/auth/deploy-196.md` (шаги 3–4, `Dockerfile_backend.new`), с новым тегом.
2. **Файл токенов.** В `~/ndsr-app-backend.env` добавить:
   ```
   API_TOKENS_PATH=/app/state/api_tokens.json
   ```
   Это каталог состояния `~/ndsr-state`, там же лежат `bookings.json` и остальные файлы.
3. **Пересоздать бэкенд:**
   ```bash
   docker compose -p ndsr_project -f ~/ndsr-app.yml --env-file ~/VARS-APP.env up -d --no-deps backend
   ```
4. **NPM.** Из `~/ndsr-edge`, после копирования туда `npm/custom/ndsr/api_token_location.conf` и `scripts/npm-sync.mjs`:
   ```bash
   docker compose -p ndsr_edge --env-file .env up -d --force-recreate --no-deps npm-init   # разложить сниппет
   node scripts/npm-sync.mjs --config stands/196/npm-sync.json --env-file .env --dry-run    # ✏️ update <домен> (portal)
   node scripts/npm-sync.mjs --config stands/196/npm-sync.json --env-file .env
   docker exec ndsr-npm nginx -t
   ```
5. **Токен и проверка:**
   ```bash
   docker exec -it ndsr-app-back node scripts/api-token.mjs create smoke
   curl -s https://ndsr-stand.ru:4343/api/v1/me                                   # 401 unauthorized
   curl -s -H "Authorization: Bearer <токен>" https://ndsr-stand.ru:4343/api/v1/me  # {"name":"smoke",…}
   curl -s -o /dev/null -w '%{http_code}\n' https://ndsr-stand.ru:4343/api/files   # 302 — портал по-прежнему за входом
   docker exec -it ndsr-app-back node scripts/api-token.mjs delete smoke
   ```

**Откат:**
- прежний тег бэкенда в `~/ndsr-app.yml` и пересоздать бэкенд;
- в NPM location `/api/v1/` можно оставить: без нового бэкенда этот путь отвечает 401, как весь остальной `/api/` без входа;
- чтобы убрать и его, вернуть прежний `npm-sync.mjs` и запустить его снова.

## Перенос на другие ветки (NDSRv2, 77/78)

Сейчас API нужен только на 196. Если он понадобится на 77/78, перенос делается **патчем против `NDSRv2`**, как остальные изменения для этих стендов. Целые файлы из `feature/portal-auth` на стенд не копируются.

Чем NDSRv2 отличается и что из этого следует:

- **Владелец брони.** В NDSRv2 это `socket.clientIp` (IP клиента), а не `socket.userId`. Новые файлы (`api/v1/*`, `modeOps.js`, `bookingOps.js`) это учитывают: `modeOps` передаёт в `requireLinkAccess` оба поля. Править их не нужно. В `mode.js` и `booking.js` нужна замена `socket.userId` → `socket.clientIp`.
- **Нет NPM и Authentik.** API доступен там же, где портал: через nginx фронта, у которого есть `location /api/` → бэкенд, то есть `http://<стенд>/api/v1` (на 77 — `http://172.16.77.254/api/v1`). У этого nginx стандартный `proxy_read_timeout` 60 с, поэтому `?wait` больше 50 не задавайте или добавьте таймаут в его `location /api/`. Часть про NPM (`api_token_location.conf`, `npm-sync.mjs`) не переносится.
- **`node_modules` бэкенда в NDSRv2 частично лежит в git.** В патч его не включать, `npm ci` в рабочем дереве не запускать: он удалит отслеживаемые файлы.

Процедура (проверена 2026-12-04 на NDSRv2 `d57d283`: портал и API на этом коде работают):

```bash
cd ~/Desktop/NDSR_JS/NDSR
B=<коммит с API в feature/portal-auth>
git worktree add ../wt-api NDSRv2 && cd ../wt-api

# 0. Предусловие: до API mode.js и booking.js в двух ветках отличаются
#    только clientIp ↔ userId. Обе строки должны вывести 0. Если нет —
#    переносить эти два файла вручную, по диффу коммита.
for f in mode.js booking.js; do
  git diff NDSRv2 $B^ -- ndsr-app/api/src/socket/handlers/$f | grep '^[-+] ' | grep -vc 'clientIp\|userId'
done

# 1. Новые файлы — как есть
git checkout $B -- ndsr-app/api/src/api/v1 ndsr-app/api/src/services/modeOps.js \
                   ndsr-app/api/src/services/bookingOps.js ndsr-app/api/src/services/linkVerify.js ndsr-app/api/scripts/api-token.mjs docs/api/README.md

# 2. Обработчики — из ветки API с заменой владельца брони
for f in mode.js booking.js; do
  git show $B:ndsr-app/api/src/socket/handlers/$f | sed 's/socket\.userId/socket.clientIp/g' \
    > ndsr-app/api/src/socket/handlers/$f
done
```

3. **`ndsr-app/api/server.js`** — две вставки вручную: контекст вокруг них в ветках разный, поэтому `git apply` здесь не сработает.
   - После `import { uploadsMeta } …`:
     ```js
     import { createApiV1Router } from './src/api/v1/router.js';
     ```
   - Перед `app.use(express.json());`:
     ```js
     app.use('/api/v1', createApiV1Router());
     ```
4. **`ndsr-app/api/.dockerignore` и корневой `.gitignore`** — дописать `api_tokens.json*`.
5. **Проверка:**
   - `node --check` всех изменённых файлов.
   - Импорт `src/api/v1/router.js` и обоих обработчиков с `loadEnv.js`.
   - `git diff --stat NDSRv2`: только перечисленные файлы, без `node_modules`.
6. **Патч:**
   ```bash
   git add -A ndsr-app/api/src ndsr-app/api/scripts ndsr-app/api/server.js ndsr-app/api/.dockerignore .gitignore docs/api
   git diff --cached NDSRv2 > ~/Desktop/NDSR_JS/NDSRv2-api-v1.patch
   ```
   На чистой NDSRv2 проверить `git apply --check`.
7. **Стенд.** Задать `API_TOKENS_PATH` в env бэкенда, указав каталог состояния стенда. Собрать и пересоздать бэкенд по порядку выкатки этого стенда. Токен создаётся так же: `docker exec … node scripts/api-token.mjs create …`.

Другие ветки, производные от `feature/portal-auth`, получают API обычным merge.
