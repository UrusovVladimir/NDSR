// services/modeOps.js — смена режима и MWS-подключение как операции, без
// привязки к сокету. Их вызывают socket-обработчики портала
// (socket/handlers/mode.js) и внешний REST API (api/v1, docs/api/README.md).
//
// actor — кто выполняет: { userId }. userId — ключ брони (проверки
// requireLinkAccess), источник паролей брони (getPasswordCandidates,
// resolveRouterPassword). У портала — socket.userId, у API — `api:<токен>`.
//
// io — куда слать события прогресса и итога (device:modeChangeProgress,
// device:modeChangeResult, device:mwsOperationProgress, device:modeUpdated…).
// Окна прогресса портала слушают их всегда, кто бы ни запустил операцию;
// API передаёт обёртку над io, которая ещё и пишет события в журнал задачи
// (api/v1/jobs.js).
//
// Отказ ДО любых изменений на устройстве — исключение OpRefused (code,
// status — для HTTP). После старта (onStarted) операция ошибок наружу не
// бросает: changeMode возвращает { success, ... }, mwsConnection — бросает
// обычную ошибку, уже отправив прогресс 'error' (как было в обработчике).
import { getDeviceById, getParamRouter, getDevicePassword } from '../devices.js';
import { isApSwitchOn, isRelay } from '../utils/deviceFlags.js';
import MWSConnectionManager from '../actions/mwsConnectionManager.js';
import { applyWanChange } from './wanService.js';
import { connectToMws } from '../actions/connectToMws.js';
import { makeAuthenticatedRequest } from '../actions/athentication.js';
import {
  changeSystemMode,
  checkDeviceMode,
  disconnectAndChangeToRouter,
  ensureExtenderMac
} from '../actions/changeModeType.js';
import { currentModes } from '../state/modes.js';
import { deviceBookings } from '../state/bookings.js';
import { dailyPasswords } from '../state/passwords.js';
import { deviceStatusCache } from '../state/statusCache.js';
import {
  isAuthCoolingDown,
  setAuthCooldown,
  clearAuthCooldown,
  getPasswordCandidates,
  isAuthError,
  tryWithPasswords,
  resolveRouterPassword
} from './passwordService.js';
import {
  getDeviceUrl,
  getDeviceStatusWithMode,
  checkAndUpdateDeviceStatusImmediately,
  waitForOnline
} from './statusService.js';
import { sendMwsProgress, sendModeChangeProgress } from './progress.js';
import { requireLinkAccess } from './bookingService.js';
import { finishApDisconnect } from './linkService.js';
import { isInLanWanChain, consumersOf } from './lanWanService.js';
import {
  SWITCH_A_MESSAGE,
  getSwitchPosition,
  recordSwitchPosition,
  detectSwitchPosition
} from './switchPosition.js';

const universalPromptRegex = /.*/i;

// Отказ до старта операции. code — машинный код для API (docs/api/README.md),
// status — HTTP-статус, eventMessage — текст в device:modeChangeResult, если
// он отличается от ответа инициатору.
export class OpRefused extends Error {
  constructor(message, { code = 'refused', status = 409, eventMessage = null } = {}) {
    super(message);
    this.name = 'OpRefused';
    this.code = code;
    this.status = status;
    this.eventMessage = eventMessage;
  }
}

// requireLinkAccess сверяет владельца брони с socket.userId (feature/portal-auth)
// или socket.clientIp (NDSRv2, 77/78) — отдаём оба поля, чтобы файл без правок
// переносился патчем (docs/api/README.md, «Перенос на другие ветки»)
const linkActor = (actor) => ({ userId: actor.userId, clientIp: actor.userId });

