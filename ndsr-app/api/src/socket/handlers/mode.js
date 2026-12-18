// socket/handlers/mode.js — режимы и MWS: device:changeMode, device:getCurrentMode,
// device:disconnectExtender, device:getModeInfo, device:getMwsConnection, device:mwsConnected.
// Сами операции смены режима и MWS-подключения — services/modeOps.js (их же
// вызывает REST API, src/api/v1).
import { on } from '../wrap.js';
import { getDeviceById, getParamRouter } from '../../devices.js';
import { isApSwitchOn, connectsBySwitchOnly } from '../../utils/deviceFlags.js';
import { DisconnectManager } from '../../utils/disconnectManager.js';
import { currentModes } from '../../state/modes.js';
import { deviceStatusCache } from '../../state/statusCache.js';
import { getDeviceStatusWithMode } from '../../services/statusService.js';
import { requireLinkAccess } from '../../services/bookingService.js';
import { checkMwsForward, setDhcpReservation } from '../../services/mwsForwardService.js';
import { linkIps } from '../../state/mwsLinks.js';
import { changeMode, mwsConnection, detectMode } from '../../services/modeOps.js';

// Кто выполняет операцию — для броней и паролей (services/modeOps.js)
const actorOf = (socket) => ({ userId: socket.clientIp });

