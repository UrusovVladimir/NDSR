// services/npmRouteService.js — веб подключённых к роутеру устройств через NPM.
//
// Устройство, подключённое к роутеру (AP / relay через device:mwsConnected,
// роутер в режиме extender через device:changeMode), живёт в LAN роутера —
// его собственный CFK-контейнер до него больше не достаёт. Достаёт CFK
// роутера: DNAT «порт = id устройства → <IP устройства>:80» ставит
// подключение (mwsConnectionManager / dockerManager.setupPortForwarding).
// Хост NPM устройства (https://<slug>.<домен>) ходит в свой контейнер, пока
// в map $ndsr_dev_route (edge/npm/custom/http_top.conf) нет записи для его
// имени; запись ведёт в «http://<контейнер роутера>:<id>». Адрес для
// инженера не меняется.
//
// Источник — mws_links.json + current_modes.json (как у сверки пробросов):
// связка есть и режим extender_connect к тому же роутеру. Файл пишется в
// контейнер NPM (docker exec, по SSH на docker-хост или локально на dev),
// затем nginx -t и reload; не прошёл nginx -t — возвращается прежний файл.
// Пишется только при изменении; при старте — один раз принудительно.
//
// Включение (env бэкенда): NPM_DEVICE_ROUTES=1 и AUTH_DEVICE_WEB_URL
// (шаблон https://{slug}.<домен>[:порт]). NPM_CONTAINER (ndsr-npm),
// NPM_ROUTES_EXEC=ssh (по умолчанию) | local (dev: NPM на этой же машине).
import { exec } from 'node:child_process';
import { SSHManager } from '../actions/sshManager.js';
import { getSSHConfig } from '../utils/hostConfig.js';
import { getDeviceById, getParamRouter } from '../devices.js';
import { containerNameOf } from '../utils/deviceFlags.js';
import { currentModes } from '../state/modes.js';
import { mwsLinks } from '../state/mwsLinks.js';

const ROUTES_DIR = '/data/nginx/custom/ndsr-routes';
const ROUTES_FILE = `${ROUTES_DIR}/devices.map`;
const NAME_RE = /^[A-Za-z0-9_.-]+$/;

const enabled = () => process.env.NPM_DEVICE_ROUTES === '1' && !!process.env.AUTH_DEVICE_WEB_URL;
const npmContainer = () => process.env.NPM_CONTAINER || 'ndsr-npm';

// Как deviceSlug в ndsr-deploy/edge/scripts/npm-sync.mjs
export const deviceSlug = (hwId) =>
  String(hwId || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

function deviceHost(device) {
  const slug = deviceSlug(device?.hwId || device?.id);
  if (!slug) return null;
  try {
    return new URL(String(process.env.AUTH_DEVICE_WEB_URL).replace('{slug}', slug)).hostname.toLowerCase();
  } catch {
    return null;
  }
}

// [{ host, upstream, deviceId, routerId }]
export function desiredRoutes() {
  const out = [];
  for (const [id, link] of mwsLinks.entries()) {
    const mode = currentModes.get(String(id));
    if (mode?.mode !== 'extender_connect' || String(mode.routerId) !== String(link?.routerId)) continue;
    const device = getDeviceById(id);
    const router = getParamRouter(link.routerId);
    const port = Number(id);
    const container = containerNameOf(router);
    const host = deviceHost(device);
    if (!device || !router || !host || !Number.isInteger(port) || port < 1 || port > 65535) continue;
    if (!NAME_RE.test(container) || !NAME_RE.test(host)) continue;
    out.push({ host, upstream: `http://${container}:${port}`, deviceId: String(id), routerId: String(link.routerId) });
  }
  return out.sort((a, b) => a.host.localeCompare(b.host));
}

export function renderRoutes(routes) {
  return '# ndsr-managed: services/npmRouteService.js — не править руками\n' +
    routes.map(r => `${r.host} "${r.upstream}";  # ${r.deviceId} -> ${r.routerId}\n`).join('');
}

async function run(command) {
  if (process.env.NPM_ROUTES_EXEC === 'local') {
    return new Promise((resolve) => {
      exec(command, { timeout: 30000 }, (err, stdout, stderr) =>
        resolve({ code: err ? (err.code ?? 1) : 0, stdout: String(stdout).trim(), stderr: String(stderr).trim() }));
    });
  }
  const cfg = getSSHConfig();
  const ssh = new SSHManager(cfg.host, cfg.port, cfg.username, cfg.privateKeyPath);
  await ssh.connect();
  try {
    return await ssh.executeCommand(command);
  } finally {
    ssh.disconnect();
  }
}

let lastWritten = null;
let running = false;
let again = false;

export async function syncNpmRoutes({ force = false } = {}) {
  if (!enabled()) return { skipped: true };
  if (running) { again = true; return { queued: true }; }
  running = true;
  try {
    const routes = desiredRoutes();
    const content = renderRoutes(routes);
    if (!force && content === lastWritten) return { changed: false, routes };

    const b64 = Buffer.from(content, 'utf8').toString('base64');
    const script =
      `set -e; D=${ROUTES_DIR}; F=${ROUTES_FILE}; mkdir -p $D; ` +
      `if [ -f $F ]; then cp $F $D/devices.prev; else : > $D/devices.prev; fi; ` +
      `echo ${b64} | base64 -d > $F; ` +
      `if nginx -t 2>/tmp/ndsr-routes.err; then nginx -s reload; ` +
      `else cp $D/devices.prev $F; cat /tmp/ndsr-routes.err >&2; exit 3; fi`;
    const res = await run(`docker exec ${npmContainer()} sh -c '${script}'`);
    if (res.code !== 0) {
      throw new Error(`NPM routes not applied (exit ${res.code}): ${(res.stderr || res.stdout || '').slice(0, 300)}`);
    }
    lastWritten = content;
    console.log(`🔀 NPM device routes: ${routes.length ? routes.map(r => `${r.host} → ${r.upstream}`).join(', ') : 'none'}`);
    return { changed: true, routes };
  } finally {
    running = false;
    if (again) { again = false; setTimeout(() => syncNpmRoutes().catch(logError), 500); }
  }
}

const logError = (err) => console.error(`❌ NPM device routes: ${err.message}`);

let timer = null;
function scheduleSync() {
  clearTimeout(timer);
  timer = setTimeout(() => syncNpmRoutes().catch(logError), 1500);
}

// Из bootstrap: сразу после изменения связки (подключение / отключение),
// при старте (принудительно) и раз в минуту — страховка (режим поменялся,
// NPM перезапущен и потерял reload).
export function startNpmRoutes() {
  if (!enabled()) {
    console.log('🔀 NPM device routes: off (NPM_DEVICE_ROUTES=1 and AUTH_DEVICE_WEB_URL to enable)');
    return;
  }
  // связка пишется после пробросов, режим extender_connect — то раньше
  // (MWS Connect), то позже (Change Mode, после загрузки) — слушаем оба
  mwsLinks.onChange(scheduleSync);
  currentModes.onChange(scheduleSync);
  setTimeout(() => syncNpmRoutes({ force: true }).catch(logError), 20 * 1000);
  setInterval(() => syncNpmRoutes().catch(logError), 60 * 1000);
}