// Ошибки requireLinkAccess / requireNotRival → коды API
function accessRefusal(err) {
  const msg = err.message || String(err);
  if (/not booked/i.test(msg)) return new OpRefused(msg, { code: 'not_booked', status: 403 });
  if (/booked by another user/i.test(msg)) return new OpRefused(msg, { code: 'booked_by_other', status: 403 });
  if (/rival/i.test(msg)) return new OpRefused(msg, { code: 'rival_device', status: 403 });
  return new OpRefused(msg, { code: 'forbidden', status: 403 });
}

// ============================================================
// Смена режима (device:changeMode)
// ============================================================
// data: { deviceId, mode, routerId, password, routerPassword, action,
//         extenderPasswordMode, extenderPassword } — как у device:changeMode.
// mode: router | extender | extender_connect | extender_disconnect.
// onStarted() — проверки пройдены, на устройстве начинаются изменения
// (портал отвечает ack { async: true }).
// Возвращает { success, mode, routerId, message, warning, online } или
// { success: false, error }. Отказ до старта — throw OpRefused (событие
// device:modeChangeResult уже отправлено: окно прогресса портала его ждёт).
export async function changeMode(io, actor, data, { onStarted = () => {} } = {}) {
  const { deviceId, password, routerPassword, action, extenderPasswordMode, extenderPassword } = data || {};
  let { mode, routerId } = data || {};

  const resultEvent = (success, extra) =>
    io.emit('device:modeChangeResult', { deviceId, success, ...extra, timestamp: Date.now() });
  const refuse = (message, opts = {}) => {
    resultEvent(false, { error: opts.eventMessage || message });
    return new OpRefused(message, opts);
  };

  let started = false;
  try {
    if (!getDeviceById(deviceId)) throw refuse(`Device ${deviceId} not found`, { code: 'not_found', status: 404 });

    // Relay (LTE-мост) — режим постоянный; к relay экстендер не подключить
    if (isRelay(getDeviceById(deviceId))) {
      throw refuse('Relay mode is permanent — the mode of this device cannot be changed', { code: 'relay_permanent' });
    }
    if (routerId && isRelay(getDeviceById(routerId))) {
      throw refuse('A relay cannot be used as the router for an extender', { code: 'router_is_relay', status: 400 });
    }

    // Подключённый экстендер нельзя просто перевести в router/extender:
    // связка (порт свича в VLAN роутера, пробросы, mws_links) осталась бы,
    // а портал считал бы устройство роутером (77, 2312 → 2710, 29.10.2026).
    // router — через отключение от роутера; extender без роутера — отказ
    const linkedNow = currentModes.get(String(deviceId));
    if ((mode === 'router' || mode === 'extender') && linkedNow?.mode === 'extender_connect' && linkedNow.routerId) {
      const routerName = getDeviceById(linkedNow.routerId)?.hwId || linkedNow.routerId;
      if (mode === 'extender') {
        throw refuse(`The device is connected to ${routerName} — disconnect it first (it then becomes a router), or use Restore`,
          { code: 'connected_to_router' });
      }
      console.log(`🔀 ${deviceId}: router requested while connected to ${routerName} — running extender_disconnect`);
      mode = 'extender_disconnect';
      routerId = String(linkedNow.routerId);
    }

    console.log(`🔄 Processing mode change: ${mode} for device ${deviceId}, action: ${action}, by ${actor.userId}`);

    // 🔒 S7: смена режима — только владелец брони; для extender_connect/
    // extender_disconnect ещё и роутер (см. requireLinkAccess)
    try {
      const linked = mode === 'extender_connect' || mode === 'extender_disconnect';
      requireLinkAccess(linkActor(actor), deviceId, linked ? routerId : null, {
        disconnect: mode === 'extender_disconnect'
      });
    } catch (err) {
      console.warn(`🔒 Mode change denied for ${deviceId}: ${err.message}`);
      const r = accessRefusal(err);
      throw refuse(r.message, { code: r.code, status: r.status });
    }

    // Звено схемы «LAN как WAN» в extender не переводим: схема держится на
    // режиме router (LAN/WAN) — сначала разобрать
    if (isInLanWanChain(deviceId)) {
      throw refuse('The device is part of a WAN chain (router LAN as WAN) — dismantle the chain first', { code: 'wan_chain' });
    }

    // 🛡 Guard: аппаратный AP-переключатель — софт-смена режима невозможна
    // (прошивка отдаёт 404 на /rci/system/mode, проверено на KN-4310).
    // Сценарии для таких устройств идут через другие операции (MWS-подключение и т.п.)
    const guardDevice = getDeviceById(deviceId);
    if (guardDevice && isApSwitchOn(guardDevice)) {
      console.warn(`🛡 Mode change blocked for ${deviceId}: hardware switch controls mode`);
      throw refuse(getSwitchPosition(deviceId) === 'router'
        ? 'Mode is set by the hardware switch — software mode change is not possible. ' + SWITCH_A_MESSAGE
        : 'Mode is set by the hardware switch — software mode change is not possible. ' +
          'To connect it to a router use MWS Connect.', { code: 'hardware_switch' });
    }

    // 🛡 B18: cooldown после полного провала авторизации — не долбим устройство,
    // иначе анти-брутфорс Keenetic временно блокирует IP сервера
    if (isAuthCoolingDown(deviceId)) {
      console.warn(`🔑 Auth cooldown for ${deviceId}`);
      throw refuse('Authentication cooldown — try again in a minute', { code: 'auth_cooldown', status: 429 });
    }

    // 🔑 Подбор рабочего пароля ДО операции и ДО любых изменений на устройстве.
    // Фронт обычно шлёт daily, устройство может иметь индивидуальный пароль.
    // Проверяем РЕАЛЬНО через защищённый эндпоинт (makeAuthenticatedRequest):
    // при 401 идёт полный auth-флоу — фейковый ALREADY_AUTHENTICATED здесь
    // невозможен, в отличие от keeneticAuth. Сессия кэшируется —
    // changeSystemMode её переиспользует.
    let workingPassword = password;
    let authConfirmed = false;
    let probeNetworkError = null;
    {
      const explicit = password ? { [deviceId]: password } : {};
      const candidates = getPasswordCandidates(deviceId, actor.userId, explicit);
      const authUrl = getDeviceUrl(deviceId, 'auth');
      try {
        const probe = await tryWithPasswords(candidates, async (candidate) => {
          await makeAuthenticatedRequest(authUrl, 'admin', candidate, '/rci/show/system/mode', 'GET');
          return true;
        });
        if (probe.result) {
          workingPassword = probe.password;
          authConfirmed = true;
          clearAuthCooldown(deviceId);
          console.log(`🔑 Working password for ${deviceId} (source: ${probe.source})`);
        }
      } catch (e) {
        // не-auth ошибка (сеть/таймаут) прерывает перебор
        probeNetworkError = e;
        console.warn(`⚠️ Auth probe error (not auth): ${e.message}`);
      }
    }

    // 🔑 Устройство недоступно — пароли не проверены, cooldown не ставим
    // (он для отказов авторизации, а не для сети)
    if (probeNetworkError) {
      const msg = `Device is unreachable — mode change aborted before any changes: ${probeNetworkError.message}`;
      console.error(`🔑 ${msg} (${deviceId})`);
      throw refuse(msg, { code: 'device_unreachable', status: 502 });
    }

    // 🔑 Без подтверждённой авторизации НЕ ТРОГАЕМ устройство.
    // Раньше wan_off успевал отработать, а смена режима падала по auth —
    // устройство оставалось в router-режиме без аплинка
    if (!authConfirmed) {
      setAuthCooldown(deviceId);
      const msg = 'Authentication failed for all password candidates — mode change aborted before any changes';
      console.error(`🔑 ${msg} (${deviceId})`);
      throw refuse('Authentication failed — check device password', { code: 'auth_failed', status: 401, eventMessage: msg });
    }

    // 🔑 MWS: пароль роутера — ручной или с самого роутера, проверен на нём
    // до любых изменений. Отключению он не нужен (fullDisconnect работает
    // с паролем экстендера).
    let finalRouterPassword = null;
    // Пароль экстендера перед сменой режима: по умолчанию — пароль роутера
    // (проверенный на нём), 'custom' — выбранный пользователем
    let extenderPasswordToSet = null;
    if (mode === 'extender_connect') {
      try {
        finalRouterPassword = await resolveRouterPassword(routerId, actor.userId, routerPassword || null);
        if (extenderPasswordMode === 'custom') {
          if (typeof extenderPassword !== 'string' || extenderPassword.length < 4) {
            throw new OpRefused('Extender password must be at least 4 characters', { code: 'bad_request', status: 400 });
          }
          extenderPasswordToSet = extenderPassword;
        } else {
          extenderPasswordToSet = finalRouterPassword;
        }
        // MAC экстендера нужен, чтобы найти его у роутера; проверяем до WAN off
        const ext = getDeviceById(deviceId);
        await ensureExtenderMac(ext, ext.checkDeviceMode || ext.checkUrl || ext.URL, workingPassword);
      } catch (err) {
        console.warn(`🔑 Mode change aborted for ${deviceId}: ${err.message}`);
        throw refuse(err.message, err instanceof OpRefused
          ? { code: err.code, status: err.status }
          : { code: 'router_auth_failed', status: 409 });
      }
    }

    started = true;
    onStarted();

    // 🔧 B9: optimistic-мутация currentModes ДО операции удалена.
    // Провал операции (MWS/сеть/ребут) оставлял currentModes в состоянии,
    // которого у устройства нет, а новые клиенты (sendInitData →
    // syncMwsStatusesToClient) видели «connected» для несостоявшегося
    // подключения. Единственная мутация — после успеха (ниже).
    deviceStatusCache.delete(deviceId);

    sendModeChangeProgress(io, deviceId, 10, 'initializing');

    const device = getDeviceById(deviceId);
    sendModeChangeProgress(io, deviceId, 30, 'applying_config');

    const targetUrl = device.checkDeviceMode || device.checkUrl || device.URL;

    if (action === 'wan_off') {
      console.log(`🔧 Выключаем WAN интерфейс для устройства ${deviceId}`);
      sendModeChangeProgress(io, deviceId, 35, 'wan_off');
      try {
        // Выключение WAN + сохранение фактического состояния портов
        const wanResult = await applyWanChange(io, deviceId, null);
        if (wanResult.status === 'partial') {
          console.warn(`⚠️ WAN выключен частично для ${deviceId}: ${wanResult.message}`);
        } else {
          console.log(`✅ WAN интерфейс выключен для ${deviceId}`);
        }
      } catch (wanError) {
        console.warn(`⚠️ Ошибка при выключении WAN: ${wanError.message}`);
      }
    }

    let result;
    switch (mode) {
      case 'router':
        result = await changeSystemMode(deviceId, null, 'router', workingPassword, null, io, 'direct', targetUrl);
        break;
      case 'extender':
        result = await changeSystemMode(deviceId, null, 'extender', workingPassword, null, io, 'direct', targetUrl);
        break;
      case 'extender_connect':
        result = await changeSystemMode(deviceId, routerId, 'extender', workingPassword, finalRouterPassword, io, 'direct', targetUrl, {
          extenderPassword: extenderPasswordToSet,
          extenderPasswordSource: extenderPasswordMode === 'custom' ? 'custom' : 'router'
        });
        break;
      case 'extender_disconnect':
        result = await disconnectAndChangeToRouter(deviceId, routerId, workingPassword, null, io, 'router', targetUrl);
        break;
      default:
        throw new Error(`Unknown mode: ${mode}`);
    }

    if (!result.success) {
      sendModeChangeProgress(io, deviceId, 0, 'error');
      resultEvent(false, { error: result.message });
      return { success: false, error: result.message };
    }

    // 🔧 W1+W3: changeSystemMode УЖЕ дождалась загрузки и сама отправила
    // прогресс (60 rebooting → 80 waiting_online → 95 finalizing).
    // Здесь только короткая верификация и финальный 100%.
    // НЕ эмитим 60/80 повторно — иначе модалка откатится с Finalizing назад!
    let finalMode = mode;
    let finalRouterId = null;
    if (mode === 'extender_disconnect') {
      finalMode = isApSwitchOn(device) ? 'extender' : 'router';
    } else if (mode === 'extender_connect') {
      finalRouterId = routerId;
    }

    currentModes.set(deviceId, { mode: finalMode, routerId: finalRouterId, timestamp: Date.now() });
    console.log(`💾 Final mode saved for device ${deviceId}:`, { mode: finalMode, routerId: finalRouterId });

    // 🔧 W1: пауза МЕЖДУ проверками, а не перед первой; каждый ответ
    // шлём в таблицу/модалку — раньше inline-fetch молчал
    const deviceOnline = await waitForOnline(deviceId, {
      attempts: 10,
      intervalMs: 3000,
      onStatus: (status) => io.emit('device:status', { deviceId, status })
    });

    if (deviceOnline) {
      console.log(`✅ Device ${deviceId} is back online!`);
      sendModeChangeProgress(io, deviceId, 95, 'finalizing');
      // Небольшая пауза на полную загрузку API после первого 200
      await new Promise(resolve => setTimeout(resolve, 3000));
      sendModeChangeProgress(io, deviceId, 100, 'completed');
    } else {
      console.warn(`⚠️ Device ${deviceId} did not come back online within timeout`);
      sendModeChangeProgress(io, deviceId, 100, 'completed_with_warning');
    }

    io.emit('device:modeUpdated', {
      deviceId,
      mode: finalMode,
      routerId: finalRouterId,
      action,
      success: true,
      message: result.message,
      source: 'mode_change'
    });

    if (mode === 'extender_connect' || mode === 'extender_disconnect') {
      io.emit('device:mwsStatusUpdated', {
        deviceId,
        routerId,
        status: mode === 'extender_connect' ? 'connected' : 'disconnected',
        timestamp: Date.now()
      });
    }

    // 🎯 B3: финальный результат операции — событием, у обеих веток
    resultEvent(true, {
      mode: finalMode,
      routerId: finalRouterId,
      action,
      message: result.message,
      warning: result.warning
    });

    return {
      success: true,
      mode: finalMode,
      routerId: finalRouterId,
      message: result.message,
      warning: result.warning || null,
      online: deviceOnline
    };
  } catch (error) {
    if (error instanceof OpRefused) throw error;
    console.error('❌ Error in changeMode:', error);
    if (deviceId) {
      sendModeChangeProgress(io, deviceId, 0, 'error');
      // 🎯 B3: итог только событием (ack уже использован в начале)
      resultEvent(false, { error: error.message });
    }
    // Непредвиденная ошибка до старта — инициатор ещё ждёт ответа
    if (!started) throw error;
    return { success: false, error: error.message };
  }
}

