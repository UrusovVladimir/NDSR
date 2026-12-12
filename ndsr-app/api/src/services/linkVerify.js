// services/linkVerify.js — фактическое состояние подключения устройства к
// роутеру. Ничего не меняет, только читает:
//   port    — PVID LAN-порта устройства на коммутаторе: VLAN роутера или свой;
//   mws     — контроллер роутера: member | candidate | none (relay — нет);
//   forward — пробросы порта устройства: правило хоста и правило в CFK роутера;
//   web     — отвечает ли веб устройства через портал;
//   mode    — режим с самого устройства (router | extender).
//
// state:
//   connected    — порт в VLAN роутера, MWS и пробросы на месте;
//   disconnected — порт в своём VLAN, у контроллера и в пробросах ничего не осталось;
//   incomplete   — часть связки есть, части нет (что именно — checks);
//   unknown      — прочитать не удалось, утверждать нельзя.
// Записям портала (current_modes) не верит: их пишет сама операция.
import { devices, getDeviceById, getParamRouter } from '../devices.js';
import { isRelay, isRival, connectsBySwitchOnly, containerNameOf } from '../utils/deviceFlags.js';
import { TelnetConnection } from '../actions/telnetClassEthernet.js';
import { getManagmentID } from '../actions/getManagmentID.js';
import { makeAuthenticatedRequest } from '../actions/athentication.js';
import { findMwsMember, normalizeCandidates, sameMac } from '../actions/mwsRci.js';
import { checkDeviceMode } from '../actions/changeModeType.js';
import { currentModes } from '../state/modes.js';
import { getMwsLink } from '../state/mwsLinks.js';
import { initializeDockerManager } from './docker.js';
import { getDeviceUrl, getDeviceStatusWithMode } from './statusService.js';
import { getPasswordCandidates, tryWithPasswords, resolveRouterPassword, isAuthError, isAuthCoolingDown } from './passwordService.js';

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const bareIp = (ip) => String(ip || '').split('/')[0];

// Обращения к железу — отдельным объектом, чтобы тесты могли их подменить
export const probes = {
  // PVID порта. Приглашение ZyNOS кончается служебным ESC 7, поэтому ждём не
  // его, а таймаут; 1,5 с после connect — вход (логин и пароль) ещё идёт.
  async portVlan(device) {
    const port = String(device.switchPortLan || '').trim();
    if (!/^\d+$/.test(port)) throw new Error('switchPortLan is not set in devices.json');
    const host = getManagmentID(process.env.SWITCH_IPs)[device.switchID];
    if (!host) throw new Error(`switch #${device.switchID} is not in SWITCH_IPs`);
    const conn = new TelnetConnection(host, process.env.SWITCH_LOGIN, process.env.SWITCH_PASSWORD);
    try {
      await conn.connect();
      await sleep(1500);
      const out = String(await conn.connection.send(`show interfaces config ${port}`, { timeout: 3500, maxBufferLength: 1e6 }) || '');
      const m = out.match(/PVID\s*:\s*(\d+)/i);
      if (!m) throw new Error(`switch did not report PVID of port ${port}`);
      return m[1];
    } finally {
      await conn.end();
    }
  },

  // 'member' | 'candidate' | 'none'
  async mws(router, mac, password) {
    if (await findMwsMember(router.URL, password, mac)) return 'member';
    const list = await makeAuthenticatedRequest(router.URL, 'admin', password, '/rci/show/mws/candidate', 'GET');
    return normalizeCandidates(list).some(c => sameMac(c.mac, mac)) ? 'candidate' : 'none';
  },

  // { host, container } — есть ли правила порта устройства через этот роутер
  async forward(device, router) {
    const port = Number(device.id);
    const ip = bareIp(router.ip);
    const container = containerNameOf(router);
    if (!Number.isInteger(port) || !ip || !/^[A-Za-z0-9_.-]+$/.test(container)) throw new Error('router ip/container is not set');
    const ssh = (await initializeDockerManager()).sshManager;
    const nft = await ssh.executeCommand('nft list chain ip nat PREROUTING');
    if (nft.code !== 0) throw new Error(`nft: ${nft.stderr || `exit ${nft.code}`}`);
    const ipt = await ssh.executeCommand(`docker exec ${container} iptables -t nat -S PREROUTING`);
    if (ipt.code !== 0) throw new Error(`${container}: ${ipt.stderr || `exit ${ipt.code}`}`);
    return {
      host: new RegExp(`tcp dport ${port}\\b.*dnat to ${ip.replace(/\./g, '\\.')}(:\\d+)?\\s*$`, 'm').test(nft.stdout || ''),
      container: new RegExp(`--dport ${port}\\b.*--to-destination `, 'm').test(ipt.stdout || ''),
    };
  },

  web: (deviceId) => getDeviceStatusWithMode(deviceId),

  async mode(deviceId, userId, password) {
    if (isAuthCoolingDown(deviceId)) throw new Error('authentication cooldown');
    const url = getDeviceUrl(deviceId, 'auth');
    const candidates = getPasswordCandidates(deviceId, userId, password ? { [deviceId]: password } : {});
    const { result, lastError } = await tryWithPasswords(candidates, async (p) => {
      const r = await checkDeviceMode(url, 'admin', p);
      if (!r.success) throw Object.assign(new Error(r.message), { isTransient: r.isTransient, isAuthError: r.isAuthError });
      return r;
    });
    if (!result) throw lastError || Object.assign(new Error('device password is unknown'), { isAuthError: true });
    return result.baseMode;
  },

  routerPassword: (routerId, userId, manual) => resolveRouterPassword(routerId, userId, manual),
};

