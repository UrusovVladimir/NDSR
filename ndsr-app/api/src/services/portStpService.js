// services/portStpService.js — STP на порту LAN-коммутатора устройства.
//
// Зачем: роутеры объединили в один L2-домен (EoIP/GRE в bridge и т.п.) —
// BPDU коммутатора уходит в порт одного роутера и возвращается через порт
// другого. Порты в разных VLAN, петли нет, но RSTP коммутатора (одно дерево
// на все VLAN) видит свой же BPDU и блокирует порт с бОльшим номером —
// доступ к устройству пропадает. Выключенный на порту STP: коммутатор BPDU
// туда не шлёт и пришедшие не учитывает.
//
// Порт — device.switchPortLan на коммутаторе device.switchID (SWITCH_IPs).
// Команды — wan_types.json, setting "stpPortOff" / "stpPortOn" (как
// onVlanPVID и др.); без них — Zyxel ZyNOS (GS2210, RSTP), в режиме
// configure: no spanning-tree <port> | spanning-tree <port>. В
// running-config порт с STP — строка «spanning-tree <port>» (show
// running-config interface port-channel <port>), по ней и проверяем.
// Конфигурацию коммутатора портал не сохраняет (как и VLAN): после
// перезагрузки коммутатора STP вернётся — reconcile нет, флаг в devices.json
// (device.stpOff) показывает, что портал выключал.
//
// Заводской сброс устройства (resetService) включает STP обратно.
import { getDeviceById, devices, saveConfig, wanTypes } from '../devices.js';
import { getIO } from '../state/io.js';
import { TelnetConnection } from '../actions/telnetClassEthernet.js';
import { getManagmentID } from '../actions/getManagmentID.js';

const promptRegex = /.*[# ]/i;
const DEFAULT_COMMANDS = {
  stpPortOff: ['no spanning-tree {port}'],
  stpPortOn: ['spanning-tree {port}'],
};
// Ответ ZyNOS на неверную команду
const CLI_ERROR = /invalid|unknown|incomplete|error|not found/i;

const commandsFor = (setting) =>
  wanTypes.find(w => w.setting === setting)?.commands?.length
    ? wanTypes.find(w => w.setting === setting).commands
    : DEFAULT_COMMANDS[setting];

export const isPortStpOff = (deviceId) => !!getDeviceById(deviceId)?.stpOff;

// enabled=false — выключить STP на порту, true — включить
export async function setPortStp(deviceId, enabled, { reason = 'manual' } = {}) {
  const device = getDeviceById(deviceId);
  if (!device) throw new Error(`Device ${deviceId} not found`);
  const port = String(device.switchPortLan || '').trim();
  if (!/^\d+$/.test(port)) throw new Error(`${device.hwId}: no LAN switch port (switchPortLan)`);
  const host = getManagmentID(process.env.SWITCH_IPs)[String(device.switchID || '1')];
  if (!host) throw new Error(`${device.hwId}: switch #${device.switchID} is not in SWITCH_IPs`);

  const setting = enabled ? 'stpPortOn' : 'stpPortOff';
  const cmds = commandsFor(setting).map(c => c.replace('{port}', port));
  const conn = new TelnetConnection(host, process.env.SWITCH_LOGIN, process.env.SWITCH_PASSWORD);
  await conn.connect();
  try {
    await conn.executeCommand('configure', null, promptRegex);
    for (const cmd of cmds) {
      const out = String(await conn.executeCommand(cmd, null, promptRegex) || '');
      if (CLI_ERROR.test(out)) throw new Error(`switch ${host}: "${cmd}" → ${out.trim().slice(0, 200)}`);
      await new Promise(r => setTimeout(r, 300));
    }
    await conn.executeCommand('exit', null, promptRegex);
    // Проверка по running-config; не прочитали — не ошибка (применено)
    try {
      const cfg = String(await conn.executeCommand(`show running-config interface port-channel ${port}`, null, /[#>]\s*$/) || '');
      const on = new RegExp(`^\\s*spanning-tree\\s+${port}\\s*$`, 'm').test(cfg);
      if (on !== enabled) throw new Error(`switch ${host}: port ${port} STP is still ${on ? 'on' : 'off'} after the change`);
    } catch (err) {
      if (/still/.test(err.message)) throw err;
      console.warn(`🌳 ${device.hwId}: cannot verify STP on port ${port}: ${err.message}`);
    }
  } finally {
    await conn.end();
  }

  if (!!device.stpOff !== !enabled) {
    if (enabled) delete device.stpOff;
    else device.stpOff = true;
    saveConfig(process.env.DEVICES_CONFIG_PATH, devices);
  }
  console.log(`🌳 ${device.hwId}: STP ${enabled ? 'on' : 'off'} on switch ${host} port ${port} (${reason})`);
  getIO()?.emit('device:portStp', { deviceId: String(device.id), stpOff: !enabled });
  return !enabled;
}
