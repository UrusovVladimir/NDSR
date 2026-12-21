# Nginx Proxy Manager (NPM)

NPM — единственная дверь на стенд снаружи. Он слушает порты 80 и 443, держит HTTPS-сертификат и для каждого адреса решает, куда передать запрос. Перед этим он через Authentik проверяет, вошёл ли пользователь.

Версия: `jc21/nginx-proxy-manager:2.16.0` (задаётся `NPM_TAG` в `.env`).

## Из чего состоит

| Что | Где | Зачем |
|---|---|---|
| Контейнер `ndsr-npm` | `ndsr-deploy/edge/compose.yml` | сам NPM (nginx + админка + certbot) |
| Контейнер `ndsr-npm-init` | там же | перед стартом NPM копирует наши файлы nginx из репозитория в `state/npm/data/nginx/custom/` и завершается |
| `npm/custom/http_top.conf` | репозиторий | общие настройки уровня `http {}`: лимиты запросов, правила WebSocket, удаление cookie Authentik, подмена `Origin`/`Referer` для устройств |
| `npm/custom/ndsr/auth_server.conf` | репозиторий | часть forward auth уровня `server {}`: служебный путь `/outpost.goauthentik.io` и редирект на вход |
| `npm/custom/ndsr/auth_location.conf` | репозиторий | часть forward auth внутри `location {}`: «пускать, только если вошёл», адрес клиента, WebSocket, без cookie Authentik |
| `npm/custom/ndsr/auth_identity.conf` | репозиторий | только портал: кто вошёл (`X-authentik-username/groups/name/email/uid`) |
| `npm/custom/ndsr/device_location.conf` | репозиторий | только устройства: cookie устройства — лишь на его адрес (`proxy_cookie_domain`); редиректы прошивки `http://<имя>/…` → `https://<имя>:<порт>/…`; `Origin`/`Referer` в виде `http://<имя>`, которого ждёт прошивка |
| `npm/custom/ndsr/authentik_host.conf` | репозиторий | хост самого Authentik (`auth.<домен>`) |
| `scripts/npm-sync.mjs` | репозиторий | создаёт и обновляет хосты NPM и сертификат |
| `state/npm/` | только на хосте | база NPM, сертификаты, логи. Не в git |

> Почему файлы копирует `npm-init`, а не монтирование: NPM при старте делает `chown -R` по `/data` и `/etc/nginx/conf.d` и падает, если там смонтирован файл «только для чтения». Правьте файлы в репозитории. После правки перезапустите `npm-init` и перезагрузите nginx (см. «Частые операции»).

## Сети

NPM подключён к трём сетям Docker:

- `edge` (`EDGE_SUBNET`, по умолчанию 10.10.250.0/24, адрес NPM `NPM_EDGE_IP`) — до Authentik;
- **сеть портала** (`APP_NETWORK`) с фиксированным адресом `NPM_APP_IP` — до фронта и бэкенда. Бэкенд принимает запросы только с этого адреса;
- **сеть устройств** (`DEVICES_NETWORK`, адрес NPM `NPM_DEVICES_IP`) — до контейнеров роутеров по имени, например `KN-4210:4210`.

Адреса NPM во всех сетях фиксированные: по ним файрвол закрывает админку NPM (`:81`) от контейнеров ([deploy-196.md](deploy-196.md), шаг 9.1).

## Хосты

Хосты создаёт `npm-sync.mjs`. В админке NPM они видны как обычные Proxy Hosts, но **править их руками не нужно**: следующий запуск скрипта вернёт всё как было. Чтобы что-то изменить, правьте конфиг скрипта или сниппеты и запустите скрипт снова.

| Хост | Куда | Вход |
|---|---|---|
| `auth.<домен>` | `authentik-server:9000` | нет |
| `<домен>` (портал) | `/socket.io/`, `/api/` → бэкенд `:3000`; `/guacamole/` → бэкенд `:3006`; остальное → фронт `:80` | да |
| `<домен>/api/v1/` | REST API тестовых приложений → бэкенд `:3000` (`api_token_location.conf`, вход — токен, проверяет бэкенд; `docs/api/README.md`) | нет |
| `<slug>.<домен>` | веб устройства | да |
| `vnc-<slug>.<домен>` | noVNC устройства (`:6080` в контейнере) | да |

Почему API и сокеты идут **прямо в бэкенд**, мимо nginx фронта: бэкенд верит заголовкам с именем пользователя только от одного адреса, IP NPM. Будь между ними ещё и nginx фронта, доверять пришлось бы ему, а он видит и прямые запросы.

Как выглядит Advanced-конфиг хоста устройства (его генерирует скрипт):

