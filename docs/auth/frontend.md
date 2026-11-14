# Фронтенд: что поменялось

Права фронт не проверяет: это делает бэкенд. Фронт только показывает или прячет элементы и ведёт себя правильно, когда сессия кончилась.

## Кто вошёл

- `src/socket.js` слушает событие `AUTH_INFO` прямо при создании сокета. Событие приходит сразу после подключения, раньше, чем смонтируются компоненты. Данные лежат в `state.authInfo`.
- `src/stores/useAuthStore.js` — обёртка над ним: `info`, `isProxy` (вход через Authentik), `displayName`, `logout()`.
- id текущего пользователя по-прежнему приходит в событии `CLIENT_IP` → `deviceStore.currentUserId`. Все сравнения «моя бронь» (`bookedBy === currentUserId`) работают без изменений.
- Имена: `deviceStore.getUserName(id)` ищет пользователя по `user.id`, а у старого бэкенда — по `user.ip`.
- Везде, где пользователь находится по id (брони, «Booked by», чат, онлайн-список, упоминания), сравнение идёт по `user.id ?? user.ip`. В режиме `proxy` бэкенд дублирует логин в поле `ip`, поэтому старый код тоже не ломается.
- Чат: рядом с именем серым показывается id (IP или логин), но только если он отличается от имени. Поля сообщений `clientIp`/`targetIp` называются по-старому, но в них id пользователя.

## Шапка

В режиме `proxy` справа появляется кнопка с именем пользователя. Меню:

- **Account, password & 2FA** — личный кабинет Authentik (`AUTH_ACCOUNT_URL`): сменить пароль, завести второй фактор, привязать Google или Yandex;
- **Sign out** — выход на всём домене (`/outpost.goauthentik.io/sign_out`).

Кнопку cron в режиме `proxy` видит только администратор.

## Боковое меню

В режиме `proxy`:

- **Device Management** (Reload Configs, Add/Remove Device) — только администраторам. Остальные видят «Device management is available to administrators»;
- **Add User / Reload Users** скрыты: пользователи заводятся в Authentik.

В режиме `ip` всё как раньше.

## Веб и VNC устройства

`src/utils/publicUrls.js`: `deviceWebUrl(device, authInfo)`, `deviceVncUrl(device, authInfo)`.

- Если бэкенд прислал шаблоны (`AUTH_DEVICE_WEB_URL`, `AUTH_DEVICE_VNC_URL`), адрес строится как `https://kn-4210.<домен>` + путь и параметры из `device.URL` / `device.vncUrl`, например `/vnc.html?autoconnect=1`.
- Если шаблонов нет, используется `device.URL` / `device.vncUrl`, как раньше.
- `deviceSlug()` должен совпадать с одноимённой функцией в `ndsr-deploy/edge/scripts/npm-sync.mjs`: иначе адреса в портале и хосты в NPM разойдутся.

Используется в `DeviceActions.vue`, `BookedDevicesTable.vue` (кнопки, копирование VNC URL, сводка устройства) и `PrimeDeviceModal.vue`.

## Сессия кончилась

Когда сессия Authentik истекла, NPM отвечает на запросы сокета редиректом на страницу входа, и socket.io видит только «ошибку подключения». Поэтому `socket.js`:

1. На `connect_error` и на `auth:recheck` (не чаще раза в 10 с) делает `fetch('/api/auth/me', {redirect: 'manual'})`.
2. Если в ответ пришёл редирект (`opaqueredirect`) или `401`, перезагружает страницу. NPM уведёт на вход, после входа пользователь вернётся на портал.
3. Если пришёл `200`, сессия жива: просто переподключает сокет.

В режиме `ip` `/api/auth/me` всегда отвечает `200`, поведение прежнее.

## Сборка

Для стенда с NPM фронт собирается с пустыми `VITE_WS_HOST`, `VITE_API_URL`, `VITE_GUAC_WS_URL`. Тогда всё идёт на адрес страницы. Прямые адреса бэкенда вида `ws://…:3001` за NPM работать не будут: бэкенд примет запросы только от NPM.
