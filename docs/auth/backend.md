# Бэкенд: как он узнаёт пользователя

Код: `ndsr-app/api/src/auth/identity.js`, `ndsr-app/api/src/auth/users.js`. Подключение — в `server.js` и `src/socketHandler.js`.

## Два режима: `AUTH_MODE`

| | `ip` (по умолчанию) | `proxy` |
|---|---|---|
| Где | 77, 78, dev без NPM | 196 (за NPM + Authentik) |
| Пользователь (`userId`) | IP клиента | логин Authentik (`X-authentik-username`) |
| Имена | `users.json` по IP | приходят из Authentik, запоминаются в `auth_users.json` |
| Администратор | IP в `ADMIN_IPS` | член группы `AUTH_ADMIN_GROUP` (`ndsr-admins`) |
| Кто может подключиться | кто угодно | только запросы с IP NPM, где NPM подтвердил вход |
| CORS | `*` (как было) | выключен |
| Проверка Origin | нет | да (`AUTH_PUBLIC_URL`) |

Неизвестное значение `AUTH_MODE` останавливает бэкенд при старте: опечатка не должна молча открыть портал. В режиме `proxy` бэкенд не стартует без `AUTH_TRUSTED_PROXIES` и `AUTH_PUBLIC_URL`.

## Как определяется пользователь (`identify`)

На каждый HTTP-запрос к `/api/*` и на каждое подключение socket.io (в `io.use`, **до** регистрации обработчиков) вызывается `identify(headers, remoteAddress)`.

В режиме `proxy`:

1. Адрес TCP-соединения должен входить в `AUTH_TRUSTED_PROXIES` (IP или подсети через запятую). Иначе `401` / отказ сокету. Так отсекаются любые запросы мимо NPM: из другого контейнера, с хоста, через nginx фронта.
2. Заголовок `X-authentik-username` обязателен и проверяется регуляркой: буквы, цифры, `._@+-`, до 150 символов. NPM ставит его сам после проверки сессии, присланный браузером заголовок перезаписывается (`proxy_set_header`).
3. `X-authentik-groups` (через `|`) → `isAdmin`, если среди групп есть `AUTH_ADMIN_GROUP`.
4. `X-authentik-name`, `X-authentik-email` — для отображения. Node читает заголовки как latin1, а Authentik шлёт UTF-8, поэтому значения перекодируются: иначе кириллица в именах ломается.
5. `X-Real-IP` (ставит NPM = адрес браузера) → `remoteIp`. Нужен только для правила iptables, открывающего RDP к тестовой VM.

На сокете результат лежит в `socket.data.who`, а `setupEvents` раскладывает его по полям:

| Поле | Смысл | Где используется |
|---|---|---|
| `socket.userId` | id пользователя | брони (`bookedBy`), чат, VM (`attachedBy`), пароли устройств, LAN/WAN-цепочки, логи |
| `socket.remoteIp` | сетевой адрес браузера | только RDP-правило к VM: `requireRdpSource` в `services/vmService.js`, сохраняется в подключении как `rdpFrom` |
| `socket.isAdmin` | администратор портала | `services/adminService.js` |
| `socket.userName` | отображаемое имя | логи |

> Раньше всё это было одним `socket.clientIp`. Его переименовали в `socket.userId`. В режиме `ip` значения не изменились (это IP), поэтому 77 и 78 работают как раньше.

## Проверка Origin (CSRF и cross-site WebSocket)

Браузер приложит cookie сессии Authentik к запросу на портал и тогда, когда его инициирует чужой сайт. Чтобы такой сайт не управлял стендом от имени инженера, в режиме `proxy`:

- HTTP `/api/*` с заголовком `Origin`, который не совпадает с `AUTH_PUBLIC_URL` → `403`;
- socket.io: `allowRequest` отклоняет handshake и WebSocket с чужим `Origin`.

Если `Origin` нет, запрос пропускается: браузер не ставит его на обычные same-origin GET, а cross-site WebSocket и fetch всегда идут с `Origin`.

## Права администратора

`requireAdmin(socket)` — Bulk Power/Reset (как раньше).

`requireAdminWhenAuthenticated(socket)` — новое. В режиме `proxy` только администраторам доступны:
`device:add`, `device:remove`, `device:reloadConfigs`, `cron:toggle`. В режиме `ip` эти операции, как и раньше, доступны всем: без входа нельзя понять, кто их вызвал.