```nginx
# ndsr-managed web 4210 NC-4210
set $ndsr_auth_url "https://auth.ndsr-stand.ru";
include /data/nginx/custom/ndsr/auth_server.conf;

location / {
    include /data/nginx/custom/ndsr/auth_location.conf;
    include /data/nginx/custom/ndsr/device_location.conf;
    set $ndsr_up "http://KN-4210:4210";
    proxy_pass $ndsr_up;
}
```

- Устройству не передаётся, кто вошёл, и не передаётся cookie сессии Authentik. Cookie, которые ставит прошивка, привязываются к адресу самого устройства, а не ко всему домену.
- **Настоящий IP клиента.** NPM в своём `nginx.conf` верит заголовку `X-Real-IP` от частных сетей (10/8, 172.16/12, 192.168/16), а инженеры приходят именно оттуда. Без защиты любой мог бы подставить «свой» IP и обойти блокировку перебора, лимиты и RDP-правило. Поэтому каждый наш хост на уровне server отключает это (`real_ip_header proxy_protocol;` — PROXY protocol не включён). Директива именно на уровне server: внутри `location` она не срабатывает.
- Первая строка `# ndsr-managed` — метка: скрипт трогает (обновляет и удаляет) только хосты с ней. Хосты, созданные руками, он не меняет.
- `proxy_pass` через переменную нужен затем, чтобы nginx не падал, если контейнера устройства сейчас нет. Имя резолвится на каждый запрос через DNS Docker. Если устройство выключено, будет `502` только на его адресе.

### Куда NPM ходит за устройством (`devices.mode`)

| Режим | Upstream | Когда |
|---|---|---|
| `container` | `<имя контейнера>:<порт из URL>`, noVNC — `<контейнер>:6080` | контейнер CFK есть в сети устройств |
| `url` | хост и порт из `URL`/`vncUrl` в devices.json (IP docker-хоста) | у устройства нет своего контейнера; dev |
| `auto` | `container`, если такой контейнер есть на хосте, иначе `url` | **на 196** |

Имя контейнера: `devices.overrides.<id>.container` → поле `container` в devices.json → `hwId`. На 196 у NC-4210 и NC-1121 контейнеры называются `KN-4210` и `KN-1121`, это задано в `stands/196/npm-sync.json`. Скрипт предупреждает, если контейнер не найден.

### Подключённое к роутеру устройство

Точка доступа, relay или роутер в режиме extender, подключённые к роутеру, живут в его LAN: их собственный контейнер до них больше не достаёт. Достаёт контейнер роутера — при подключении в нём ставится DNAT «порт = id устройства → `<IP устройства>:80`».

- В `http_top.conf` — `map $host $ndsr_dev_route` из файлов `/data/nginx/custom/ndsr-routes/*.map` (каталог `npm-init` не трогает).
- В хосте веба устройства (`npm-sync.mjs`) после `set $ndsr_up "<свой контейнер>"` — `if ($ndsr_dev_route) { set $ndsr_up $ndsr_dev_route; }`. В `if` только `set`, `proxy_pass` — переменная без URI, поэтому `if` безопасен; forward auth действует как обычно (проверено на dev: без входа `302` на Authentik, со входом — новый upstream).
- Файл маршрутов пишет бэкенд (`api/src/services/npmRouteService.js`): связка в `mws_links.json` + `extender_connect` к тому же роутеру → `kmb-420.ndsr-stand.ru "http://NC-1013:420";`. Запись — `docker exec ndsr-npm` (по SSH на docker-хост), затем `nginx -t` и `nginx -s reload`; не прошло — возвращается прежний файл. Срабатывает при изменении связок и режимов, при старте бэкенда и раз в минуту. Адрес для инженера не меняется.
- Включение в env бэкенда: `NPM_DEVICE_ROUTES=1` (нужен и `AUTH_DEVICE_WEB_URL` — из него берётся имя), `NPM_CONTAINER` (по умолчанию `ndsr-npm`), на dev — `NPM_ROUTES_EXEC=local`.
- Проверка: `docker exec ndsr-npm cat /data/nginx/custom/ndsr-routes/devices.map`, в логе бэкенда `🔀 NPM device routes: …`.
- noVNC (`vnc-<slug>`) не перенаправляется: это браузер в контейнере самого устройства.

## Скрипт `npm-sync.mjs`

```bash
cd ~/ndsr-edge
node scripts/npm-sync.mjs --config stands/196/npm-sync.json --env-file .env --dry-run   # показать план
node scripts/npm-sync.mjs --config stands/196/npm-sync.json --env-file .env             # применить
```

Что делает по порядку:

1. Входит в API NPM (`NPM_ADMIN_EMAIL` / `NPM_ADMIN_PASSWORD` из `.env`).
2. Находит или выпускает сертификат на `<домен>` и `*.<домен>`.
3. Создаёт недостающие хосты и обновляет изменившиеся. Удаляет свои хосты для устройств, которых больше нет в devices.json.
4. Проверяет, что NPM принял конфиг (`nginx -t`). Хост с ошибкой выводит с текстом ошибки, код выхода будет 1.

