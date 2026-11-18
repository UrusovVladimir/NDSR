# Выкатка входа на 172.16.80.196

Стенд: `ssh -p 9678 v.urusov@172.16.80.196` (US10DockerNDW4). Портал: compose-проект `ndsr_project`, `~/ndsr-app.yml`, сеть портала `10.10.22.0/24`, устройства — в сети `vurusov_default` (`10.10.21.0/24`).

Каждый шаг меняет прод. Выполнять по порядку, после каждого — проверка. Простой портала будет около минуты между шагами 5 и 6: фронт отдаёт порт 80, NPM его занимает.

## 0. Подготовка (без изменений на стенде)

Домен стенда — `ndsr-stand.ru`, зарегистрирован в Selectel, NS `a–d.ns.selectel.ru` (DNS-хостинг v2). Он целиком отдан под портал:

| Адрес | Что |
|---|---|
| `https://ndsr-stand.ru:4343` | портал |
| `https://auth.ndsr-stand.ru:4343` | вход (Authentik) |
| `https://nc-4210.ndsr-stand.ru:4343`, `https://vnc-nc-4210.ndsr-stand.ru:4343` | веб и noVNC устройства (`slug` = `hwId` в нижнем регистре) |

1. **DNS.** Панель Selectel → DNS-хостинг → зона `ndsr-stand.ru`:
   - `A @` → `172.16.80.196`
   - `A *` → `172.16.80.196`

   Проверка с машины инженера (через VPN): `nslookup nc-4210.ndsr-stand.ru` → `172.16.80.196`. Если корпоративный DNS не отдаёт публичное имя с частным адресом (защита от DNS rebinding), ему нужно разрешить это для `ndsr-stand.ru`.
2. **Сервисный пользователь Selectel** для выпуска сертификата: Управление доступом → Сервисные пользователи → добавить, роль на DNS в проекте, где лежит зона. Нужны 4 значения: номер аккаунта, имя проекта, логин и пароль пользователя (шаг 3).
3. **Ключи Google/Yandex** — по желанию, можно позже ([authentik.md](authentik.md)).
4. **Код:** ветка `feature/portal-auth` закоммичена и запушена.

## 1. Бэкапы

```bash
TS=$(date +%Y%m%d-%H%M%S)
cp ~/ndsr-app.yml ~/ndsr-app.yml.bak-$TS
cp ~/ndsr-app-backend.env ~/ndsr-app-backend.env.bak-$TS
tar czf ~/ndsr-state.bak-$TS.tgz -C ~ ndsr-state
sudo iptables-save > ~/iptables.bak-$TS
```

## 2. Код и образы портала

`~/NDSR` на стенде — не git-репозиторий: код привозится архивом с машины разработчика.

```bash
# на машине разработчика, в корне репозитория
git archive feature/portal-auth ndsr-app ndsr-deploy/edge | ssh -p 9678 v.urusov@172.16.80.196 'tar x -C ~/NDSR'
```

```bash
# на стенде
cd ~/NDSR/ndsr-app
# во фронте ~/NDSR/ndsr-app/.env (не в git, архив его не трогает) пустые
# VITE_WS_HOST / VITE_API_URL / VITE_GUAC_WS_URL — так и надо
docker build --network host -t ndsr-frontend:2026-11-auth -f ../../Dockerfile_frontend.new .
docker build --network host -t ndsr-backend:2026-11-auth  -f ../../Dockerfile_backend.new api
```

Старые образы `:2026-10` остаются: на них делается откат.

## 3. Входной узел: файлы и `.env`

```bash
mkdir -p ~/ndsr-edge && cp -r ~/NDSR/ndsr-deploy/edge/. ~/ndsr-edge/
cd ~/ndsr-edge
cp stands/196/edge.env.example .env && chmod 600 .env
# домен ndsr-stand.ru уже прописан. Заполнить CHANGE_ME:
#   openssl rand -base64 36 | tr -d '/+='     → PG_PASS
#   openssl rand -base64 60 | tr -d '/+=\n'   → AUTHENTIK_SECRET_KEY
#   openssl rand -base64 24 | tr -d '/+='     → NPM_ADMIN_PASSWORD, AUTHENTIK_BOOTSTRAP_PASSWORD
#   NPM_ADMIN_EMAIL, AUTHENTIK_BOOTSTRAP_EMAIL — почта администратора
#   SELECTEL_* — сервисный пользователь из шага 0
```

