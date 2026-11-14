# Вход на машине разработчика (dev)

На dev поднимается та же связка, что на стенде: NPM + Authentik в Docker. Отличия:

- домен `ndsr.localhost`: браузеры и `curl` сами направляют `*.localhost` на `127.0.0.1`, DNS не нужен;
- порты `18080` (HTTP), `18443` (HTTPS), `18081` (админка NPM, только localhost). Порт 80 на машине может быть занят;
- сертификат от своего dev-CA (`dev/make-dev-cert.sh`);
- бэкенд запускается на хосте (`node server.js` на `:3001`), NPM ходит к нему на `172.17.0.1` (адрес хоста в `docker0`);
- фронт — собранный `dist` в контейнере `ndsr-dev-front`;
- устройства — режим `url`: NPM проксирует на адреса из devices.json, например `172.16.77.254:<порт>`.

> Dev-бэкенд по `.env` ходит к оборудованию стенда 77 (опрос статусов и т.п.). На dev не делайте разрушительных операций с устройствами.

## Первый запуск

```bash
cd ndsr-deploy/edge

# 1. сети, к которым подключается NPM (на стенде они уже есть)
docker network create --subnet 10.99.0.0/24 ndsr_dev_app
docker network create --subnet 10.99.1.0/24 ndsr_dev_devices

# 2. dev/.env — по образцу .env.example (dev-значения ниже), chmod 600
#    EDGE_STATE=./dev/state  APP_NETWORK=ndsr_dev_app  DEVICES_NETWORK=ndsr_dev_devices
#    NPM_APP_IP=10.99.0.250  NPM_HTTP_BIND=0.0.0.0:18080  NPM_HTTPS_BIND=0.0.0.0:18443
#    NPM_ADMIN_BIND=127.0.0.1:18081
#    NDSR_BASE_DOMAIN=ndsr.localhost
#    NDSR_PORTAL_URL=https://ndsr.localhost:18443  NDSR_AUTH_URL=https://auth.ndsr.localhost:18443
#    + сгенерированные секреты (PG_PASS, AUTHENTIK_SECRET_KEY, пароли)

# 3. сертификат (CA + *.ndsr.localhost)
dev/make-dev-cert.sh

# 4. фронт с адресами «как у страницы»
(cd ../../ndsr-app && VITE_WS_HOST= VITE_API_URL= VITE_GUAC_WS_URL= npx vite build)

# 5. контейнеры
docker compose -p ndsr_edge_dev -f compose.yml -f dev/compose.dev.yml --env-file dev/.env up -d

# 6. хосты NPM + сертификат
node scripts/npm-sync.mjs --config dev/npm-sync.json --env-file dev/.env

# 7. бэкенд в режиме proxy (из ndsr-app/api; .env не меняется — переменные поверх)
cd ../../ndsr-app/api
AUTH_MODE=proxy AUTH_TRUSTED_PROXIES=10.99.0.250 \
AUTH_PUBLIC_URL=https://ndsr.localhost:18443 \
AUTH_ACCOUNT_URL=https://auth.ndsr.localhost:18443/if/user/ \
AUTH_DEVICE_WEB_URL='https://{slug}.ndsr.localhost:18443' \
AUTH_DEVICE_VNC_URL='https://vnc-{slug}.ndsr.localhost:18443' \
node server.js
```

Чтобы браузер не ругался на сертификат, импортируйте `dev/state/certs/ndsr-dev-ca.crt` как доверенный центр сертификации: Chrome → Настройки → Безопасность → Управление сертификатами → Центры сертификации → Импорт. Делайте это **только на своей машине**: ключ CA лежит рядом.

Вход в админку Authentik: `https://auth.ndsr.localhost:18443/if/admin/`, пользователь `akadmin`, пароль `AUTHENTIK_BOOTSTRAP_PASSWORD` из `dev/.env`.

## Тестовые пользователи

Создать пользователей и задать им пароль:

```bash
docker exec ndsr-authentik-worker ak shell -c "
from authentik.core.models import User, Group
pw = 'ПАРОЛЬ'
for uname, groups in [('test-user', ['ndsr-users']), ('test-admin', ['ndsr-users', 'ndsr-admins']), ('test-nogroup', [])]:
    u, _ = User.objects.get_or_create(username=uname, defaults={'name': uname})
    u.set_password(pw); u.save(); u.groups.set(Group.objects.filter(name__in=groups))
"
```

## Автоматические проверки

`dev/e2e_login.py` проходит вход так же, как браузер: портал → Authentik → логин, пароль, TOTP → портал. Если у пользователя ещё нет TOTP, скрипт заводит его и сохраняет секрет в `dev/state/totp/`, чтобы входить и дальше.

```bash
cd ndsr-deploy/edge
P=файл-с-паролем

# вход; печатает ответ /api/auth/me
python3 dev/e2e_login.py --user test-user --password-file $P

# вход + проверки безопасности (подмена заголовков, обход NPM, чужой Origin, выход)
E2E_CHECKS=1 python3 dev/e2e_login.py --user test-user --password-file $P
E2E_CHECKS=1 E2E_DEVICE_HOST=kn-3812.ndsr.localhost:18443 python3 dev/e2e_login.py --user test-admin --password-file $P

# socket.io через NPM с cookie сессии
E2E_COOKIE_OUT=/tmp/c python3 dev/e2e_login.py --user test-user --password-file $P
NODE_EXTRA_CA_CERTS=dev/state/certs/ndsr-dev-ca.crt node dev/e2e_socket.mjs /tmp/c
```

Учтите:

- код TOTP нельзя использовать дважды. Между запусками для одного пользователя подождите следующие 30 секунд;
- проверка перебора (`--wrong-password` 5 раз) закрывает вход с вашего IP на `NDSR_LOCKOUT_SECONDS`. Снять: Админка → Events → Reputation scores → удалить.

Что проверено на dev (13.11.2026):

| Проверка | Результат |
|---|---|
| Без сессии портал, `/api`, `/socket.io`, роутер → редирект на вход | ✓ |
| Вход: пароль + обязательная настройка TOTP, затем вход с TOTP | ✓ |
| Бэкенд видит логин, имя (кириллица), группы; админ — `isAdmin: true` | ✓ |
| Подмена `X-authentik-username` через NPM — перезаписывается | ✓ |
| Прямой запрос в бэкенд мимо NPM с поддельными заголовками → 401 | ✓ |
| Чужой `Origin` на `/api` → 403, на socket.io → отказ | ✓ |
| socket.io через NPM: polling → WebSocket, `CLIENT_IP` = логин | ✓ |
| Не-админ: `device:reloadConfigs` отклонён; админ — выполнен | ✓ |
| Пользователь без группы — «нет доступа», в портал не попадает | ✓ |
| Cookie сессии Authentik не уходит в приложение и роутер; `X-Forwarded-For` не подделать | ✓ |
| Выход → следующий запрос снова уводит на вход | ✓ |
| 5 неверных паролей → вход с этого IP закрыт даже с верным паролем | ✓ |
| Бэкенд в режиме `ip` — как раньше | ✓ |
| Вход через Google / Yandex | не проверен (нужны ключи и публичный домен) |

## Остановить и убрать

```bash
docker compose -p ndsr_edge_dev -f compose.yml -f dev/compose.dev.yml --env-file dev/.env down
# всё состояние (базы, сертификаты, TOTP-секреты тестовых пользователей):
rm -rf dev/state
```