Скрипт можно запускать сколько угодно раз: если ничего не менялось, он напишет `0 created, 0 updated, ... unchanged`.

**Когда запускать:** после добавления или удаления устройства в devices.json, смены `hwId`, правки `npm-sync.json` или сниппетов.

Поля конфига (`stands/196/npm-sync.json`):

| Поле | Смысл |
|---|---|
| `npmUrl` | адрес API NPM с хоста (`http://127.0.0.1:81`) |
| `baseDomain` | домен портала. Портал на нём самом, Authentik на `auth.`, устройства на поддоменах |
| `publicPort` | порт HTTPS для браузера, если не 443 (только dev) |
| `upstreams.frontend/backend/guacamole` | куда проксировать портал (имена контейнеров в сети портала) |
| `devices.file` | путь к devices.json **на хосте** |
| `devices.mode`, `overrides`, `exclude` | см. выше. `exclude` — id устройств, для которых хосты не нужны |
| `certificate` | `letsencrypt-dns` (`dnsProvider`: `selectelv2` на 196 или `beget`), `custom` (свои файлы) или `id` (готовый сертификат в NPM) |
| `hsts` | включить HSTS (на проде — да) |

## Сертификат: Let's Encrypt через DNS Selectel

Сертификат wildcard (`ndsr-stand.ru` + `*.ndsr-stand.ru`) выпускается только проверкой через DNS (DNS-01). Certbot внутри NPM сам создаёт TXT-запись `_acme-challenge` через API DNS-хостинга Selectel, ждёт `propagationSeconds` и удаляет запись. Продлевает NPM тоже сам, за 30 дней до окончания.

Плагин NPM — `selectelv2` (пакет `certbot-dns-selectel-api-v2`), он работает с DNS-хостингом **v2**: зона на NS `a.ns.selectel.ru`…`d.ns.selectel.ru`. Плагин NPM ставит из PyPI при первом выпуске, поэтому стенду нужен доступ к `pypi.org`.

Что нужно:

1. В DNS-хостинге Selectel, в зоне `ndsr-stand.ru`, A-записи `@` и `*` → `172.16.80.196`. Адрес внутренний: снаружи по нему никто не попадёт, но публичная запись нужна, чтобы браузеры инженеров и Google видели имя.
2. Сервисный пользователь: панель Selectel → **Управление доступом → Сервисные пользователи**. Роль на DNS в проекте, где лежит зона. Это отдельная учётка только для certbot, не ваш вход в панель.
3. Записать в `.env`:

   | Переменная | Где взять |
   |---|---|
   | `SELECTEL_ACCOUNT_ID` | номер аккаунта (в панели справа вверху) |
   | `SELECTEL_PROJECT_NAME` | имя проекта, где лежит зона |
   | `SELECTEL_USERNAME`, `SELECTEL_PASSWORD` | сервисный пользователь |

4. Запустить `npm-sync.mjs`. Первый выпуск идёт 2–3 минуты.

Скрипт передаёт NPM эти значения в формате плагина (`dns_selectel_api_v2_*`). Значения с переводом строки он отклоняет: иначе в файл настроек certbot попала бы лишняя строка. Каждое значение скрипт берёт в кавычки. Certbot читает этот файл через configobj, и без кавычек `#` в пароле начинает комментарий: пароль обрезается, и Selectel отвечает 401. Пароль с `#`, `'`, `"` и `,` поэтому подходит как есть. В `.env` его тоже пишут без кавычек.

Другой DNS-провайдер: `certificate.dnsProvider` в `npm-sync.json`. Для `beget` нужны `BEGET_API_LOGIN` и `BEGET_API_PASSWORD`. Для любого другого плагина NPM готовый текст credentials кладётся в `NPM_DNS_CREDENTIALS`.

Если выпуск не прошёл, смотрите `state/npm/data/logs/letsencrypt.log` и `docker logs ndsr-npm`. Частые причины: в логе `POST /identity/v3/auth/tokens … 401` (неверные учётные данные; плагин при этом падает с `TypeError: sequence item 1: expected str instance, dict found` вместо понятного текста), у сервисного пользователя нет роли на DNS или указан не тот проект, зона не на DNS-хостинге v2, слишком маленький `propagationSeconds`.

## Админка NPM

Наружу она **не открыта**: порт 81 слушает только `127.0.0.1`. Зайти через SSH-туннель:

```bash
ssh -p 9678 -L 8181:127.0.0.1:81 v.urusov@172.16.80.196
# в браузере: http://localhost:8181  (логин NPM_ADMIN_EMAIL / NPM_ADMIN_PASSWORD)
```