Пароли сохранить в менеджер паролей команды. `.env` в git не попадает.

## 4. Authentik

```bash
cd ~/ndsr-edge
docker compose -p ndsr_edge --env-file .env up -d authentik-db authentik-server authentik-worker
docker compose -p ndsr_edge --env-file .env ps        # server и worker → (healthy), 1–2 мин
docker exec ndsr-authentik-worker ak apply_blueprint ndsr/ndsr.yaml   # без ошибок
# На чистой установке первая попытка может дать «Blueprint invalid … configuration_stages
# Invalid pk "None"»: worker применяет наш blueprint раньше встроенного
# default-authenticator-webauthn-setup. Подождать минуту и повторить команду.
# пользователи не меняют себе имя/почту/логин (имя видно в бронях и чате)
docker exec ndsr-authentik-worker ak shell -c "
from authentik.tenants.models import Tenant
t = Tenant.objects.get(schema_name='public')
t.default_user_change_name = t.default_user_change_email = t.default_user_change_username = False
t.save()"
```

## 5. Портал в режиме `proxy`

1. В `~/ndsr-app-backend.env` дописать строки из `stands/196/backend-auth.env.example` (домен там уже `ndsr-stand.ru`).
2. Заменить `~/ndsr-app.yml` на `stands/196/ndsr-app.yml`. Отличие одно: у фронта убран `ports: 80:80`. Сверить: `diff ~/ndsr-app.yml.bak-$TS ~/ndsr-edge/stands/196/ndsr-app.yml`. В этом файле поменять теги образов на `:2026-11-auth`.
3. Перенести брони на логины. В режиме `ip` брони, подключённые VM, связки LAN→WAN и файлы записаны на IP пользователя, а в режиме `proxy` пользователь — это логин Authentik. Без переноса все текущие брони станут «чужими», снять их сможет только админ. Таблицу «IP → логин» можно подготовить заранее, на шаге 0. Логины должны совпасть с теми, что будут заведены на шаге 7.

```bash
cd ~/ndsr-edge
# заготовка: все IP из users.json и из брони; значение "?Имя" — подсказка
node scripts/migrate-user-ids.mjs --state-dir ~/ndsr-state --template > ~/ip-map.json
# вписать логины: "10.150.17.2": "d.smirnov". Кого оставить на IP — не трогать ("?…")
docker stop ndsr-app-back            # иначе бэкенд перезапишет файлы своим состоянием
node scripts/migrate-user-ids.mjs --state-dir ~/ndsr-state --map ~/ip-map.json           # план
node scripts/migrate-user-ids.mjs --state-dir ~/ndsr-state --map ~/ip-map.json --apply   # бэкапы *.bak-ip-*
```

   Скрипт меняет `bookedBy` (`bookings.json`), `attachedBy` (`vm_attachments.json`, прежний IP сохраняется в `rdpFrom`, по нему открыт RDP), `owner` (`lan_wan_links.json`), `uploadedBy` (`uploads_meta.json`). Чат хранится в памяти и после рестарта пустой. Если в `ndsr-app-backend.env` пути `*_PATH` указывают не в `/app/state`, сначала проверьте, где лежат файлы.
4. Перезапустить портал:

```bash
cp ~/ndsr-edge/stands/196/ndsr-app.yml ~/ndsr-app.yml   # после правки тегов
docker compose -p ndsr_project -f ~/ndsr-app.yml --env-file ~/VARS-APP.env up -d --no-deps backend frontend
docker logs ndsr-app-back 2>&1 | grep "Auth mode"   # 🔐 Auth mode: proxy (trusted proxies: 10.10.22.240, …)
```

С этого момента портал по `http://172.16.80.196` недоступен до шага 6.

## 6. NPM, сертификат, хосты

```bash
cd ~/ndsr-edge
docker compose -p ndsr_edge --env-file .env up -d
node scripts/npm-sync.mjs --config stands/196/npm-sync.json --env-file .env --dry-run
node scripts/npm-sync.mjs --config stands/196/npm-sync.json --env-file .env
```

