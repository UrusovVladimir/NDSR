# Authentik: пользователи, вход, 2FA, Google и Yandex

Authentik хранит учётные записи и проверяет вход. Портал паролей не видит и не хранит: он получает от NPM только имя вошедшего пользователя.

Версия: `ghcr.io/goauthentik/server:2026.8.5` (`AUTHENTIK_TAG`) + PostgreSQL 16. Redis с версии 2025.10 не нужен.
Адрес: `https://auth.ndsr-stand.ru:4343`. Админка: `https://auth.ndsr-stand.ru:4343/if/admin/`.

## Контейнеры

| Контейнер | Что делает |
|---|---|
| `ndsr-authentik-server` | веб-интерфейс, API, встроенный outpost (отвечает NPM «вошёл/не вошёл») |
| `ndsr-authentik-worker` | фоновые задачи: применение blueprint'ов, чистка, письма |
| `ndsr-authentik-db` | PostgreSQL, все данные Authentik. Каталог `state/authentik/postgres` |

Отличия от официального `compose.yml`: worker **не получает** `/var/run/docker.sock` (это права root на хосте; нужен только для автоматических outpost'ов, которых у нас нет), отключены телеметрия и проверка обновлений. Authentik не публикует порты: снаружи он доступен только через NPM. `X-Forwarded-For` он принимает только из сети `edge` (`AUTHENTIK_LISTEN__TRUSTED_PROXY_CIDRS`), поэтому IP для защиты от перебора подделать нельзя.

## Что настраивает blueprint

Вся настройка — в `ndsr-deploy/edge/authentik/blueprints/ndsr.yaml`. Worker применяет его при старте и при изменении файла. В админке руками создавать ничего не нужно. Если всё же поменять в админке то, что задано в blueprint, при следующем применении настройка вернётся к значению из файла.

| Объект | Что это |
|---|---|
| Группа `ndsr-users` | пускает в портал |
| Группа `ndsr-admins` | пускает в портал и даёт права администратора **портала** (Bulk Power/Reset, добавление и удаление устройств, cron, перечитывание конфигов). Администраторы самого Authentik — встроенная группа `authentik Admins` |
| Провайдер `ndsr-forward-auth` | Proxy Provider, режим Forward auth (domain level): одна сессия на весь `NDSR_BASE_DOMAIN` |
| Приложение `NDSR` | связано с провайдером. Политика `ndsr-access` пускает только участников двух групп выше |
| Встроенный outpost | обслуживает провайдер. `authentik_host` = `NDSR_AUTH_URL`, туда outpost отправляет браузер на вход |
| Стадия `default-authentication-mfa-validation` | второй фактор: TOTP, WebAuthn, резервные коды. При `NDSR_MFA_REQUIRED` пользователь без второго фактора заведёт его прямо при входе |
| Политика `ndsr-login-reputation` | защита от перебора, см. ниже |
| Политика пароля | минимум 12 символов, проверка на простоту (zxcvbn). Проверка по базе утечек (HIBP) выключена: она ходит в интернет |
| Источники `google`, `yandex` | вход через Google и Yandex. Включаются, когда заданы ключи |
| Потоки `ndsr-source-authentication`, `ndsr-source-enrollment` | вход и первая регистрация через Google/Yandex. Второй фактор тоже требуется |
| Брендинг | заголовок «NDSR» на странице входа |

Применить blueprint сразу, не дожидаясь worker'а:

```bash
docker exec ndsr-authentik-worker ak apply_blueprint ndsr/ndsr.yaml
```

Статус: Админка → Customization → Blueprints → «NDSR portal» (должно быть `successful`).

### Параметры (`.env`)

| Переменная | Смысл |
|---|---|
| `NDSR_BASE_DOMAIN` | домен cookie сессии: портал и все поддомены |
| `NDSR_PORTAL_URL`, `NDSR_AUTH_URL` | адреса портала и Authentik для браузера |
| `NDSR_SESSION_HOURS` | сколько действует вход (по умолчанию 12) |
| `NDSR_MFA_REQUIRED` | любое непустое значение — второй фактор обязателен. **Отключить — оставить пустым.** Строку `false` blueprint не отличает от `true`, поэтому ошибка в значении оставит 2FA включённой |
| `NDSR_LOCKOUT_SECONDS` | на сколько закрывается вход с IP после 5 неверных паролей (по умолчанию 1800 = 30 мин) |
| `NDSR_SSO_ALLOWED_DOMAINS` | с каких доменов почты можно регистрироваться через Google/Yandex, через запятую. Пусто — с любых, но доступ всё равно только через группу |
| `NDSR_GOOGLE_CLIENT_ID/SECRET`, `NDSR_YANDEX_CLIENT_ID/SECRET` | ключи OAuth. Пусто — кнопка скрыта |
| `AUTHENTIK_BOOTSTRAP_EMAIL/PASSWORD` | почта и пароль встроенного суперадмина `akadmin`, только при первом запуске |

После правки `.env`: `docker compose -p ndsr_edge --env-file .env up -d` (пересоздаст контейнеры Authentik), затем blueprint применится сам.

## Пользователи

### Завести сотрудника (локальный вход)

1. Админка → **Directory → Users → New user**. Username — латиницей, например `i.ivanov`: он станет id пользователя в портале (брони, чат). Name — как показывать в портале.
2. Открыть пользователя → **Groups → Add to existing group → `ndsr-users`** (или `ndsr-admins`).
3. Задать пароль: **Set password** или **Create recovery link**. Ссылку можно отправить сотруднику, он задаст пароль сам.
4. При первом входе Authentik попросит завести второй фактор: показать QR-код для приложения или добавить ключ.

### Сотрудник входит через Google или Yandex

- **Новый пользователь.** Первый вход через Google/Yandex создаёт учётку, но **без групп**: в портал её не пустят, Authentik покажет «Нет доступа к порталу NDSR». Администратор находит пользователя в Directory → Users и добавляет в `ndsr-users`.
- **У сотрудника уже есть локальная учётка.** Ему нужно войти по паролю, открыть личный кабинет (меню в шапке портала → *Account, password & 2FA*) → *Connected services* и привязать Google или Yandex. После этого можно входить и так, и так.
- Учётки связываются **только по идентификатору внешнего аккаунта** (`user_matching_mode: identifier`). Автоматическое связывание по совпадению почты отключено: иначе тот, кто заведёт внешний аккаунт с чужой почтой, получил бы чужую учётку.

### Заблокировать или удалить

- Временно: пользователь → **Deactivate**. Сессии завершаются.
- Убрать доступ к порталу, но оставить учётку: исключить из `ndsr-users` и `ndsr-admins` **и** удалить сессии (пользователь → **Sessions** → удалить все).

  > Без удаления сессий исключение из группы (и снятие `ndsr-admins`) вступит в силу только при следующем входе, то есть до `NDSR_SESSION_HOURS` часов спустя. Outpost берёт группы из сессии, выданной при входе. Проверено на dev: после исключения из группы запросы проходили, после удаления сессий сразу ушли на вход.
- Открытая вкладка портала после удаления сессий закроется при следующей перепроверке сокета, не позже чем через `AUTH_SOCKET_RECHECK_MIN` минут (30). HTTP-запросы и новые окна устройств отклоняются сразу.

### Потерян телефон со вторым фактором

Пользователь → **MFA Authenticators** → удалить устройство. При следующем входе Authentik попросит завести новое. Заранее можно выдать резервные коды: личный кабинет → MFA Devices → Static tokens.

### Пользователь не может сам менять имя и почту

Имя из Authentik показывается в портале: брони, чат, файлы. Чтобы никто не назвался чужим именем, самостоятельная смена имени, почты и логина отключена. Это настройка Authentik (System → Settings), а не blueprint, её задаёт команда при развёртывании ([deploy-196.md](deploy-196.md), шаг 4):

```bash
docker exec ndsr-authentik-worker ak shell -c "
from authentik.tenants.models import Tenant
t = Tenant.objects.get(schema_name='public')
t.default_user_change_name = t.default_user_change_email = t.default_user_change_username = False
t.save()"
```

Логин (`username`) менять нельзя и потому, что он служит id пользователя в портале (брони, VM). Если когда-нибудь смену логина разрешат, портал нужно перевести на `X-authentik-uid`.

## Google

1. [Google Cloud Console](https://console.cloud.google.com/) → проект → **APIs & Services → OAuth consent screen**. Тип: Internal, если у компании Google Workspace, иначе External. Название, почта поддержки.
2. **Credentials → Create credentials → OAuth client ID → Web application**.
   - Authorized redirect URIs: `https://auth.ndsr-stand.ru:4343/source/oauth/callback/google/`
3. Client ID и Client secret → в `.env` (`NDSR_GOOGLE_CLIENT_ID`, `NDSR_GOOGLE_CLIENT_SECRET`) → `docker compose … up -d`.

Требования Google: HTTPS и домен с публичной зоной. Поэтому в dev (`*.localhost`) Google не проверить, только на стенде. Google не ходит на сервер сам, он лишь перенаправляет браузер, поэтому внутреннего адреса достаточно.

Если у компании Google Workspace и consent screen «Internal», войти смогут только аккаунты компании. Дополнительно можно ограничить домены почты через `NDSR_SSO_ALLOWED_DOMAINS`.

## Yandex

1. [oauth.yandex.ru/client/new](https://oauth.yandex.ru/client/new) → «Веб-сервисы».
   - Redirect URI: `https://auth.ndsr-stand.ru:4343/source/oauth/callback/yandex/`
   - Доступы: «Доступ к адресу электронной почты» и «Доступ к логину, имени и фамилии, полу».
2. ClientID и Client secret → `NDSR_YANDEX_CLIENT_ID`, `NDSR_YANDEX_CLIENT_SECRET` → `docker compose … up -d`.

Как это устроено: Yandex ID — обычный OAuth 2.0 без OpenID Connect. Поэтому источник настроен как generic OpenID Connect с явными адресами (`oauth.yandex.ru/authorize`, `oauth.yandex.ru/token`, `login.yandex.ru/info`). Стандартные scope OIDC отключены префиксом `*` в `additional_scopes`, а профиль разбирает отдельный маппинг `ndsr-yandex-profile`: `login` → имя пользователя, `default_email` → почта, `real_name` → имя. Id пользователя — поле `id` из ответа Yandex.

> Вход через Yandex проверен по коду Authentik, но не на живом приложении Yandex: для этого нужны ключи. При первой настройке проверьте вход тестовым аккаунтом.

## Защита от перебора

- **Политика репутации** (`ndsr-login-reputation`). Неверный пароль уменьшает «репутацию» пары (логин, IP) на 1, успешный вход увеличивает (пределы −5…+5). Когда сумма по IP доходит до −5, поток входа с этого IP не запускается до истечения `NDSR_LOCKOUT_SECONDS`. Пользователь увидит страницу «Not found» вместо формы входа. Снять блокировку раньше: Админка → **Events → Reputation scores** → удалить записи этого IP.
- **Стадия пароля** после 5 неверных попыток подряд начинает поток заново.
- **NPM** ограничивает частоту запросов к API входа (`/api/v3/flows/executor/`): 10 в секунду с IP, всплеск до 40. Остальной Authentik — 50/с, статика без лимита.
- **Второй фактор:** даже подобранный пароль сам по себе не пускает.
- **Неизвестный логин:** форма входа не подсказывает, существует ли такой пользователь (`pretend_user_exists`).

## Бэкап и восстановление

Всё состояние Authentik — в PostgreSQL. Бэкап:

```bash
docker exec ndsr-authentik-db pg_dump -U authentik authentik | gzip > ~/backup/authentik-$(date +%F).sql.gz
```

Восстановление на пустую базу:

```bash
gunzip -c authentik-YYYY-MM-DD.sql.gz | docker exec -i ndsr-authentik-db psql -U authentik authentik
```

`AUTHENTIK_SECRET_KEY` храните вместе с бэкапом, но **в безопасном месте**: без него не расшифровать сохранённые секреты (ключи Google/Yandex и т.п.).

## Обновление Authentik

1. Прочитать release notes новой версии. Обновлять последовательно, не перепрыгивая через major-версии.
2. Сделать бэкап базы.
3. Поменять `AUTHENTIK_TAG` в `.env` → `docker compose -p ndsr_edge --env-file .env pull && … up -d`.
4. Проверить статус blueprint «NDSR portal» и войти тестовым пользователем.