В админке удобно смотреть логи хостов и состояние сертификата. Включите 2FA для учётки NPM (Profile → Two-factor). Учтите: скрипт `npm-sync` с включённой 2FA войти не сможет. Для него заведите в NPM отдельного пользователя без 2FA с правами на Proxy Hosts и Certificates и укажите его в `.env`.

## Свой хост за Authentik (не из `devices.json`)

`npm-sync.mjs` такие хосты не трогает (нет маркера `# ndsr-managed`) — их заводят вручную в админке NPM. Пример — сервер логов `log.ndsr-stand.ru` (caddy, вкладка Logs портала):

- **Details:** Forward Hostname/IP — адрес, по которому NPM достаёт сервис. Имя контейнера работает, только если контейнер в одной сети с NPM (`ndsr_edge` или сети проектов); в стандартной `bridge` имена не резолвятся (в логе хоста `could not be resolved` → `502`). Для контейнера в `bridge` с опубликованным портом — шлюз хоста `172.17.0.1` и этот порт.
- **SSL:** сертификат `*.ndsr-stand.ru`, Force SSL.
- **Advanced** (с `location /` NPM не генерирует свой — запрос идёт через Authentik):

```nginx
set $ndsr_auth_url "https://auth.ndsr-stand.ru:4343";
include /data/nginx/custom/ndsr/auth_server.conf;

location / {
    include /data/nginx/custom/ndsr/auth_location.conf;
    # только для встраивания во фрейм портала (вкладка Logs): caddy шлёт
    # frame-ancestors 'self' — заменяем на «только портал»
    proxy_hide_header Content-Security-Policy;
    proxy_hide_header X-Frame-Options;
    add_header Content-Security-Policy "frame-ancestors https://ndsr-stand.ru:4343" always;
    proxy_pass http://172.17.0.1:8080;
}
```

Без `auth_location.conf` хост открыт всем, кто знает адрес.

## Частые операции

```bash
cd ~/ndsr-edge
C="docker compose -p ndsr_edge --env-file .env"

# поменяли npm/custom/* в репозитории → разложить и перечитать nginx
$C up -d --force-recreate npm-init && docker exec ndsr-npm nginx -s reload

# добавили устройство в devices.json → создать для него хосты
node scripts/npm-sync.mjs --config stands/196/npm-sync.json --env-file .env

# логи конкретного хоста (номер — в админке NPM)
docker exec ndsr-npm tail -f /data/logs/proxy-host-2_error.log

# проверить конфиг nginx целиком
docker exec ndsr-npm nginx -t
```

## Диагностика

| Симптом | Причина и что делать |
|---|---|
| `500` на всех защищённых адресах | outpost недоступен или не узнал домен. `docker logs ndsr-authentik-server`; провайдер `ndsr-forward-auth` в режиме Forward auth (domain level), cookie domain = `NDSR_BASE_DOMAIN` |
| `502` на одном устройстве | контейнер устройства выключен или не в сети устройств; имя в `overrides` неверное |
| Бесконечный редирект на вход | cookie не ставится: домен браузера не совпадает с `NDSR_BASE_DOMAIN`, время на хосте сбито |
| `429 Too Many Requests` | сработал лимит из `http_top.conf`: 10 запросов/с (всплеск 40) на API входа Authentik `/api/v3/flows/executor/`, 50/с (всплеск 200) на остальное; статика Authentik `/static/` без лимита (админка грузит сотни файлов) |
| После правки сниппета ничего не поменялось | не перезапущен `npm-init` или не сделан `nginx -s reload` |
| Устройство уводит на `http://<имя>/netfriend` (без `:4343`), в браузере `ERR_SSL_UNRECOGNIZED_NAME_ALERT` | прошивка отвечает абсолютным редиректом на тот `Host`, что видит, по http. Его исправляет `proxy_redirect` в `device_location.conf` — проверьте, что сниппет разложен (`npm-init`) и подключён в хосте устройства |
| Вход на роутер не проходит, в логе хоста `POST /auth 403` | CSRF-проверка прошивки: ждёт `Origin: http://<имя>`. Причину видно в заголовке ответа устройства: `X-Detail: 0x18d1, invalid origin`. Подмену делают map `$ndsr_dev_origin`/`$ndsr_dev_referer` в `http_top.conf` и `device_location.conf`. Проверка с хоста: `docker exec ndsr-npm curl -s -D - -o /dev/null -H "Host: <имя>" -H "Origin: http://<имя>" -H "Content-Type: application/json" -d '{}' http://<контейнер>:<порт>/auth` — не должно быть `invalid origin` |
| В консоли браузера CORS-ошибки про `manifest.json` устройства | безвредно: браузер грузит manifest без cookie, и Authentik уводит его на вход. На работу не влияет |