- Выпуск сертификата идёт 2–3 минуты: при первом выпуске NPM ещё ставит плагин certbot для Selectel из PyPI. При ошибке смотреть `state/npm/data/logs/letsencrypt.log`.
- В выводе `--dry-run` проверить, куда идёт каждое устройство (`container` или `url`) и нет ли предупреждений «container not found».

## 7. Первый администратор

1. `https://auth.ndsr-stand.ru:4343/if/admin/` → войти как `akadmin` / `AUTHENTIK_BOOTSTRAP_PASSWORD`. Authentik сразу попросит завести второй фактор.
2. Завести свою учётку (Directory → Users), добавить в `ndsr-admins` и в `authentik Admins`. Войти под ней.
3. `akadmin` деактивировать: Users → akadmin → Deactivate. Это встроенная учётка с известным именем.
4. Завести остальных сотрудников в `ndsr-users`.

## 8. Проверка

- `https://ndsr-stand.ru:4343` → страница входа → вход → портал. В шапке ваше имя, у админа видны Device Management и Bulk Power.
- Забронировать устройство → Open Device Interface открывается на `https://<slug>.ndsr-stand.ru:4343`, VNC — на `https://vnc-<slug>.ndsr-stand.ru:4343`.
- В другом браузере без входа любой из этих адресов уводит на вход.
- `curl -sI http://172.16.80.196:4210` из VPN по-прежнему отвечает: это закрывается в шаге 9.

## 9. Закрыть обходные пути ⚠️

### 9.1 Админка NPM изнутри Docker

Наружу порт 81 опубликован только на `127.0.0.1`, но внутри контейнера NPM слушает его на всех своих адресах. Значит, из контейнера устройства (у пользователей там консоль) админка NPM доступна. Кто подберёт пароль NPM, может снять защиту с хостов. Закрываем доступ к `:81` NPM со всех его адресов в сетях Docker. Доступ с хоста через `127.0.0.1:81` при этом остаётся:

```bash
sudo iptables -I DOCKER-USER 1 -p tcp --dport 81 -d 10.10.22.240,10.10.21.240,10.10.250.10 -j DROP
```

Адреса — `NPM_APP_IP`, `NPM_DEVICES_IP`, `NPM_EDGE_IP` из `.env`. Проверка: `docker exec KN-1012 curl -m5 http://10.10.21.240:81` → timeout; `curl http://127.0.0.1:81/api/` на хосте → ответ. Пароль NPM в любом случае длинный, а 2FA для учётки NPM включена ([npm.md](npm.md)).

### 9.2 Прямой доступ к устройствам

Пока порты устройств (веб 4210, 1121, 1012, 1013, 420; noVNC 6901–6905) открыты наружу, вход можно обойти, зайдя на `172.16.80.196:<порт>` напрямую. Пароль noVNC (`password`) не защищает. Закрываем новые подключения **снаружи** (интерфейсы `internet` и `internet2`) к контейнерам устройств, кроме SSH (вход только по ключу):

```bash
for IF in internet internet2; do
  sudo iptables -I DOCKER-USER 1 -i $IF -d 10.10.21.0/24 -p tcp -m conntrack --ctstate NEW ! --dport 22 -j DROP
done
sudo iptables -S DOCKER-USER
```

- Бэкенд, NPM и сами контейнеры ходят к устройствам изнутри хоста, их это не затрагивает. Правило срабатывает только на пакетах, пришедших с `internet`/`internet2`. Трафик между контейнерами одного хоста (в том числе на опубликованный порт `172.16.80.196:<порт>`) входит через мосты Docker и проходит, как раньше. Поэтому уже стоящее правило `-d 10.10.21.4 -j ACCEPT` (доступ к KN-1012 из контейнера на этом же хосте) продолжает работать: новые правила стоят выше, но его трафик не задевают.
- RDP к тестовым VM идёт не в эту сеть, его тоже не затрагивает.
- Проверка: из VPN `curl -m5 http://172.16.80.196:4210` → timeout, через портал веб открывается.
- Сделать постоянным: добавить правила в `/etc/iptables/rules.v4` (там же, где остальные) или `sudo netfilter-persistent save`, если правила стенда хранятся так. Перед сохранением сверить с `~/iptables.bak-$TS`, чтобы не записать лишнего.

## Смена домена

