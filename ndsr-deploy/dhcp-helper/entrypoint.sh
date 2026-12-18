#!/bin/sh
# Временный DHCP на мосту хоста: один адрес <net>.254, шлюз <net>.1
# (как у роутера), сервер <net>.253 на мосту на время работы.
# Аргументы: <мост> [<сеть, три октета>=192.168.1] [<секунд>=90]
# Запуск: docker run -d --rm --net host --cap-add NET_ADMIN --cap-add NET_RAW \
#           --name ndsr-tmp-dhcp-<мост> ndsr-dhcp-helper:<тег> <мост>
# Остановка: docker stop <имя> — адрес с моста снимается (trap TERM).
set -u

BR="${1:-}"
NET="${2:-192.168.1}"
TTL="${3:-90}"

log() { echo "$(date '+%F %T') tmp-dhcp[$BR]: $*"; }

# Только безопасные значения: имя интерфейса, три октета, число секунд
echo "$BR" | grep -Eq '^[A-Za-z0-9_.-]{1,15}$' || { log "bad bridge name"; exit 64; }
echo "$NET" | grep -Eq '^([0-9]{1,3}\.){2}[0-9]{1,3}$' || { log "bad network"; exit 64; }
echo "$TTL" | grep -Eq '^[0-9]{1,3}$' || { log "bad ttl"; exit 64; }
[ "$TTL" -le 300 ] || TTL=300

ip link show "$BR" >/dev/null 2>&1 || { log "no such interface"; exit 65; }

# Только Linux-мост (мост сети docker-net-dhcp): на физическом интерфейсе
# или VLAN (ens33, vlan2024) DHCP ушёл бы в общую сеть хоста
[ -d "/sys/class/net/$BR/bridge" ] || { log "not a bridge, refusing"; exit 65; }

# На мосту уже есть IPv4 — это не наш случай, ничего не трогаем
if ip -4 addr show dev "$BR" | grep -q ' inet '; then
  log "interface already has IPv4, nothing to do"
  exit 66
fi

SERVER="$NET.253"
CLIENT="$NET.254"
ADDED=0
DNSMASQ_PID=""

cleanup() {
  [ -n "$DNSMASQ_PID" ] && kill "$DNSMASQ_PID" 2>/dev/null
  if [ "$ADDED" = 1 ]; then
    ip addr del "$SERVER/24" dev "$BR" 2>/dev/null && log "removed $SERVER/24"
    ADDED=0
  fi
}
trap 'cleanup; exit 0' TERM INT HUP

ip addr add "$SERVER/24" dev "$BR" || { log "cannot add $SERVER/24"; exit 67; }
ADDED=1
log "added $SERVER/24, offering $CLIENT for ${TTL}s"

# Адрес один — только контейнеру. Роутер на том же мосту (в режиме AP он
# DHCP-клиент) успевал забрать .254 первым, и контейнер не получал аренду
# (docker-net-dhcp: «context deadline exceeded»). MAC контейнеров
# docker-net-dhcp — случайные, с битом «локально администрируемый» (x2/x6/xA/xE
# в первом октете), у роутеров — MAC производителя: остальным не отвечаем.
MAC_TAGS=""
for b in 0 1 2 3 4 5 6 7 8 9 a b c d e f; do
  for l in 2 6 a e; do
    MAC_TAGS="$MAC_TAGS --dhcp-mac=set:ctr,$b$l:*:*:*:*:*"
  done
done

# shellcheck disable=SC2086
dnsmasq --no-daemon --port=0 --interface="$BR" --bind-interfaces \
  --except-interface=lo --no-resolv --no-hosts --log-dhcp \
  --dhcp-authoritative --dhcp-leasefile=/tmp/dnsmasq.leases \
  $MAC_TAGS --dhcp-ignore=tag:!ctr \
  --dhcp-range="$CLIENT,$CLIENT,255.255.255.0,2m" \
  --dhcp-option=3,"$NET.1" --dhcp-option=6 &
DNSMASQ_PID=$!

sleep "$TTL" &
wait $!
log "time is up"
cleanup
exit 0