`user:add`, `user:remove`, `user:updateName`, `user:reload` в режиме `proxy` отклоняются всегда: пользователи заводятся в Authentik.

## Справочник пользователей (`auth/users.js`)

Портал показывает имена владельцев броней, авторов сообщений, загрузивших файлы. В режиме `proxy` каждый вошедший записывается в `AUTH_USERS_PATH` (по умолчанию `auth_users.json` рядом с `users.json`) как `{логин: {name, email, lastSeen}}`. Так имена видны и после рестарта бэкенда, пока владелец брони не заходил. Клиенту уходит `device:users` в формате `[{id, ip, name}]`, где `ip = id`. Старый фронт ищет пользователя по полю `ip`, исторически это и есть ключ пользователя.

## Перепроверка сокета

WebSocket открывается один раз, а дальше NPM его не проверяет. Поэтому в режиме `proxy` бэкенд через `AUTH_SOCKET_RECHECK_MIN` минут (по умолчанию 30, плюс случайная задержка до минуты) шлёт клиенту `auth:recheck` и закрывает сокет. Фронт переподключается, и подключение снова проходит NPM и Authentik. Пользователь, чью сессию завершили (выход, деактивация, удаление сессий в Authentik), теряет доступ не позже чем через это время. Группы outpost берёт из сессии, выданной при входе. Поэтому исключение из группы или снятие `ndsr-admins` без удаления сессий вступает в силу только при следующем входе.

## Новые события и эндпоинты

| Что | Описание |
|---|---|
| `GET /api/auth/me` | `{mode, userId, name, email, isAdmin, logoutUrl, accountUrl, deviceWebUrl, deviceVncUrl}`. Фронт проверяет им, жива ли сессия |
| событие `AUTH_INFO` | то же самое, сразу после подключения сокета |
| событие `auth:recheck` | «сейчас закрою сокет, переподключись» |
| событие `CLIENT_IP` | как раньше, но в нём `userId` (в режиме `proxy` это логин) |

## Переменные

| Переменная | Режим | Смысл |
|---|---|---|
| `AUTH_MODE` | — | `ip` или `proxy` |
| `AUTH_TRUSTED_PROXIES` | proxy | IP NPM в сети портала (`NPM_APP_IP`), можно подсети через запятую |
| `AUTH_PUBLIC_URL` | proxy | адрес портала, например `https://ndsr.example.com`. Для проверки Origin |
| `AUTH_ALLOWED_ORIGINS` | proxy | если адресов портала несколько (через запятую). Иначе берётся `AUTH_PUBLIC_URL` |
| `AUTH_ADMIN_GROUP` | proxy | группа администраторов портала (`ndsr-admins`) |
| `AUTH_ACCOUNT_URL` | proxy | личный кабинет Authentik (`https://auth.<домен>/if/user/`) для меню пользователя |
| `AUTH_DEVICE_WEB_URL`, `AUTH_DEVICE_VNC_URL` | proxy | шаблоны адресов устройств через NPM: `https://{slug}.<домен>`, `https://vnc-{slug}.<домен>` |
| `AUTH_USERS_PATH` | proxy | файл справочника пользователей |
| `AUTH_SOCKET_RECHECK_MIN` | proxy | период перепроверки сокета, минут |
| `ADMIN_IPS`, `TRUST_PROXY_HEADERS` | ip | как раньше. В режиме `proxy` не используются |

## Переход стенда на `proxy`: что станет с данными

В режиме `ip` брони (`bookedBy`), VM (`attachedBy`), связки LAN→WAN (`owner`) и файлы (`uploadedBy`) записаны на IP. После переключения пользователь — логин, и без переноса всё это станет «чужим». Перенос делает `ndsr-deploy/edge/scripts/migrate-user-ids.mjs` по таблице «IP → логин» при остановленном бэкенде ([deploy-196.md](deploy-196.md), шаг 5.3). Запись, IP которой нет в таблице, останется на IP: бронь снимет админ или она истечёт сама.

- **RDP к VM** открыт на IP браузера, а не на логин. Поэтому в подключении VM адрес хранится отдельно в `rdpFrom`, по нему бэкенд восстанавливает правило iptables после рестарта. У подключений, сделанных до этого изменения, `rdpFrom` нет, и берётся `attachedBy` (тогда это и был IP). Если IP не найден, в логе будет `no client IP for RDP`: VM нужно переподключить.
- `users.json` в режиме `proxy` не используется, но и не удаляется: на него можно вернуться через `AUTH_MODE=ip`.