Код портала, NPM-скрипта и blueprint от домена не зависят: домен прописан только в конфигах. Учётки, группы и TOTP хранятся в базе Authentik и при смене домена сохраняются. Сессии сбрасываются (cookie привязана к домену), все входят заново. Ключи WebAuthn/passkey привязаны к домену, их пользователям придётся завести заново.

### Требование к новому имени

Порталу нужна **своя зона с wildcard**: `<домен>` + `*.<домен>`. Под ней живут `auth.`, `<slug>.` и `vnc-<slug>.`, и на весь `<домен>` ставится cookie сессии Authentik (`forward_domain`).

- Подходит отдельный поддомен, например `ndsr.tbd9.xyz` → `auth.ndsr.tbd9.xyz`, `nc-4210.ndsr.tbd9.xyz`.
- Не подходит «плоская» схема в общей зоне (`ndsr.tbd9.xyz`, `ndsr-auth.tbd9.xyz`, …). Cookie сессии тогда пришлось бы ставить на весь `tbd9.xyz`, и браузер отдавал бы её всем чужим сервисам этой зоны.
- Сертификат `*.tbd9.xyz` **не покрывает** `*.ndsr.tbd9.xyz`: wildcard действует на один уровень. На `ndsr.tbd9.xyz` + `*.ndsr.tbd9.xyz` нужен отдельный сертификат. Его выпуск требует DNS-challenge, то есть API DNS-хостинга зоны `tbd9.xyz`.

Ниже `NEW` = новый домен (например, `ndsr.tbd9.xyz`), `OLD` = `ndsr-stand.ru`.

### Вариант 1. Внешний NPM на 443 перед нашим (основной)

Схема: браузер → `https://NEW` (внешний NPM, :443, его сертификат) → `https://172.16.80.196:4343` (наш NPM: forward auth, маршрутизация по `Host`) → Authentik / портал / устройства.

**1. DNS** (у владельца зоны `tbd9.xyz`): `A ndsr` и `A *.ndsr` → публичный IP внешнего NPM. Проверка: `dig +short NEW A`, `dig +short auth.NEW A`, `dig +short test123.NEW A`. Все три должны вернуть один IP.

