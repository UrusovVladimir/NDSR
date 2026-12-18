# Временный DHCP для контейнеров устройств

LAN роутера подключается к CFK-контейнеру плагином `docker-net-dhcp`. При создании или запуске контейнера плагин ждёт аренду DHCP от роутера. Если роутер выключен, в U-Boot или прошивается, Docker через ~10 с отказывает:

```
failed to create endpoint KN-1012 on network kn1012: NetworkDriver.CreateEndpoint:
failed to get initial IP address via DHCP: context deadline exceeded
```

и контейнер остаётся `Created`. Этот образ на время операции раздаёт на мосту сети один адрес.

Запускает его бэкенд портала: админ → **Device Containers** → Start / Recreate с галочкой **Temporary DHCP (router in U-Boot)** (PROJECT.md, 8.13). Вручную обычно не нужен.

## Что делает

`entrypoint.sh <мост> [<сеть, три октета>=192.168.1] [<секунд>=90]`:

1. Проверяет аргументы. Работает только на **Linux-мосте** без IPv4. Физический интерфейс или VLAN (`ens33`, `vlan2024`) он отвергает, чтобы DHCP не ушёл в общую сеть хоста.
2. Ставит на мост `<сеть>.253/24`.
3. Запускает dnsmasq: один адрес `<сеть>.254`, шлюз `<сеть>.1`, аренда 2 мин, DNS выключен. Отвечает только MAC с битом «локально администрируемый» (такие у контейнеров docker-net-dhcp). Роутеру с MAC производителя не отвечает: роутер в режиме AP сам DHCP-клиент, раньше он забирал единственный адрес, и контейнер оставался без аренды.
4. Через `<секунд>` (не больше 300) или по `docker stop` останавливается и снимает адрес с моста.

Пока роутер раздаёт DHCP, помощник **не запускать**: в его LAN будет второй DHCP-сервер, и клиенты (тестовые VM, экстендеры) могут получить от него адрес.

## Сборка

На docker-хосте стенда, из корня репозитория:

```sh
docker build --network host -t ndsr-dhcp-helper:<тег> ndsr-deploy/dhcp-helper
```

Если скачивание `alpine:3.23` из Docker Hub зависает (на 196 так было 2026-11-25), а локально есть свежий alpine:

```sh
docker tag alpine:latest alpine:3.23
```

В env бэкенда (на 196 `~/ndsr-app-backend.env`) добавить строку и пересоздать бэкенд:

```sh
DHCP_HELPER_IMAGE=ndsr-dhcp-helper:<тег>
# DHCP_HELPER_NET=192.168.1   # если LAN роутеров в другой сети
```

## Вручную

```sh
# запустить на мосту kn1012 (имя моста: docker network inspect kn1012 -f '{{index .Options "bridge"}}')
docker run -d --rm --name ndsr-tmp-dhcp-kn1012 --net host --cap-add NET_ADMIN --cap-add NET_RAW \
  ndsr-dhcp-helper:<тег> kn1012
docker start KN-1012
docker stop ndsr-tmp-dhcp-kn1012     # адрес .253 с моста снимется
ip -4 addr show kn1012               # должно быть пусто
```