// Роутер, с которым сверять: явный → запись портала → запись пробросов
export function linkedRouterId(deviceId) {
  const cur = currentModes.get(String(deviceId));
  if (cur?.mode === 'extender_connect' && cur.routerId) return String(cur.routerId);
  return getMwsLink(deviceId)?.routerId || null;
}

const webOk = (s) => typeof s === 'number' && s > 0 && s < 500;

function summarize(c, relay, router) {
  if (c.port === 'other') return 'incomplete';
  if (!c.port) return 'unknown';
  if (!router) return c.port;                 // порт в своём VLAN, роутера нет
  if (!c.forward) return 'unknown';
  if (c.forward !== c.port) return 'incomplete';
  if (c.port === 'connected') {
    if (relay) return 'connected';
    if (!c.mws) return 'unknown';
    return c.mws === 'none' ? 'incomplete' : 'connected';
  }
  // Кандидат у контроллера может ещё повисеть после отключения — не в счёт
  return c.mws === 'member' ? 'incomplete' : 'disconnected';
}

// memo — общий на серию проверок: пароль роутера и отказ входа не проверяются
// заново каждый проход (анти-брутфорс Keenetic)
export async function inspectLink(deviceId, { routerId = null, userId = null, password = null, routerPassword = null } = {}, memo = {}) {
  const device = getDeviceById(deviceId);
  if (!device) throw new Error(`Device ${deviceId} not found`);
  const relay = isRelay(device);
  const checks = [];
  const c = { port: null, mws: null, forward: null };
  const add = (check, value, detail) => checks.push({ check, value, detail });

  let vlan = null;
  let portError = null;
  try { vlan = await probes.portVlan(device); } catch (e) { portError = e.message; }

  let router = getParamRouter(routerId || linkedRouterId(deviceId) || '') || null;
  // Связку портал не помнит, а порт стоит в VLAN другого роутера
  if (!router && vlan && vlan !== String(device.vlanLocal)) {
    router = devices.find(d => d.type === 'router' && String(d.id) !== String(device.id) && String(d.vlanLocal) === vlan) || null;
  }

  if (!vlan) add('port', null, `Switch port: ${portError}`);
  else if (vlan === String(device.vlanLocal)) {
    c.port = 'disconnected';
    add('port', c.port, `Switch port is in the device's own VLAN ${vlan}`);
  } else if (router && vlan === String(router.vlanLocal)) {
    c.port = 'connected';
    add('port', c.port, `Switch port is in VLAN ${vlan} of ${router.hwId}`);
  } else {
    c.port = 'other';
    add('port', c.port, `Switch port is in VLAN ${vlan}: neither the device's own (${device.vlanLocal}) nor the router's`);
  }

  if (router && !relay) {
    try {
      if (!device.macAddress) throw new Error('device MAC is not set');
      if (memo.routerAuthError) throw new Error(memo.routerAuthError);
      if (!memo.routerPassword) {
        try {
          memo.routerPassword = await probes.routerPassword(router.id, userId, routerPassword);
        } catch (e) {
          if (isAuthError(e) || /password/i.test(e.message)) memo.routerAuthError = e.message;
          throw e;
        }
      }
      c.mws = await probes.mws(router, device.macAddress, memo.routerPassword);
      add('mws', c.mws, { member: `${router.hwId} has the device as an MWS member`,
        candidate: `${router.hwId} sees the device as an MWS candidate`,
        none: `${router.hwId} has no such device in MWS` }[c.mws]);
    } catch (e) {
      add('mws', null, `Router MWS: ${e.message}`);
    }
  }

  if (router) {
    try {
      const f = await probes.forward(device, router);
      c.forward = f.host && f.container ? 'connected' : !f.host && !f.container ? 'disconnected' : 'partial';
      add('forward', c.forward, `Port forwarding: host rule ${f.host ? 'present' : 'absent'}, rule in ${router.hwId} container ${f.container ? 'present' : 'absent'}`);
    } catch (e) {
      add('forward', null, `Port forwarding: ${e.message}`);
    }
  }

  const status = await probes.web(String(device.id)).catch(() => 0);
  const online = webOk(status);
  add('web', online, online ? `Web interface answers (HTTP ${status})` : `Web interface does not answer (HTTP ${status || 'no response'})`);

  let mode = null;
  // Режим relay постоянный, чужим устройствам вход не делаем
  if (online && !relay && !isRival(device)) {
    try {
      if (memo.modeAuthError) throw new Error(memo.modeAuthError);
      mode = await probes.mode(String(device.id), userId, password);
      add('mode', mode, `Device reports mode ${mode}`);
    } catch (e) {
      if (isAuthError(e)) memo.modeAuthError = e.message;
      add('mode', null, `Device mode: ${e.message}`);
    }
  }

  const state = summarize(c, relay, router);
  return {
    state,
    routerId: router && state !== 'disconnected' ? String(router.id) : null,
    online, mode, checks, checkedAt: new Date().toISOString(),
  };
}

