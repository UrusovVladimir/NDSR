# Выкатка входа на 172.16.80.196

Стенд: `ssh -p 9678 v.urusov@172.16.80.196` (US10DockerNDW4). Портал: compose-проект `ndsr_project`, `~/ndsr-app.yml`, сеть портала `10.10.22.0/24`, устройства — в сети `vurusov_default` (`10.10.21.0/24`).

Каждый шаг меняет прод. Выполнять по порядку, после каждого — проверка. Простой портала будет около минуты между шагами 5 и 6: фронт отдаёт порт 80, NPM его занимает.

## 0. Подготовка (без изменений на стенде)

Домен стенда — `ndsr-stand.ru`, зарегистрирован в Selectel, NS `a–d.ns.selectel.ru` (DNS-хостинг v2). Он целиком отдан под портал:

| Адрес | Что |
|---|---|
| `https://ndsr-stand.ru` | портал |
| `https://auth.ndsr-stand.ru` | вход (Authentik) |
| `https://nc-4210.ndsr-stand.ru`, `https://vnc-nc-4210.ndsr-stand.ru` | веб и noVNC устройства (`slug` = `hwId` в нижнем регистре) |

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

1. `https://auth.ndsr-stand.ru/if/admin/` → войти как `akadmin` / `AUTHENTIK_BOOTSTRAP_PASSWORD`. Authentik сразу попросит завести второй фактор.
2. Завести свою учётку (Directory → Users), добавить в `ndsr-admins` и в `authentik Admins`. Войти под ней.
3. `akadmin` деактивировать: Users → akadmin → Deactivate. Это встроенная учётка с известным именем.
4. Завести остальных сотрудников в `ndsr-users`.

## 8. Проверка

- `https://ndsr-stand.ru` → страница входа → вход → портал. В шапке ваше имя, у админа видны Device Management и Bulk Power.
- Забронировать устройство → Open Device Interface открывается на `https://<slug>.ndsr-stand.ru`, VNC — на `https://vnc-<slug>.ndsr-stand.ru`.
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
