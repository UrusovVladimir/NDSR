// services/resetService.js — заводской сброс устройства: общий для
// device:resetConfig и ночного сброса (nightlyReset).
import { getDeviceById } from '../devices.js';
import { resetConfig } from '../actions/resetConfig.js';
import { applyWanChange } from './wanService.js';
import { currentModes } from '../state/modes.js';
import { clearDevicePassword } from './bookingService.js';
import { clearFirmwareCache } from './statusService.js';
import { getActiveLink, releaseLinkInfrastructure } from './linkService.js';
import { getMwsLink } from '../state/mwsLinks.js';
import { isRival, isRelay, isApSwitchOn } from '../utils/deviceFlags.js';
import { dismantleChainOf } from './lanWanService.js';
import { getRouterLanIp, setRouterLanIp } from './routerIpService.js';
import { isPortStpOff, setPortStp } from './portStpService.js';

const WAN_OFF = '4094';

// WAN выключается на коммутаторе (оба порта у Dual WAN) — 4094 фронт
// показывает как «Not configured». Один из свичей недоступен — сохраняется
// фактическое состояние, а сбой уходит в wanError.
async function turnOffWan(io, deviceId) {
  const result = await applyWanChange(io, deviceId, WAN_OFF);
  if (result.status === 'partial') throw new Error(result.message);
}

// Порядок: MWS-связка → WAN → сброс → чистка состояния.
// Экстендер, подключённый к роутеру, сначала отвязывается: коммутатор
// и NAT возвращаются в исходное состояние; не вышло — сброс не начинается
// (иначе VLAN и пробросы остались бы висеть без записи в currentModes).
// Права на роутер проверяет вызывающий (requireLinkAccess / пропуск броней).
// Сбой выключения WAN сброс не отменяет — возвращается в wanError.
// revertRouterId — «Restore switch & reset»: роутер, к которому устройство
// подключали, указал пользователь (связка могла не записаться вовсе) — свич
// и NAT откатываются к нему, даже если портал о связке не знает.
async function factoryResetDevice(io, deviceId, { revertRouterId = null } = {}) {
  // Устройства конкурентов не сбрасываем никогда (ни вручную, ни ночью)
  if (isRival(getDeviceById(deviceId))) {
    throw new Error('Not available for rival devices.');
  }

  // Звено схемы «LAN как WAN» — схема разбирается целиком до сброса: WAN-порты
  // → 4094, подсети других звеньев назад; у сбрасываемого — только контейнер
  // (адрес вернёт сам сброс). Сбой не останавливает сброс — он в логе.
  const chain = await dismantleChainOf(io, deviceId, { reason: 'factory reset', resetIds: [deviceId] });
  if (!chain.ok) console.error(`❌ ${deviceId}: WAN chain dismantle before reset: ${chain.errors.join('; ')}`);

  const known = getActiveLink(deviceId)?.routerId || getMwsLink(deviceId)?.routerId || null;
  if (revertRouterId && String(revertRouterId) !== String(known)) {
    console.log(`🔗 ${deviceId}: restoring switch and NAT for router ${revertRouterId} (chosen by user) before reset`);
    await releaseLinkInfrastructure(deviceId, String(revertRouterId));
  }

  // Связка из currentModes; нет — незавершённое подключение (mwsLinks есть,
  // а режим не записан: подключение упало после переключения свича)
  const pending = getActiveLink(deviceId) ? null : getMwsLink(deviceId);
  if (pending?.routerId) {
    console.log(`🔗 ${deviceId}: unfinished link to ${pending.routerId} — reverting switch and NAT before reset`);
    await releaseLinkInfrastructure(deviceId, pending.routerId);
  }

  const link = getActiveLink(deviceId);
  if (link) {
    console.log(`🔗 ${deviceId} is linked to router ${link.routerId} — reverting switch and NAT before reset`);
    await releaseLinkInfrastructure(deviceId, link.routerId);
    // Связки больше нет, даже если сброс ниже упадёт
    currentModes.delete(deviceId);
    io?.emit('device:mwsStatusUpdated', {
      deviceId,
      routerId: link.routerId,
      status: 'disconnected',
      timestamp: Date.now()
    });
  }

  // Отображение «Connected to …» берётся из режима (device:modeUpdated), а
  // device:mwsStatusUpdated фронт не слушает — сообщаем режим сразу после
  // отката свича/NAT, не дожидаясь конца сброса
  emitModeReset(io, deviceId);

  let wanError = null;
  // У relay WAN-портов на свиче нет (uplink — LTE): выключать нечего
  if (isRelay(getDeviceById(deviceId))) {
    console.log(`🔌 ${deviceId} is a relay — no switch WAN to turn off`);
  } else try {
    await turnOffWan(io, deviceId);
    console.log(`🔌 WAN turned off for ${deviceId} before reset`);
  } catch (err) {
    wanError = err;
    console.error(`❌ Failed to turn off WAN for ${deviceId}: ${err.message} — resetting anyway`);
  }

  await resetConfig(deviceId);

  // Пароль после заводского сброса неактуален — чистим из конфига
  clearDevicePassword(deviceId, 'factory reset');

  // Адрес роутера после сброса заводской — заданный порталом снимаем
  if (getRouterLanIp(deviceId)) {
    try {
      await setRouterLanIp(deviceId, null, { reason: 'factory reset' });
    } catch (err) {
      console.error(`❌ ${deviceId}: router LAN IP reset: ${err.message}`);
    }
  }

  // STP на порту коммутатора выключали под конфигурацию роутера (EoIP в
  // bridge) — после сброса её нет, включаем обратно
  if (isPortStpOff(deviceId)) {
    try {
      await setPortStp(deviceId, true, { reason: 'factory reset' });
    } catch (err) {
      console.error(`❌ ${deviceId}: switch port STP restore: ${err.message}`);
    }
  }

  // Режим тоже откатывается к заводскому (router) — снимаем stale-состояние,
  // иначе портал будет считать устройство подключённым к роутеру-экстендеру
  currentModes.delete(deviceId);
  console.log(`🧹 currentModes cleared for ${deviceId} after factory reset`);
  emitModeReset(io, deviceId);

  // После сброса может откатиться и прошивка — кэш версии невалиден
  clearFirmwareCache(deviceId);

  return { wanError };
}

// Режим после заводского сброса: AP с переключателем — extender (его задаёт
// переключатель), остальные — router; связи с роутером нет
function emitModeReset(io, deviceId) {
  const device = getDeviceById(deviceId);
  io?.emit('device:modeUpdated', {
    deviceId,
    mode: isApSwitchOn(device) ? 'extender' : 'router',
    routerId: null,
    timestamp: Date.now(),
    source: 'factory_reset'
  });
}

export { factoryResetDevice };