// ============================================================
// MWS-подключение коммутатором (device:mwsConnected)
// ============================================================
// Для устройств, которые к роутеру подключаются без смены режима: AP с
// аппаратным переключателем и relay (connectsBySwitchOnly).
// data: { deviceId, routerId, action: 'connect'|'disconnect', routerPassword }.
// Возвращает { ok: true } или { ok: false, partial: true, error } (коммутатор
// перенастроен, но пробросы не удались). Отказ до старта — OpRefused, ошибка
// после старта — обычное исключение (прогресс 'error' уже отправлен).
export async function mwsConnection(io, actor, data, { onStarted = () => {} } = {}) {
  const { deviceId, routerId, action, routerPassword } = data || {};

  console.log('🔗 MWS Connection request received:', {
    deviceId, routerId, action, manualRouterPassword: !!routerPassword, by: actor.userId
  });

  if (!deviceId || !routerId) {
    throw new OpRefused('Missing required parameters: deviceId or routerId', { code: 'bad_request', status: 400 });
  }
  if (action !== 'connect' && action !== 'disconnect') {
    throw new OpRefused(`Unknown MWS action: ${action}`, { code: 'bad_request', status: 400 });
  }

  const device = getDeviceById(deviceId);
  const router = getParamRouter(routerId);
  if (!device) throw new OpRefused(`Device with ID ${deviceId} not found`, { code: 'not_found', status: 404 });
  if (!router) throw new OpRefused(`Router with ID ${routerId} not found`, { code: 'router_not_found', status: 404 });

  // 🔒 S7: экстендер и роутер — в брони пользователя (см. requireLinkAccess)
  try {
    requireLinkAccess(linkActor(actor), deviceId, routerId, { disconnect: action === 'disconnect' });
  } catch (err) {
    console.warn(`🔒 MWS ${action} denied for ${deviceId} -> ${routerId}: ${err.message}`);
    throw accessRefusal(err);
  }

  console.log('✅ Found devices:', {
    device: device.hwId, router: router.hwId, deviceType: device.type, hwType: device.hwType, action
  });

  // Подключаются так только устройства без смены режима: AP с аппаратным
  // переключателем и relay. Роутером может быть только роутер (не relay).
  if (action === 'connect') {
    if (isRelay(router) || router.type !== 'router') {
      throw new OpRefused(`${router.hwId}: only a router can be the MWS controller`, { code: 'router_is_relay', status: 400 });
    }
    // Relay — либо WAN роутера (Router LAN / Relay), либо точка в его LAN
    if (isRelay(device)) {
      const wanOf = consumersOf(deviceId)[0];
      if (wanOf) {
        throw new OpRefused(`${device.hwId} is used as WAN of ${getDeviceById(wanOf)?.hwId || wanOf} — disconnect it there first (WAN Settings → Dismantle)`, { code: 'wan_chain' });
      }
      if (!device.switchID || !device.switchPortLan || !device.vlanLocal) {
        throw new OpRefused(`${device.hwId}: switchID, switchPortLan and vlanLocal must be set in devices.json`, { code: 'device_config' });
      }
    }
    // Уже подключён к другому роутеру — сначала отключить
    const cur = currentModes.get(String(deviceId));
    if (cur?.mode === 'extender_connect' && cur.routerId && String(cur.routerId) !== String(routerId)) {
      throw new OpRefused(`${device.hwId} is already connected to ${getDeviceById(cur.routerId)?.hwId || cur.routerId} — disconnect it first`, { code: 'connected_to_router' });
    }
  }

  // 🔑 MWS: пароль роутера — ручной или с самого роутера, проверен на нём.
  // disconnect пароль роутера не использует (снятие VLAN и пробросов).
  let finalRouterPassword = null;
  if (action !== 'disconnect') {
    try {
      finalRouterPassword = await resolveRouterPassword(routerId, actor.userId, routerPassword || null);
    } catch (err) {
      console.warn(`🔑 MWS ${action} aborted for ${deviceId} -> ${routerId}: ${err.message}`);
      throw new OpRefused(err.message, { code: 'router_auth_failed' });
    }
  }

  try {
    // 🔀 Аппаратный переключатель в положении A (Router): по MWS не подключить —
    // проверяем на самом устройстве до любых изменений (свитч, пробросы).
    // Не удалось спросить — решаем по последнему известному положению.
    if (action === 'connect' && isApSwitchOn(device)) {
      const position = await detectSwitchPosition(io, deviceId, { clientIp: actor.userId })
        ?? getSwitchPosition(deviceId);
      if (position === 'router') {
        console.warn(`🔀 MWS connect refused for ${deviceId}: switch in position A (Router)`);
        sendMwsProgress(io, deviceId, 0, 'error', SWITCH_A_MESSAGE);
        throw new OpRefused(SWITCH_A_MESSAGE, { code: 'switch_position_a' });
      }
    }

    // ✅ ПАРОЛЬ УСТРОЙСТВА — конфиг приоритетнее брони
    // (бронь могла пережить смену пароля; конфиг всегда актуален)
    const devicePassword = getDevicePassword(deviceId)
      || deviceBookings.get(deviceId)?.accessPassword
      || dailyPasswords.today.value;

    // MAC нужен, чтобы найти устройство в DHCP/ARP роутера (правило в его
    // контейнере, сверка пробросов). Пусто — читаем с устройства, пока оно
    // ещё в своём VLAN. Не вышло — подключаем, но веб через портал не
    // заработает, пока MAC не задан в devices.json.
    if (action === 'connect' && isRelay(device)) {
      try {
        await ensureExtenderMac(device, device.checkDeviceMode || device.checkUrl || device.URL, devicePassword);
      } catch (err) {
        console.warn(`⚠️ ${device.hwId}: ${err.message}`);
      }
    }

    onStarted();

    const mwsData = { deviceId, routerId, action, routerPassword: finalRouterPassword };
    // 🔒 S5: пароль не должен попадать в логи в открытом виде
    console.log('🔧 Calling connectToMws with data:', { ...mwsData, routerPassword: mwsData.routerPassword ? '***' : undefined });

    sendMwsProgress(io, deviceId, 10, 'initializing');
    sendMwsProgress(io, deviceId, 20, 'switch_config');
    await connectToMws(mwsData, universalPromptRegex);
    console.log('✅ connectToMws completed successfully');
    sendMwsProgress(io, deviceId, 40, 'switch_config');

    if (action === 'connect') {
      currentModes.set(deviceId, { mode: 'extender_connect', routerId, timestamp: Date.now() });
      console.log(`🔧 Режим устройства ${deviceId} обновлен: extender_connect к роутеру ${routerId}`);
      io.emit('device:modeUpdated', {
        deviceId, mode: 'extender_connect', routerId, timestamp: Date.now(), source: 'mws_connect'
      });
      // ✅ НЕМЕДЛЕННАЯ ПРОВЕРКА СТАТУСА
      setTimeout(() => { checkAndUpdateDeviceStatusImmediately(io, deviceId); }, 2000);
    }

    // Коммутатор к этому моменту уже перенастроен, поэтому ошибка пробросов
    // не откатывает режим, но и не глотается: ответ уходит с ошибкой.
    // disconnect продолжает ребут и смену режима — линк снят физически,
    // запись в mwsLinks остаётся, повторный disconnect дочистит правила.
    let portForwardError = null;
    try {
      if (action === 'disconnect') {
        ({ portForwardError } = await finishApDisconnect(deviceId, routerId,
          (progress, step) => sendMwsProgress(io, deviceId, progress, step)));
      } else {
        console.log(`🔧 Setting up port forwarding for device ${deviceId} -> router ${routerId}`);
        sendMwsProgress(io, deviceId, 50, 'port_forwarding');
        if (isApSwitchOn(device)) sendMwsProgress(io, deviceId, 60, 'ap_config');
        await MWSConnectionManager.setupMWSConnection(deviceId, routerId, devicePassword, finalRouterPassword);
        sendMwsProgress(io, deviceId, 80, 'port_forwarding');
        console.log(`🔗 Successfully connected device ${deviceId} to router ${routerId}`);
        recordSwitchPosition(io, deviceId, 'extender');
      }
    } catch (error) {
      portForwardError = error;
      console.error('❌ Port forwarding operations error:', error);
    }

    if (portForwardError) {
      sendMwsProgress(io, deviceId, 0, 'error', portForwardError.message);
    } else {
      sendMwsProgress(io, deviceId, 95, 'verification');
      sendMwsProgress(io, deviceId, 100, 'completed');
    }

    try {
      if (getDeviceById(deviceId)) {
        const immediateStatus = await getDeviceStatusWithMode(deviceId);
        console.log(`📊 Device status after MWS ${action}: ${immediateStatus}`);
        io.emit('device:status', { deviceId, status: immediateStatus });
      }
    } catch (statusError) {
      console.log(`⚠️ Quick status check failed: ${statusError.message}`);
    }

    io.emit('device:mwsStatusUpdated', {
      deviceId,
      routerId,
      status: action === 'disconnect' ? 'disconnected' : 'connected',
      timestamp: Date.now()
    });

    io.emit('device:modeUpdated', {
      deviceId,
      mode: action === 'disconnect' ? (isApSwitchOn(device) ? 'extender' : 'router') : 'extender_connect',
      routerId: action === 'disconnect' ? null : routerId,
      timestamp: Date.now(),
      source: `mws_${action}`
    });

    if (portForwardError) {
      const error = action === 'disconnect'
        ? `Switch disconnected, but port forwarding cleanup failed: ${portForwardError.message} — retry disconnect to clean up`
        : `Switch connected, but port forwarding setup failed: ${portForwardError.message} — device is not reachable via portal, retry connect`;
      return { ok: false, partial: true, error };
    }
    return { ok: true };
  } catch (error) {
    if (error instanceof OpRefused) throw error;
    console.error('❌ MWS connection error:', error);
    sendMwsProgress(io, deviceId, 0, 'error', error.message);
    throw error;
  }
}

