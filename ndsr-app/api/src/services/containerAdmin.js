// services/containerAdmin.js — контейнеры устройств для администратора
// (боковое меню → Device Containers): состояние, Start, Recreate.
//
// Всё по SSH на docker-хост (services/docker.js), без sudo. Recreate берёт
// проект, файлы compose, env-файл и сервис из меток compose самого
// контейнера (com.docker.compose.*) — отдельных настроек не нужно.
//
// LAN роутера подключён плагином docker-net-dhcp: при создании/запуске
// контейнера плагин ждёт аренду DHCP от роутера. Роутер в U-Boot DHCP не
// раздаёт — контейнер не стартует («failed to get initial IP address via
// DHCP»). Для этого tempDhcp: на время операции на мосту сети запускается
// контейнер-помощник DHCP_HELPER_IMAGE (ndsr-deploy/dhcp-helper) — dnsmasq,
// один адрес <net>.254; после операции он останавливается и снимает адрес.
//
// В команды попадают только имена из devices.json и значения из docker
// inspect, каждое проверяется регуляркой (SAFE_*), — ввод пользователя нет.
import { devices, getDeviceById } from '../devices.js';
import { containerNameOf } from '../utils/deviceFlags.js';
import { initializeDockerManager } from './docker.js';
import { ensureCfkNetwork } from './cfkNetwork.js';

const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/;
const SAFE_PATH = /^\/[A-Za-z0-9_.\/-]{1,255}$/;
const SAFE_BRIDGE = /^[A-Za-z0-9_.-]{1,15}$/;
const SAFE_NET = /^(\d{1,3}\.){2}\d{1,3}$/;

const HELPER_IMAGE = () => process.env.DHCP_HELPER_IMAGE || '';
const HELPER_NET = () => process.env.DHCP_HELPER_NET || '192.168.1';
const HELPER_PREFIX = 'ndsr-tmp-dhcp-';

export const helperNet = () => HELPER_NET();

let running = null; // { deviceId, action, by }

const need = (re, value, what) => {
  if (!re.test(String(value ?? ''))) throw new Error(`Unsafe ${what}: ${value}`);
  return value;
};

async function ssh() {
  const manager = await initializeDockerManager();
  const conn = manager.sshManager;
  if (!conn.conn || !conn.conn._connected) await conn.connect();
  // false — без sudo: пользователь SSH_USERNAME в группе docker
  return (cmd) => conn.executeCommand(cmd, false);
}

// Устройства с контейнерами (уникальные имена)
function deviceContainers() {
  const seen = new Set();
  const list = [];
  for (const d of devices) {
    const name = containerNameOf(d);
    if (!name || seen.has(name) || !SAFE_NAME.test(name)) continue;
    seen.add(name);
    list.push({ deviceId: String(d.id), deviceName: d.shortName || d.name || name, container: name });
  }
  return list;
}

const INSPECT_FMT = [
  '{{.Name}}',
  '{{.State.Status}}',
  '{{.State.Error}}',
  '{{range $k, $v := .NetworkSettings.Networks}}{{$k}}={{$v.IPAddress}};{{end}}',
  '{{range .Mounts}}{{.Destination}};{{end}}',
  '{{index .Config.Labels "com.docker.compose.service"}}',
  '{{.State.StartedAt}}'
].join('|');

// Состояние всех контейнеров устройств одной командой
export async function listContainers() {
  const items = deviceContainers();
  if (!items.length) return [];
  const run = await ssh();
  const names = items.map(i => i.container).join(' ');
  // docker inspect по нескольким именам: отсутствующие → ошибка в stderr,
  // найденные всё равно печатаются
  const res = await run(`docker inspect --format '${INSPECT_FMT}' ${names}`);
  const byName = new Map();
  for (const line of res.stdout.split('\n')) {
    const [name, status, error, nets, mounts, service, startedAt] = line.split('|');
    if (!name) continue;
    byName.set(name.replace(/^\//, ''), {
      status,
      error: error || '',
      networks: (nets || '').split(';').filter(Boolean).map(s => {
        const [net, ip] = s.split('=');
        return { name: net, ip: ip || '' };
      }),
      tftp: (mounts || '').split(';').includes('/tftp'),
      service: service || '',
      startedAt: startedAt || ''
    });
  }
  return items.map(i => ({
    ...i,
    ...(byName.get(i.container) || { status: 'missing', error: '', networks: [], tftp: false, service: '', startedAt: '' })
  }));
}

async function composeLabels(run, name) {
  const fmt = [
    'project', 'project.config_files', 'project.environment_file',
    'project.working_dir', 'service'
  ].map(k => `{{index .Config.Labels "com.docker.compose.${k}"}}`).join('|');
  const res = await run(`docker inspect --format '${fmt}' ${name}`);
  if (res.code !== 0) throw new Error(`Container ${name} not found on the host`);
  const [project, configFiles, envFile, workDir, service] = res.stdout.split('|');
  if (!project || !configFiles || !service) {
    throw new Error(`Container ${name} was not created by docker compose`);
  }
  return {
    project: need(SAFE_NAME, project, 'compose project'),
    configFiles: configFiles.split(',').filter(Boolean).map(f => need(SAFE_PATH, f, 'compose file')),
    envFiles: (envFile || '').split(',').filter(Boolean).map(f => need(SAFE_PATH, f, 'env file')),
    workDir: workDir ? need(SAFE_PATH, workDir, 'working dir') : '',
    service: need(SAFE_NAME, service, 'compose service')
  };
}

