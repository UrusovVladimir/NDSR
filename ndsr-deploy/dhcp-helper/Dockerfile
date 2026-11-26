# Временный DHCP-сервер на мосту LAN роутера (docker-net-dhcp).
# Нужен, чтобы создать/запустить контейнер устройства, когда роутер не
# раздаёт DHCP (U-Boot, прошивка): плагин без аренды не создаёт endpoint.
# Запускает бэкенд портала (админ → Device Containers), см. README.md.
FROM alpine:3.23

RUN apk add --no-cache dnsmasq iproute2

COPY entrypoint.sh /entrypoint.sh
RUN chmod 755 /entrypoint.sh

ENTRYPOINT ["/entrypoint.sh"]