export function register(socket, io) {
  // Проверка проброса подключённого экстендера (кнопка «Check forwarding»):
  // поиск по MAC на контроллере/в LAN роутера, сохранение адреса, правила
  // хоста и CFK роутера, проверка доступности (services/mwsForwardService.js).
  // Права — как у отключения: экстендер в своей брони, роутер не в чужой.
  on(socket, 'mws:checkForward', async (data, callback) => {
    const deviceId = String(data?.deviceId || '');
    const routerId = currentModes.get(deviceId)?.routerId || null;
    requireLinkAccess(socket, deviceId, routerId, { disconnect: true });
    const result = await checkMwsForward(deviceId, { userId: socket.clientIp });
    // Статус в таблице — сразу, не дожидаясь цикла проверки статусов
    if (result.ok) {
      getDeviceStatusWithMode(deviceId)
        .then(status => io.emit('device:status', { deviceId, status }))
        .catch(() => {});
    }
    callback({ success: true, ...result });
  });

  // Закрепить / снять адрес экстендера на роутере (ip dhcp host) — по решению пользователя
  on(socket, 'mws:dhcpReservation', async (data, callback) => {
    const deviceId = String(data?.deviceId || '');
    const routerId = currentModes.get(deviceId)?.routerId || null;
    requireLinkAccess(socket, deviceId, routerId, { disconnect: true });
    const res = await setDhcpReservation(deviceId, data?.action, { userId: socket.clientIp });
    callback({ success: true, ...res });
  });

  // Адреса подключённых экстендеров (строка «Connected to … · IP»)
  on(socket, 'mws:linkIps', (callback) => callback({ success: true, ips: linkIps() }));

  on(socket, 'device:getMwsConnection', (deviceId, callback) => {
    try {
      console.log('🔗 Requested MWS connection for device:', deviceId);
      
      const modeInfo = currentModes.get(deviceId);
      
      if (modeInfo && modeInfo.mode === 'extender_connect' && modeInfo.routerId) {
        const router = getDeviceById(modeInfo.routerId);
        const connection = {
          routerId: modeInfo.routerId,
          routerName: router ? `${router.hwId} ${router.shortName}` : `Router ${modeInfo.routerId}`,
          status: 'connected',
          connectedSince: modeInfo.timestamp || Date.now(),
          signalStrength: 85
        };
        
        console.log('🔗 Found MWS connection:', connection);
        callback({ 
          success: true, 
          connection: connection 
        });
      } else {
        console.log('🔗 No MWS connection found for device:', deviceId);
        callback({ 
          success: true, 
          connection: null 
        });
      }
    } catch (error) {
      console.error('❌ Error getting MWS connection:', error);
      callback({ 
        success: false, 
        error: error.message 
      });
    }
  });

  // MWS-подключение коммутатором (AP с переключателем, relay) — services/modeOps.js
  on(socket, 'device:mwsConnected', async (data, callback) => {
    const { deviceId, routerId, action } = data || {};
    try {
      const res = await mwsConnection(io, actorOf(socket), data);
      // Фронт (DeviceDataTable handleMwsOperation) ждёт ack status:'ok' —
      // без него успешная операция уходила в reject по таймауту
      if (res.ok) return callback({ status: 'ok', action, deviceId, routerId });
      callback({ status: 'error', error: res.error, action, deviceId, routerId });
    } catch (error) {
      callback({ status: 'error', error: error.message });
    }
  }, { errorShape: 'status' });

  // Смена режима — services/modeOps.js. Ack { async: true } — когда проверки
  // пройдены и начались изменения; итог — событием device:modeChangeResult.
  // Отказ до старта: ack с ошибкой (событие сервис уже отправил).
  on(socket, 'device:changeMode', async (data, callback) => {
    console.log('СТАТУС ИЗМЕНЕНИЯ WAN ИНТЕРФЕЙСА', data?.action);
    try {
      await changeMode(io, actorOf(socket), data, {
        onStarted: () => callback({ success: true, message: 'Operation started', async: true })
      });
    } catch (error) {
      callback({ success: false, error: error.message });
    }
  });

  on(socket, 'device:getCurrentMode', async (data, callback) => {
    const { deviceId, login, password } = data || {};
    if (!deviceId) return callback({ success: false, error: 'Device ID is required' });
    try {
      const res = await detectMode(io, actorOf(socket), deviceId, { login, password });
      callback({ success: true, mode: res.mode, routerId: res.routerId, hasMwsConnections: res.hasMwsConnections });
    } catch (error) {
      callback({ success: false, error: error.message });
    }
  });

  // TODO B1 (этап 2): fetch с опцией timeout: 8000 ниже — опция не работает
  on(socket, 'device:disconnectExtender', async (data, callback) => {
    try {
      const { deviceId, routerId, password } = data;
  
      console.log(`🔧 Прямое отключение экстендера ${deviceId} от роутера ${routerId}`);

      // 🔒 S7: экстендер — своя бронь, роутер — не в чужой брони
      requireLinkAccess(socket, deviceId, routerId, { disconnect: true });
      
      // ✅ ОЧИЩАЕМ КЭШ СТАТУСА
      deviceStatusCache.delete(deviceId);
      console.log(`🧹 Очищен кэш статуса для устройства ${deviceId} при отключении экстендера`);
  
      const device = getDeviceById(deviceId);
      const router = getParamRouter(routerId);
      
      if (!device || !router) {
        throw new Error(`Устройство ${deviceId} или роутер ${routerId} не найдены`);
      }
      
      // Relay и AP с переключателем режим не меняют — их отключает
      // device:mwsConnected disconnect (порт свича назад, пробросы, ребут)
      if (connectsBySwitchOnly(device)) {
        throw new Error(`${device.hwId}: disconnect it with MWS Connection → Disconnect`);
      }
      
      // ✅ ДЛЯ ОТКЛЮЧЕНИЯ ВСЕГДА ИСПОЛЬЗУЕМ URL ЧЕРЕЗ РОУТЕР
      const routerIp = router.ip.split('/')[0];
      const disconnectUrl = `http://${routerIp}:${deviceId}`;
      console.log(`🔧 Для отключения экстендера используем URL через роутер: ${disconnectUrl}`);
      
      // Режим не трогаем до успеха fullDisconnect: раньше он удалялся здесь,
      // и при провале устройство оставалось без режима, хотя линк был жив.
      // ✅ ПЕРЕДАЕМ ПРАВИЛЬНЫЙ URL В DisconnectManager
      await DisconnectManager.fullDisconnect(deviceId, routerId, password, disconnectUrl);
  
      // ✅ ОБНОВЛЯЕМ РЕЖИМ НА router
      const newMode = isApSwitchOn(device) ? 'extender' : 'router';
      
      currentModes.set(deviceId, {
        mode: newMode,
        routerId: null,
        timestamp: Date.now()
      });
  
      // ✅ НЕМЕДЛЕННО ПРОВЕРЯЕМ СТАТУС (через прямой URL, так как теперь устройство в router)
      setTimeout(async () => {
        try {
          const directUrl = device.checkDeviceMode || device.checkUrl || device.URL;
          console.log(`🔍 Проверка статуса после отключения через прямой URL: ${directUrl}`);
          
          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), 10000);
          
          try {
            const response = await fetch(directUrl, {
              method: 'HEAD',
              signal: controller.signal,
              timeout: 8000
            });
            
            clearTimeout(timeoutId);
            const status = response.status;
            console.log(`📊 Статус устройства ${deviceId} после отключения: ${status}`);
            
            io.emit('device:status', {
              deviceId: deviceId,
              status: status
            });
          } catch (fetchError) {
            clearTimeout(timeoutId);
            console.log(`⚠️ Не удалось проверить статус после отключения:`, fetchError.message);
          }
        } catch (statusError) {
          console.log(`⚠️ Ошибка при проверке статуса:`, statusError.message);
        }
      }, 10000); // Ждем 10 секунд после отключения
  
      // ✅ ОТПРАВЛЯЕМ ОБНОВЛЕНИЕ КЛИЕНТУ
      io.emit('device:modeUpdated', {
        deviceId: deviceId,
        mode: newMode,
        routerId: null,
        timestamp: Date.now()
      });
  
      callback({ 
        success: true, 
        message: `Extender ${deviceId} полностью отключен от роутера ${routerId}` 
      });
  
    } catch (error) {
      console.error('❌ Ошибка при отключении экстендера:', error);
      callback({ 
        success: false, 
        error: error.message 
      });
    }
  });

  on(socket, 'device:getModeInfo', (deviceId, callback) => {
    const modeInfo = currentModes.get(deviceId);
    callback({
        success: true,
        modeInfo: modeInfo || null
    });
  });
}