// ============================================================
// Режим с устройства (device:getCurrentMode)
// ============================================================
// Спрашивает режим у самого устройства (пароль: явный → кандидаты брони/
// конфига/daily), запоминает положение переключателя. Возвращает
// { mode, routerId, hasMwsConnections, baseMode }; ошибка — throw.
export async function detectMode(io, actor, deviceId, { login = 'admin', password = null } = {}) {
  const device = getDeviceById(deviceId);
  if (!device) throw new OpRefused(`Device ${deviceId} not found`, { code: 'not_found', status: 404 });
  if (!device.URL) throw new OpRefused('Device URL is not configured', { code: 'device_config' });

  const checkUrl = getDeviceUrl(deviceId, 'auth');
  const explicit = password ? { [deviceId]: password } : {};
  const candidates = getPasswordCandidates(deviceId, actor.userId, explicit);
  if (candidates.length === 0) throw new OpRefused('No password available', { code: 'auth_failed', status: 401 });

  // checkDeviceMode возвращает success:false вместо throw — auth-отказ
  // превращаем в throw (следующий кандидат), прочие неуспехи возвращаем
  const { result: modeResult, lastError } = await tryWithPasswords(candidates, async (candidate) => {
    const res = await checkDeviceMode(checkUrl, login || 'admin', candidate);
    if (!res.success && isAuthError(res)) {
      throw new Error(res.message || 'authentication failed');
    }
    return res;
  });

  if (!modeResult?.success) {
    throw new Error(lastError?.message || modeResult?.message || 'Failed to detect mode');
  }

  recordSwitchPosition(io, deviceId, modeResult.baseMode || modeResult.mode);
  // Принятый контроллером экстендер сам про связку не знает (его show/mws
  // пуст) — связку помнит портал: extender + записанная extender_connect →
  // отдаём extender_connect с роутером
  const known = currentModes.get(deviceId);
  const linked = known?.mode === 'extender_connect' && known.routerId &&
    ['extender', 'extender_connect'].includes(modeResult.mode);
  return {
    mode: linked ? 'extender_connect' : modeResult.mode,
    routerId: linked ? known.routerId : null,
    hasMwsConnections: linked || modeResult.hasMwsConnections || false,
    baseMode: modeResult.baseMode || null
  };
}
