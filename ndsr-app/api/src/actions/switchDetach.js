// actions/switchDetach.js — LAN-порт устройства обратно в его VLAN, с проверкой.
//
// Отключение от роутера на коммутаторе — два признака:
//   pvid порта = vlanLocal устройства;
//   порта нет среди участников VLAN роутера (show vlan <id>).
// Раньше команды уходили без ожидания ответа, а результат не читался: команда
// не прошла — портал всё равно писал «успешно», и сети двух роутеров
// оставались соединены. Теперь: команда → приглашение → проверка обоих
// признаков, до ATTEMPTS раз; не вышло — SwitchDetachError.
//
// Порт и VLAN — на коммутаторе УСТРОЙСТВА (там же их меняет connectToMws).
// Команды и разбор — Zyxel ZyNOS (GS2210), он же на всех стендах.
import { TelnetConnection } from './telnetClassEthernet.js';
import { getManagmentID } from './getManagmentID.js';

const ATTEMPTS = 3;
const ANSWER_MS = 8000;
// Приглашение ZyNOS: «GS2210-48# ESC7», «GS2210-48(config)# ESC7»
const PROMPT = /#\s*(?:\x1b7)*\s*$/;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

export class SwitchDetachError extends Error {}

// Режим порта в выводе «show vlan <id>»: 'Untagged' | 'Tagged' | null (не
// участник). Таблицы нет — ошибка: «не участник» утверждать нельзя.
export function portInVlan(out, vlan, port) {
  if (!new RegExp(`VLAN ID\\s*:\\s*${vlan}\\b`, 'i').test(out) || !/Port Information\s+Mode/i.test(out)) {
    throw new Error(`cannot read members of VLAN ${vlan}`);
  }
  for (const m of out.matchAll(/^[ \t]*(\d[\d, \t-]*?)[ \t]+(Untagged|Tagged)\b/gim)) {
    for (const part of m[1].split(',')) {
      const [from, to = from] = part.split('-').map(s => Number(s.trim()));
      if (port >= from && port <= to) return m[2];
    }
  }
  return null;
}

async function openSession(host) {
  const conn = new TelnetConnection(host, process.env.SWITCH_LOGIN, process.env.SWITCH_PASSWORD);
  try {
    await conn.connect();
    await sleep(1500); // вход (логин, пароль) ещё идёт
    const run = async (cmd) => {
      const raw = await conn.connection.send(cmd, { waitFor: PROMPT, sendTimeout: ANSWER_MS });
      if (!PROMPT.test(raw)) throw new Error(`no answer to "${cmd}"`);
      const out = String(raw).replace(/\x1b7/g, '');
      const refused = out.match(/^\s*%.*$/m);
      if (refused) throw new Error(`"${cmd}" → ${refused[0].trim()}`);
      return out;
    };
    await run('');
    return { run, end: () => conn.end() };
  } catch (err) {
    await conn.end();
    throw err;
  }
}

// null — порт отключён; иначе текст, что осталось
async function leftover(run, { port, ownVlan, routerVlan, routerName }) {
  const left = [];
  const pvid = (await run(`show interfaces config ${port}`)).match(/PVID\s*:\s*(\d+)/i)?.[1];
  if (!pvid) throw new Error(`cannot read PVID of port ${port}`);
  if (pvid !== ownVlan) left.push(`PVID is ${pvid}, expected ${ownVlan}`);
  const mode = portInVlan(await run(`show vlan ${routerVlan}`), routerVlan, Number(port));
  if (mode) left.push(`still in VLAN ${routerVlan} of ${routerName} (${mode})`);
  return left.length ? left.join('; ') : null;
}

// device, router — записи devices.json
export async function detachSwitchPort(device, router) {
  const port = String(device.switchPortLan ?? '').trim();
  const ownVlan = String(device.vlanLocal ?? '').trim();
  const routerVlan = String(router.vlanLocal ?? '').trim();
  const host = getManagmentID(process.env.SWITCH_IPs)[device.switchID];
  const bad = !/^\d+$/.test(port) ? `${device.hwId}: switchPortLan is not set`
    : !/^\d+$/.test(ownVlan) ? `${device.hwId}: vlanLocal is not set`
    : !/^\d+$/.test(routerVlan) ? `${router.hwId}: vlanLocal is not set`
    : ownVlan === routerVlan ? `${device.hwId} and ${router.hwId} have the same vlanLocal ${ownVlan}`
    : !host ? `${device.hwId}: switch #${device.switchID} is not in SWITCH_IPs` : null;
  if (bad) throw new SwitchDetachError(`Switch port was not restored: ${bad}`);

  let problem;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    let session = null;
    try {
      session = await openSession(host);
      const { run } = session;
      for (const cmd of [
        'configure',
        `interface port-channel ${port}`, `pvid ${ownVlan}`, 'exit',
        `vlan ${routerVlan}`, `forbidden ${port}`, 'exit',
        'exit',
      ]) await run(cmd);
      await sleep(1000);
      problem = await leftover(run, { port, ownVlan, routerVlan, routerName: router.hwId });
    } catch (err) {
      problem = err.message;
    } finally {
      await session?.end();
    }
    if (!problem) {
      console.log(`✅ Switch ${host}: port ${port} (${device.hwId}) is in its own VLAN ${ownVlan}, not in VLAN ${routerVlan} of ${router.hwId} (checked, attempt ${attempt})`);
      return;
    }
    console.warn(`⚠️ Switch ${host}: port ${port} (${device.hwId}) detach attempt ${attempt}/${ATTEMPTS}: ${problem}`);
    if (attempt < ATTEMPTS) await sleep(3000);
  }
  throw new SwitchDetachError(`Switch ${host}, port ${port}: ${device.hwId} could not be confirmed as disconnected from ${router.hwId} — ${problem}. ` +
    'Retry, or check the port on the switch');
}