// Мосты сетей docker-net-dhcp, к которым подключён контейнер
async function dhcpBridges(run, name) {
  const nets = await run(
    `docker inspect --format '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}' ${name}`
  );
  const bridges = [];
  for (const net of nets.stdout.split(/\s+/).filter(Boolean)) {
    need(SAFE_NAME, net, 'network name');
    const r = await run(`docker network inspect --format '{{.Driver}}|{{index .Options "bridge"}}' ${net}`);
    const [driver, bridge] = r.stdout.split('|');
    if (driver?.includes('net-dhcp') && bridge) bridges.push(need(SAFE_BRIDGE, bridge, 'bridge name'));
  }
  return bridges;
}

async function startHelpers(run, bridges, log) {
  const image = HELPER_IMAGE();
  if (!image) throw new Error('DHCP_HELPER_IMAGE is not set on the backend');
  need(/^[A-Za-z0-9_.\/:-]{1,128}$/, image, 'helper image');
  const net = need(SAFE_NET, HELPER_NET(), 'DHCP_HELPER_NET');
  const started = [];
  for (const br of bridges) {
    const helper = `${HELPER_PREFIX}${br}`;
    await run(`docker rm -f ${helper} >/dev/null 2>&1`);
    const r = await run(
      `docker run -d --rm --name ${helper} --net host --cap-add NET_ADMIN --cap-add NET_RAW ` +
      `--log-driver json-file --log-opt max-size=1m ${image} ${br} ${net} 90`
    );
    if (r.code !== 0) throw new Error(`Temporary DHCP on ${br} failed: ${r.stderr || r.stdout}`);
    started.push(helper);
    log(`temporary DHCP started on ${br} (${net}.254)`);
  }
  // Дать dnsmasq подняться; проверить, что помощник не вышел сразу
  await new Promise(r => setTimeout(r, 1500));
  for (const helper of started) {
    const r = await run(`docker inspect --format '{{.State.Running}}' ${helper} 2>/dev/null`);
    if (r.stdout !== 'true') {
      const logs = await run(`docker logs ${helper} 2>&1 | tail -3`);
      log(`temporary DHCP ${helper} is not running: ${logs.stdout || 'exited'}`);
    }
  }
  return started;
}

async function stopHelpers(run, helpers, log) {
  for (const helper of helpers) {
    // stop (TERM) — помощник снимает адрес с моста; --rm удалит контейнер
    await run(`docker stop -t 5 ${helper} >/dev/null 2>&1`);
    log(`temporary DHCP stopped (${helper})`);
  }
}

// action: 'start' | 'recreate' | 'stop'; tempDhcp — временный DHCP на мостах
// LAN (для stop не нужен). stop — контейнер relay на время «Relay как WAN»
// (services/lanWanService.js): иначе он в одном L2 с WAN роутера.
export async function containerAction({ deviceId, action, tempDhcp, by }) {
  if (!['start', 'recreate', 'stop'].includes(action)) throw new Error(`Unknown action: ${action}`);
  if (action === 'stop') tempDhcp = false;
  const device = getDeviceById(deviceId);
  if (!device) throw new Error('Device not found');
  const name = need(SAFE_NAME, containerNameOf(device), 'container name');
  if (running) throw new Error(`Another container operation is running (${running.action} ${running.deviceId} by ${running.by})`);

  running = { deviceId: String(deviceId), action, by };
  const steps = [];
  const log = (msg) => {
    steps.push(msg);
    console.log(`[ADMIN] containers ${name}: ${msg}`);
  };
  let helpers = [];
  try {
    const run = await ssh();
    const labels = action === 'recreate' ? await composeLabels(run, name) : null;

    if (tempDhcp) {
      const bridges = await dhcpBridges(run, name);
      if (!bridges.length) log('no docker-net-dhcp networks — temporary DHCP not needed');
      else helpers = await startHelpers(run, bridges, log);
    }

    let res;
    if (action === 'stop') {
      log('docker stop');
      res = await run(`docker stop -t 10 ${name}`);
    } else if (action === 'start') {
      log('docker start');
      res = await run(`docker start ${name}`);
    } else {
      const files = labels.configFiles.map(f => `-f ${f}`).join(' ');
      const envs = labels.envFiles.map(f => `--env-file ${f}`).join(' ');
      const cd = labels.workDir ? `cd ${labels.workDir} && ` : '';
      log(`docker compose up -d --force-recreate ${labels.service}`);
      res = await run(
        `${cd}docker compose -p ${labels.project} ${files} ${envs} up -d --force-recreate --no-deps ${labels.service} 2>&1`
      );
    }
    const output = [res.stdout, res.stderr].filter(Boolean).join('\n').trim();
    if (res.code !== 0) {
      log(`failed: ${output.split('\n').slice(-2).join(' ')}`);
      return { success: false, error: output.split('\n').slice(-1)[0] || 'Command failed', steps };
    }
    // Маршруты и iptables контейнера после старта (старый образ CFK сам их
    // не восстанавливает, services/cfkNetwork.js); сбой — только в лог
    if (action !== 'stop') {
      try {
        await ensureCfkNetwork(run, device, name, log);
      } catch (err) {
        log(`network restore failed: ${err.message}`);
      }
    }
    log('done');
    return { success: true, steps };
  } finally {
    if (helpers.length) {
      try {
        const run = await ssh();
        await stopHelpers(run, helpers, log);
      } catch (err) {
        console.error(`[ADMIN] containers ${name}: cannot stop temporary DHCP: ${err.message}`);
      }
    }
    running = null;
  }
}