**2. Сертификат на внешнем NPM** для `NEW` и `*.NEW` (Let's Encrypt DNS-challenge в зоне `tbd9.xyz`).

**3. Хосты на внешнем NPM.** Два хоста, оба на наш NPM по **https**:

```json
"ndsr.tbd9.xyz": {
    "location": "tb",
    "redirectHttp": true,
    "proxyHttps": "https://172.16.80.196:4343",
    "ssl": "use:ndsr.tbd9.xyz"
},
"*.ndsr.tbd9.xyz": {
    "location": "tb",
    "redirectHttp": true,
    "proxyHttps": "https://172.16.80.196:4343",
    "ssl": "use:ndsr.tbd9.xyz"
}
```

Требования к этим хостам. Названия ключей зависят от вашего формата, по сути нужно следующее:
- **Upstream по `https://`, не `http://`.** Наш NPM на всех хостах форсирует HTTPS: если прийти к нему по `http`, он ответит редиректом на тот же адрес, и получится бесконечный цикл. Проверку сертификата upstream внешний NPM по умолчанию не делает, поэтому наш сертификат на внутреннем участке может быть любым (см. п. 5).
- **Websocket включён** (Allow Websocket Support): на нём работают Socket.IO портала, noVNC и Guacamole.
- **`Host` передаётся как есть.** NPM делает это по умолчанию. По `Host` наш NPM решает, куда отправить запрос: портал, auth или устройство.
- **Wildcard-хост `*.NEW`** закрывает сразу все устройства. Новые устройства на внешнем NPM добавлять не нужно.

Проверка с хоста внешнего NPM, что сеть пропускает: `curl -skI https://172.16.80.196:4343 -H 'Host: NEW'` → `302` на `https://auth.NEW/...` (после шага 4 на 196).

**4. Конфиги на 196** (бэкапы, как в шаге 1):

| Файл | Было | Стало |
|---|---|---|
| `~/ndsr-edge/.env` | `NDSR_BASE_DOMAIN=OLD`<br>`NDSR_PORTAL_URL=https://OLD:4343`<br>`NDSR_AUTH_URL=https://auth.OLD:4343` | `NDSR_BASE_DOMAIN=NEW`<br>`NDSR_PORTAL_URL=https://NEW`<br>`NDSR_AUTH_URL=https://auth.NEW` |
| `~/ndsr-edge/stands/196/npm-sync.json` | `"baseDomain": "OLD"`, `"publicPort": 4343` | `"baseDomain": "NEW"`, `"publicPort": 443` |
| `~/ndsr-app-backend.env` | `AUTH_PUBLIC_URL=https://OLD:4343`<br>`AUTH_ACCOUNT_URL=https://auth.OLD:4343/if/user/`<br>`AUTH_DEVICE_WEB_URL=https://{slug}.OLD:4343`<br>`AUTH_DEVICE_VNC_URL=https://vnc-{slug}.OLD:4343` | те же адреса с `NEW` и **без** `:4343` |

`publicPort` — порт, который видит браузер, а не порт нашего NPM. Из него скрипт строит адрес редиректа на вход. После переезда браузер ходит на внешний NPM, на 443. URL в `.env` и в бэкенде тоже без порта по той же причине.

**5. Сертификат нашего NPM.** В `npm-sync.json` → `certificate` выбрать одно из трёх:
- `letsencrypt-dns` с плагином DNS-хостинга зоны `tbd9.xyz`, если к ней дадут API. Для Selectel это `selectelv2` и учётные данные `SELECTEL_*` в `.env`. Для другого провайдера — его плагин и `NPM_DNS_CREDENTIALS` ([npm.md](npm.md)).
- `custom`: копия сертификата с внешнего NPM (`certFile`/`keyFile`). Его придётся перезаливать раз в 90 дней (`--upload-cert`), но если забыть, работа не сломается, потому что внешний NPM сертификат upstream не проверяет.
- `id` старого сертификата `OLD`. Сработает по той же причине, но имя в сертификате не совпадёт с `NEW`. Годится только на переходный период.

**6. Реальный IP клиента.** Без этого Authentik (журнал входов, ограничение числа попыток) и бэкенд видят все запросы с IP внешнего NPM. Наш NPM должен доверять `X-Forwarded-For` от внешнего:

```bash
# <EXT_NPM_IP> — адрес, с которого внешний NPM приходит на 196
cat > ~/ndsr-edge/state/npm/data/nginx/custom/http.conf <<'EOF'
set_real_ip_from <EXT_NPM_IP>;
real_ip_header X-Forwarded-For;
real_ip_recursive on;
EOF
docker exec ndsr-npm nginx -t && docker exec ndsr-npm nginx -s reload
```

Authentik доверяет `X-Forwarded-For` только от нашего NPM (`AUTHENTIK_LISTEN__TRUSTED_PROXY_CIDRS` = `EDGE_SUBNET`), бэкенд — тоже только от него (`AUTH_TRUSTED_PROXIES`). Эти настройки не меняются.

**7. Применить:**

```bash
cd ~/ndsr-edge
docker compose -p ndsr_edge --env-file .env up -d                   # Authentik получит новые NDSR_*
docker exec ndsr-authentik-worker ak apply_blueprint ndsr/ndsr.yaml # cookie_domain, external_host, launch URL
node scripts/npm-sync.mjs --config stands/196/npm-sync.json --env-file .env --dry-run
node scripts/npm-sync.mjs --config stands/196/npm-sync.json --env-file .env
docker compose -p ndsr_project -f ~/ndsr-app.yml --env-file ~/VARS-APP.env up -d --no-deps --force-recreate backend
docker logs ndsr-app-back 2>&1 | grep "Auth mode"
```

- npm-sync создаст хосты `NEW`, `auth.NEW`, `<slug>.NEW`, `vnc-<slug>.NEW` и **сам удалит** свои хосты `*.OLD`: он удаляет всё со своей меткой `# ndsr-managed`, чего нет в текущей конфигурации. В выводе `--dry-run` это строки `🗑️ delete …OLD`. Переключение получается одномоментным: старый адрес перестаёт работать сразу. Сертификат `OLD` остаётся в NPM, его можно удалить вручную (SSH-туннель на `:81`).
- Проверка, что Authentik принял новый домен:
  ```bash
  docker exec -i ndsr-authentik-server ak shell <<'EOF'
  from authentik.providers.proxy.models import ProxyProvider
  p = ProxyProvider.objects.get(name="ndsr-forward-auth"); print(p.mode, p.cookie_domain, p.external_host)
  EOF
  ```
  Ожидается: `forward_domain NEW https://auth.NEW`.

**8. Проверка:** шаг 8 выше, с адресами `https://NEW`, `https://<slug>.NEW`. Дополнительно:
- Authentik → Events → Logs: у входа указан реальный IP пользователя, а не `<EXT_NPM_IP>`.
- VNC и чат портала работают. Если не работают, на внешнем NPM не включён websocket.

**9. Закрыть старый вход.** Когда всё работает:
- на Huawei удалить NAT `NDSR_HTTPS` (213.171.53.53:4343) и его security policy;
- на 196 пускать на `:4343` извне только внешний NPM. ⚠️ Правило меняет прод:
  ```bash
  for IF in internet internet2; do
    sudo iptables -I DOCKER-USER 1 -i $IF -p tcp -m conntrack --ctstate NEW --ctorigdstport 4343 ! -s <EXT_NPM_IP> -j DROP
  done
  ```
  Пока сотрудники в офисе или VPN заходят напрямую на `172.16.80.196:4343`, это правило ставить нельзя, иначе оно их отрежет. Сначала все переходят на `https://NEW`.
- в зоне `OLD` удалить записи `@` и `*` (или оставить на время переходного периода);
- Google/Yandex SSO, если уже подключены: в их консолях заменить redirect URI на `https://auth.NEW/source/oauth/callback/<google|yandex>/`.

### Вариант 2. Наш NPM сам смотрит наружу (как сейчас с `OLD`)

Подходит, если DNS нового домена можно направить прямо на 213.171.53.53. Тогда шаги 2, 3, 6 и 9 из варианта 1 не нужны. Остаётся:
- DNS: `A @` и `A *` новой зоны → 213.171.53.53;
- сертификат через `letsencrypt-dns` с API DNS-хостинга новой зоны;
- конфиги из п. 4, но с портом `:4343` в URL и `"publicPort": 4343`;
- применение (п. 7) и проверка.

### Откат смены домена

Вернуть три файла из бэкапов и повторить п. 7. npm-sync пересоздаст хосты `*.OLD` и удалит `*.NEW`. Сертификат `OLD` при этом подхватится существующий, если его не удаляли. Пользователям придётся войти заново.

## Откат

```bash
cd ~/ndsr-edge && docker compose -p ndsr_edge --env-file .env stop npm        # освободить :80
cp ~/ndsr-app.yml.bak-<TS> ~/ndsr-app.yml
cp ~/ndsr-app-backend.env.bak-<TS> ~/ndsr-app-backend.env
# брони обратно на IP (бэкенд остановлен): последние бэкапы скрипта миграции
docker stop ndsr-app-back
for F in ~/ndsr-state/*.bak-ip-*; do echo "$F"; done   # выбрать метку времени <STAMP>
for F in ~/ndsr-state/*.bak-ip-<STAMP>; do cp "$F" "${F%.bak-ip-*}"; done
docker compose -p ndsr_project -f ~/ndsr-app.yml --env-file ~/VARS-APP.env up -d --no-deps backend frontend
# правила шага 9, если ставили:
for IF in internet internet2; do sudo iptables -D DOCKER-USER -i $IF -d 10.10.21.0/24 -p tcp -m conntrack --ctstate NEW ! --dport 22 -j DROP; done
sudo iptables -D DOCKER-USER -p tcp --dport 81 -d 10.10.22.240,10.10.21.240,10.10.250.10 -j DROP
```

Authentik и NPM можно оставить остановленными: их данные лежат в `~/ndsr-edge/state` и пригодятся при следующей попытке.

## Обслуживание

| Задача | Команда / где |
|---|---|
| Добавили устройство | правка devices.json → `node scripts/npm-sync.mjs --config stands/196/npm-sync.json --env-file .env` |
| Новый сотрудник | Authentik → Users → New → группа `ndsr-users` ([authentik.md](authentik.md)) |
| Бэкап Authentik | `docker exec ndsr-authentik-db pg_dump -U authentik authentik \| gzip > …` |
| Сертификат | продлевается NPM сам. Статус — в админке NPM (SSH-туннель на `:81`, [npm.md](npm.md)) |
| Логи входа и отказов | Authentik → Events → Logs; бэкенд — строки `🔐` в `~/ndsr-logs/backend.log` |