// Итог операции по фактическому состоянию: null — цель достигнута, иначе
// { code, message }. target: 'connected' | 'disconnected'.
export function judge(target, link, device) {
  // Что мешает: непрочитанное и то, что не соответствует цели
  const fits = target === 'connected' ? ['connected', 'member', 'candidate'] : ['disconnected', 'none', 'candidate'];
  const why = link.checks
    .filter(x => (x.check === 'web' ? !x.value : x.check === 'mode' ? x.value === null : !fits.includes(x.value)))
    .map(x => x.detail).join('; ');
  if (link.state === 'unknown') return { code: 'unconfirmed', message: `Could not confirm the result: ${why}` };
  if (link.state !== target) {
    if (link.state === 'incomplete') return { code: `${target === 'connected' ? 'connect' : 'disconnect'}_incomplete`, message: `Only partly ${target}: ${why}` };
    return target === 'connected'
      ? { code: 'not_connected', message: `The device is NOT connected: ${why}` }
      : { code: 'still_connected', message: `The device is STILL connected: ${why}` };
  }
  if (!link.online) return { code: 'device_offline', message: `The device is ${target}, but its web interface does not answer` };
  // Смена режима — часть операции у устройств без переключателя
  if (!connectsBySwitchOnly(device)) {
    const want = target === 'connected' ? 'extender' : 'router';
    if (link.mode && link.mode !== want) return { code: 'wrong_mode', message: `The device is ${target}, but its mode is ${link.mode}, expected ${want}` };
    // После подключения пароль мог задать контроллер; связку уже подтвердил MWS.
    if (!link.mode && target === 'disconnected') return { code: 'unconfirmed', message: `The device is disconnected, but its mode could not be read: ${why}` };
  }
  return null;
}

// Проверять, пока цель не подтвердится или не выйдет время. Порт коммутатора
// сам не переключится — при расхождении по нему ждать нечего.
export async function confirmLink(target, deviceId, opts, { timeoutMs = 180000, intervalMs = 15000 } = {}) {
  const device = getDeviceById(deviceId);
  const memo = {};
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const link = await inspectLink(deviceId, opts, memo);
    const problem = judge(target, link, device);
    const port = link.checks.find(x => x.check === 'port')?.value;
    if (!problem || (port && port !== target) || Date.now() + intervalMs > deadline) return { link, problem };
    await sleep(intervalMs);
  }
}
