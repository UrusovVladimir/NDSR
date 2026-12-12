// services/cfkNetwork.js — сеть CFK-контейнера после docker start / recreate
// порталом (services/containerAdmin.js).
//
// Маршруты к сетям инженеров и iptables в netns контейнера не переживают его
// перезапуск. В старом образе CFK (77/78) их ставил Ansible при развёртывании,
// а скрипты образа восстанавливают не всё: changeContainersIp.sh узнаёт
// только интерфейсы kn*/nc* (у KMB-430 — kmb4300), monitorRoutes.sh без
// аргумента берёт шлюз 10.10.19.1. Новый образ (196) делает это сам —
// там восстановление не включается.
//
// Env бэкенда:
//   CFK_NET_RESTORE=1 — включить (DNAT веба, MASQUERADE, маршруты);
//   CFK_ROUTES        — сети инженеров через eth0: «10.10.18.0/24,172.16.77.0/24»;
//   CFK_GATEWAY       — шлюз для них (нет — первый адрес подсети eth0).
// DNAT веба: порт checkUrl → адрес устройства :80 — routerLanIp, у relay и
// AP с переключателем 192.168.1.3, у остальных 192.168.1.1. Уже есть DNAT
// на этот порт (поставил скрипт образа) — не трогаем. Все правила — через
// -C, повторный вызов ничего не дублирует.
import { isRelay, isApSwitchOn } from '../utils/deviceFlags.js';
import { getRouterLanIp } from './routerIpService.js';

const SAFE_IP = /^(\d{1,3}\.){3}\d{1,3}$/;
const SAFE_CIDR = /^(\d{1,3}\.){3}\d{1,3}\/\d{1,2}$/;
const SAFE_IFACE = /^[A-Za-z0-9_.-]{1,15}$/;

export const cfkNetRestoreEnabled = () => /^(1|true|yes)$/i.test(process.env.CFK_NET_RESTORE || '');

const cfkRoutes = () => String(process.env.CFK_ROUTES || '')
  .split(/[\s,]+/).filter(Boolean).filter(c => SAFE_CIDR.test(c));

const firstHost = (ip, prefix) => {
  const n = ip.split('.').reduce((a, o) => (a << 8) + Number(o), 0) >>> 0;
  const mask = prefix === 0 ? 0 : (0xFFFFFFFF << (32 - prefix)) >>> 0;
  const net = ((n & mask) >>> 0) + 1;
  return [24, 16, 8, 0].map(s => (net >>> s) & 255).join('.');
};

const webPort = (device) => {
  try {
    const port = Number(new URL(device.checkUrl).port);
    return Number.isInteger(port) && port > 0 && port < 65536 ? port : null;
  } catch {
    return null;
  }
};

const webTarget = (device) => {
  const lan = String(getRouterLanIp(device.id) || '').split('/')[0];
  if (SAFE_IP.test(lan)) return lan;
  return isRelay(device) || isApSwitchOn(device) ? '192.168.1.3' : '192.168.1.1';
};

// run — команда на docker-хосте (containerAdmin.ssh), name — проверенное имя
export async function ensureCfkNetwork(run, device, name, log) {
  if (!cfkNetRestoreEnabled()) return;
  // Дать supervisord и скриптам образа подняться — их DNAT главнее
  await new Promise(r => setTimeout(r, 5000));
  const ex = (cmd) => run(`docker exec ${name} sh -c '${cmd}'`);

  const state = await ex('ip -4 -o addr show dev eth0; echo ===; ip route show default; echo ===; iptables -t nat -S');
  if (state.code !== 0) {
    log(`network restore skipped: ${(state.stderr || state.stdout || '').split('\n').pop()}`);
    return;
  }
  const [addrPart = '', defPart = '', natPart = ''] = state.stdout.split('===');
  const eth0 = addrPart.match(/inet ((?:\d{1,3}\.){3}\d{1,3})\/(\d{1,2})/);
  const lanIface = (defPart.match(/\bdev (\S+)/) || [])[1];
  const cmds = [];

  const routes = cfkRoutes();
  const gateway = SAFE_IP.test(process.env.CFK_GATEWAY || '') ? process.env.CFK_GATEWAY
    : eth0 ? firstHost(eth0[1], Number(eth0[2])) : null;
  if (routes.length && gateway) {
    for (const cidr of routes) cmds.push(`ip route replace ${cidr} via ${gateway} dev eth0`);
  }

  const port = webPort(device);
  if (port && !new RegExp(`--dport ${port}\\b.*-j DNAT`).test(natPart)) {
    const target = webTarget(device);
    cmds.push(`iptables -t nat -A PREROUTING -i eth0 -p tcp --dport ${port} -j DNAT --to-destination ${target}:80`);
    log(`DNAT :${port} → ${target}:80`);
  }
  const masq = (iface) => `iptables -t nat -C POSTROUTING -o ${iface} -j MASQUERADE 2>/dev/null || iptables -t nat -A POSTROUTING -o ${iface} -j MASQUERADE`;
  cmds.push(masq('eth0'));
  if (lanIface && SAFE_IFACE.test(lanIface) && lanIface !== 'eth0') cmds.push(masq(lanIface));
  cmds.push('iptables -C FORWARD -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu 2>/dev/null || iptables -A FORWARD -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu');

  const res = await ex(cmds.join('; '));
  if (res.code !== 0) {
    log(`network restore: ${(res.stderr || res.stdout || 'failed').split('\n').slice(-1)[0]}`);
  } else {
    log(`network restored${routes.length && gateway ? ` (${routes.length} routes via ${gateway})` : ''}`);
  }
}
