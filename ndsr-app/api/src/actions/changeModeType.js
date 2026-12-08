import { getParamRouter, getDeviceById, getDeviceStatusCode, devices, saveConfig } from "../devices.js";
import { makeAuthenticatedRequest } from "./athentication.js";
import { sessionManager } from "./sessionManager.js";
import { rememberDevicePassword } from "../services/passwordService.js";
import {
  normalizeCandidates,
  isUnauthorizedCandidate,
  assertRciOk,
  findMwsMember,
  normMac,
  acceptEulaDpn,
  isEulaError
} from "./mwsRci.js";
import axios from "axios";
import { connectToMws } from "./connectToMws.js"; 
import { SwitchDetachError } from "./switchDetach.js";
import { SSHManager } from "./sshManager.js";
import { DockerManager } from "../utils/dockerManager.js";
import { getSSHConfig } from "../utils/hostConfig.js";
import { DisconnectManager } from "../utils/disconnectManager.js";
import { isApSwitchOn } from "../utils/deviceFlags.js";
import { createLimiter } from "../utils/createLimiter.js";

const executeMwsRequest = createLimiter(3); 
const universalPromptRegex = /.*[# ]/i;



// ✅ ФУНКЦИЯ ДЛЯ ОТПРАВКИ СТАТУСА (принимает io как параметр)
function broadcastDeviceStatus(io, deviceId, status) {
    try {
        if (io) {
            console.log(`📤 Отправка статуса устройства ${deviceId}: ${status}`);
            io.emit('device:status', {
                deviceId: deviceId,
                status: status,
                timestamp: Date.now()
            });
        } else {
            console.log(`⚠️ io не передан, статус ${status} для ${deviceId} не отправлен`);
        }
    } catch (error) {
        console.error(`❌ Ошибка отправки статуса:`, error);
    }
}

export const checkDeviceMode = async (url, login, password) => {
    try {
        console.log(`🔧 checkDeviceMode called with:`, { 
            url, 
            urlType: typeof url,
            login, 
            hasPassword: !!password 
        });

        if (!url) {
            throw new Error(`URL is undefined or empty`);
        }

        let deviceUrl = url.trim();
        if (!deviceUrl.startsWith('http://') && !deviceUrl.startsWith('https://')) {
            deviceUrl = 'http://' + deviceUrl;
        }

        try {
            new URL(deviceUrl);
        } catch (urlError) {
            throw new Error(`Invalid URL format: ${deviceUrl}`);
        }

        const modeData = await makeAuthenticatedRequest(
            deviceUrl,
            login,
            password,
            '/rci/show/system/mode',
            'GET'
        );
        
        console.log('🔧 Mode data response:', modeData);

        if (!modeData || !modeData.active) {
            return { success: false, message: 'Cannot determine mode from response' };
        }

        const baseMode = modeData.active;

        // ✅ ЕСЛИ РЕЖИМ EXTENDER - ПРОВЕРЯЕМ MWS ПОДКЛЮЧЕНИЯ
        let mwsInfo = null;
        if (baseMode === 'extender') {
            try {
                mwsInfo = await makeAuthenticatedRequest(
                    deviceUrl,
                    login,
                    password,
                    '/rci/show/mws',
                    'GET'
                );
                console.log('🔧 MWS connections info:', mwsInfo);
            } catch (mwsError) {
                console.log('🔧 No MWS connections or error:', mwsError.message);
            }
        }

        // ✅ ОПРЕДЕЛЯЕМ ФИНАЛЬНЫЙ РЕЖИМ
        let finalMode = baseMode;
        if (baseMode === 'extender' && mwsInfo && Array.isArray(mwsInfo) && mwsInfo.length > 0) {
            finalMode = 'extender_connect';
            console.log(`🔧 Device is extender with MWS connections -> ${finalMode}`);
        }

        return { 
            success: true, 
            mode: finalMode, 
            baseMode: baseMode,
            hasMwsConnections: mwsInfo && Array.isArray(mwsInfo) && mwsInfo.length > 0,
            mwsConnections: mwsInfo
        };
        
    } catch (error) {
        console.error('🔧 Error in checkDeviceMode:', error.message);
        // Флаги входа (athentication.js) нужны перебору паролей в mode.js
        return { success: false, message: error.message, isTransient: !!error.isTransient, isAuthError: !!error.isAuthError };
    }
};


// Пароль admin на устройстве (как Skip Wizard) + проверка входа с новым
async function setAdminPassword(url, oldPassword, newPassword) {
  const res = await makeAuthenticatedRequest(url, 'admin', oldPassword, '/rci/', 'POST', [
    { user: { password: { name: 'admin', password: newPassword } } },
    { system: { configuration: { save: true } } }
  ]);
  assertRciOk(res, 'set admin password');
  sessionManager.clearSession(url, 'admin');
  const check = await checkDeviceMode(url, 'admin', newPassword);
  if (!check.success) {
    throw new Error(`login with the new password failed: ${check.message}`);
  }
}

//  pollMwsCandidates для использования ограничителя
async function pollMwsCandidates(routerUrl, login, routerPassword, maxAttempts = 1, delay = 5000) {
  return executeMwsRequest(async () => {
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const candidatesData = await makeAuthenticatedRequest(
          routerUrl,
          login,
          routerPassword,
          '/rci/show/mws/candidate',
          'GET'
        );
        return normalizeCandidates(candidatesData);
      } catch (error) {
        if (attempt === maxAttempts) throw error;
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    }
  });
}

async function manageIptablesForExtender(deviceId, routerId, device, routerPassword = null) {
    let sshManager = null;
    
    try {
        console.log(`🔧 Настройка проброса портов для extender'а ${deviceId} к роутеру ${routerId}`);
        console.log(`🔐 Используемый пароль роутера: ${routerPassword ? 'указан' : 'не указан'}`);
        
        const router = getParamRouter(routerId);
        if (!router) {
            throw new Error(`Роутер ${routerId} не найден`);
        }

        // !!!!ВАЖНО: ПРОВЕРЯЕМ ЧТО ПЕРЕДАН device ОБЪЕКТ
        if (!device) {
            throw new Error(`Device объект не передан для устройства ${deviceId}`);
        }

        console.log(`📋 Параметры устройства:`, {
            macAddress: device.macAddress,
            hwId: device.hwId
        });
        // 🔧 правка 28: единый SSH-конфиг (fail-fast, без кредо-дефолтов)
        const cfg = getSSHConfig();
        sshManager = new SSHManager(cfg.host, cfg.port, cfg.username, cfg.privateKeyPath);
        
        await sshManager.connect();
        console.log(`✅ SSH подключение установлено`);
        
        const dockerManager = new DockerManager(sshManager);
        console.log(`✅ DockerManager инициализирован`);

        console.log(`🔧 Запускаем setupPortForwarding...`);
        const extenderIp = await dockerManager.setupPortForwarding(deviceId, routerId, device, routerPassword);
        
        console.log(`✅ Проброс портов настроен: порт ${deviceId} -> extender ${extenderIp}:80`);

    } catch (error) {
        console.error(`❌ Ошибка настройки проброса портов:`, error);
        throw error;
    } finally {
        if (sshManager) {
            sshManager.disconnect();
            console.log(`🔧 SSH подключение закрыто`);
        }
    }
}

async function pollNeighbors(routerUrl, login, routerPassword, targetMac, maxAttempts = 60, delay = 5000) {
  console.log(`🔍 Поиск extender'а ${targetMac} в таблице соседей...`);
  
  const normalizedTargetMac = targetMac.replace(/:/g, '').toLowerCase();
  
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      let neighborsData;
      try {
        neighborsData = await makeAuthenticatedRequest(routerUrl, login, routerPassword, '/rci/show/ip/neighbor', 'GET');
      } catch (err) {
        // На части прошивок (5.02) show/ip/neighbor нет — ARP-таблица роутера
        if (!String(err.message).includes('404')) throw err;
        const arp = await makeAuthenticatedRequest(routerUrl, login, routerPassword, '/rci/show/ip/arp', 'GET');
        neighborsData = Array.isArray(arp?.ip) ? arp.ip : [];
      }
      
      if (neighborsData && Array.isArray(neighborsData)) {
        const foundDevice = neighborsData.find(neighbor => {
          if (!neighbor.mac) return false;
          const neighborMac = neighbor.mac.replace(/:/g, '').toLowerCase();
          return neighborMac === normalizedTargetMac;
        });
        
        if (foundDevice) {
          console.log(`✅ Extender найден в таблице соседей! IP: ${foundDevice.ip}`);
          return {
            ...foundDevice,
            source: 'neighbor'
          };
        }
      }
      
      if (attempt < maxAttempts) {
        await new Promise(resolve => setTimeout(resolve, delay));
      }
      
    } catch (error) {
      console.log(`⚠️ Ошибка запроса таблицы соседей: ${error.message}`);
      if (attempt === maxAttempts) throw error;
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
  
  return null;
}

// MAC экстендера — по нему он ищется у роутера (MWS-кандидаты, ARP). Это MAC
// LAN экстендера (Bridge0; совпадает с macAddress прод-конфигов). Пусто в
// devices.json — читаем с самого устройства (пока оно ещё в режиме роутера)
// и сохраняем. Не вышло — ошибка ДО любых изменений: раньше подключение
// ждало пустой MAC ~26 минут и падало.
export async function ensureExtenderMac(device, url, password) {
  if (normMac(device.macAddress).length === 12) return device.macAddress;
  let mac = null;
  try {
    const bridge = await makeAuthenticatedRequest(url, 'admin', password, '/rci/show/interface/Bridge0', 'GET');
    mac = bridge?.mac || null;
  } catch (err) {
    console.warn(`⚠️ ${device.hwId}: cannot read MAC from device: ${err.message}`);
  }
  if (normMac(mac).length !== 12) {
    throw new Error(`${device.hwId}: macAddress is empty in devices.json and could not be read from the device — set it in devices.json and retry`);
  }
  device.macAddress = String(mac).toLowerCase();
  saveConfig(process.env.DEVICES_CONFIG_PATH, devices);
  console.log(`🔧 ${device.hwId}: macAddress ${device.macAddress} read from device (Bridge0) and saved`);
  return device.macAddress;
}

async function waitForExtenderInMwsCandidates(routerId, extenderMac, routerPassword, maxAttempts = 60, delay = 5000) {
  if (normMac(extenderMac).length !== 12) {
    throw new Error(`Extender MAC is not set (got "${extenderMac || ''}") — cannot find it on the router`);
  }
  try {
    console.log(`🔍 Ожидание появления extender'а ${extenderMac} в MWS кандидатах`);
    
    const router = getParamRouter(routerId);
    if (!router) {
      throw new Error(`Роутер ${routerId} не найден`);
    }

    const routerUrl = router.URL;
    const login = 'admin';
    const normalizedTargetMac = extenderMac.replace(/:/g, '').toLowerCase();
    
    let lastError = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        // ✅ Экспоненциальная задержка
        const currentDelay = Math.min(delay * (1 + (attempt - 1) * 0.2), 30000);
        
        const candidatesData = await pollMwsCandidates(routerUrl, login, routerPassword, 1, currentDelay);

        if (candidatesData && Array.isArray(candidatesData)) {
          console.log(`📋 Получено кандидатов: ${candidatesData.length}`);
          
          const foundExtender = candidatesData.find(candidate => {
            if (!candidate.mac) return false;
            const candidateMac = candidate.mac.replace(/:/g, '').toLowerCase();
            return candidateMac === normalizedTargetMac;
          });

          if (foundExtender) {
            console.log(`✅ Extender найден в MWS кандидатах!`);
            return {
              ...foundExtender,
              source: 'mws_candidate',
              ip: foundExtender.ip || null
            };
          }
        }

        // Уже принят (пароль совпал) — из кандидатов он пропадает и
        // числится в show/mws/member; раньше это ждали до таймаута
        const member = await findMwsMember(routerUrl, routerPassword, extenderMac);
        if (member) {
          console.log(`✅ Extender уже участник MWS роутера ${routerId}`);
          return { ...member, source: 'mws_member', state: 'MEMBER', ip: null };
        }
        
        // ✅ Если прошло больше половины попыток и extender не найден, пробуем поискать в соседях
        if (attempt > maxAttempts / 2 && attempt % 5 === 0) {
          console.log(`🔍 Пробуем найти extender в таблице соседей (попытка ${attempt}/${maxAttempts})...`);
          
          const neighborResult = await pollNeighbors(
            routerUrl, 
            login, 
            routerPassword, 
            extenderMac,
            5, 
            delay
          );
          
          if (neighborResult) {
            console.log(`✅ Extender найден в таблице соседей! IP: ${neighborResult.ip}`);
            return {
              ...neighborResult,
              source: 'neighbor',
              state: 'CONNECTED'
            };
          }
        }

      } catch (error) {
        console.log(`⚠️ Ошибка поиска extender'а: ${error.message}`);
        lastError = error;
        
        if (error.message.includes('401')) {
          throw new Error(`Ошибка аутентификации при запросе MWS кандидатов. Проверьте пароль роутера.`);
        }
      }

      if (attempt === maxAttempts) {
        // Последняя попытка - проверяем соседей перед завершением
        console.log(`⚠️ Extender не найден в MWS кандидатах, финальная проверка в таблице соседей...`);
        
        const finalNeighborCheck = await pollNeighbors(
          routerUrl, 
          login, 
          routerPassword, 
          extenderMac,
          3,
          delay
        );
        
        if (finalNeighborCheck) {
          console.log(`✅ Extender найден в таблице соседей! IP: ${finalNeighborCheck.ip}`);
          return {
            ...finalNeighborCheck,
            source: 'neighbor_final',
            state: 'CONNECTED'
          };
        }
        
        throw new Error(`Extender не появился в MWS кандидатах и не найден в таблице соседей после ${maxAttempts} попыток: ${lastError?.message || 'неизвестная ошибка'}`);
      }

      // Увеличиваем интервал между попытками
      const waitTime = Math.min(delay * (1 + (attempt - 1) * 0.2), 30000);
      await new Promise(resolve => setTimeout(resolve, waitTime));
    }

  } catch (error) {
    console.error(`❌ Ошибка ожидания extender'а:`, error);
    throw error;
  }
}
// onUnauthorized — один раз, если кандидат висит DISCONNECTED с «access
// unauthorized» (см. changeSystemMode: снять пароль экстендера + mws revisit)
async function waitForExtenderConnection(routerId, extenderMac, routerPassword, maxAttempts = 60, delay = 5000, onUnauthorized = null) {
  let recoveryTried = false;
  let recoveryFailure = null;
  try {
    console.log(`🔗 Ожидание успешного подключения extender'а ${extenderMac}`);
    
    const router = getParamRouter(routerId);
    if (!router) {
      throw new Error(`Роутер ${routerId} не найден`);
    }

    const routerUrl = router.URL;
    const login = 'admin';
    const normalizedTargetMac = extenderMac.replace(/:/g, '').toLowerCase();
    let lastState = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        console.log(`🔍 Попытка ${attempt}/${maxAttempts}: проверка состояния подключения...`);
        
        // Сначала проверяем MWS кандидатов
        let candidatesData = null;
        try {
          candidatesData = await pollMwsCandidates(routerUrl, login, routerPassword, 1, delay);
        } catch (error) {
          console.log(`⚠️ Ошибка запроса MWS кандидатов: ${error.message}`);
        }

        if (candidatesData && Array.isArray(candidatesData)) {
          const extender = candidatesData.find(candidate => {
            if (!candidate.mac) return false;
            const candidateMac = candidate.mac.replace(/:/g, '').toLowerCase();
            return candidateMac === normalizedTargetMac;
          });

          if (extender) {
            console.log(`📊 Состояние extender'а в MWS: ${extender.state}`);
            lastState = extender.state;

            if (isUnauthorizedCandidate(extender)) lastState = 'DISCONNECTED (access unauthorized)';
            if (onUnauthorized && !recoveryTried && isUnauthorizedCandidate(extender)) {
              recoveryTried = true;
              console.warn(`🔐 Extender ${extenderMac}: DISCONNECTED, access unauthorized — recovering`);
              try {
                await onUnauthorized();
              } catch (recoveryError) {
                recoveryFailure = recoveryError.message;
                console.error(`❌ Unauthorized recovery failed: ${recoveryError.message}`);
              }
              continue;
            }
            
            if (extender.state === 'CONNECTED' || extender.state === 'COMPATIBLE_UPDATE' || extender.state === 'COMPATIBLE') {
              console.log(`🎉 Extender успешно подключен к роутеру!`);
              return {
                ...extender,
                source: 'mws_candidate',
                ip: extender.ip || null
              };
            }
          }
        }
        
        // Принят контроллером — подключение состоялось
        try {
          const member = await findMwsMember(routerUrl, routerPassword, extenderMac);
          if (member) {
            console.log(`🎉 Extender ${extenderMac} — участник MWS роутера ${routerId}`);
            return { ...member, source: 'mws_member', state: 'MEMBER', ip: null };
          }
        } catch (memberError) {
          console.log(`⚠️ Ошибка запроса MWS участников: ${memberError.message}`);
        }

        // Если в MWS кандидатах нет, проверяем таблицу соседей
        const neighborData = await pollNeighbors(
          routerUrl, 
          login, 
          routerPassword, 
          extenderMac,
          1,
          delay
        );
        
        if (neighborData) {
          console.log(`📊 Extender найден в таблице соседей, IP: ${neighborData.ip}`);
          console.log(`🎉 Extender успешно подключен к роутеру (найден в таблице соседей)!`);
          return {
            ...neighborData,
            source: 'neighbor',
            state: 'CONNECTED'
          };
        }
        
        // Логируем прогресс
        if (attempt % 10 === 0) {
          console.log(`⏳ Ожидание подключения... ${attempt}/${maxAttempts} попыток, последнее состояние: ${lastState || 'неизвестно'}`);
        }

      } catch (error) {
        console.log(`⚠️ Ошибка проверки подключения: ${error.message}`);
        if (error.message.includes('401') || error.message.includes('authentication')) {
          throw error;
        }
      }

      if (attempt === maxAttempts) {
        throw new Error(`Extender не подключился к роутеру после ${maxAttempts} попыток` +
          (lastState ? `, последнее состояние: ${lastState}` : '') +
          (recoveryFailure ? `; снять пароль экстендера / mws revisit не удалось: ${recoveryFailure}` : ''));
      }

      // Увеличиваем интервал между попытками
      const waitTime = Math.min(delay * (1 + (attempt - 1) * 0.1), 15000);
      await new Promise(resolve => setTimeout(resolve, waitTime));
    }

  } catch (error) {
    console.error(`❌ Ошибка ожидания подключения:`, error);
    throw error;
  }
}
// 🔧 B15: возвращает { ok, timedOut } вместо всегда-true.
// СИГНАТУРА И ВЫЗОВ МЕНЯЮТСЯ ПАРОЙ (см. ШАГ 7 в changeSystemMode)!
async function waitForDeviceBoot(io, deviceId, maxAttempts = 60, delay = 10000) {
    console.log(`⏳ Ожидание загрузки устройства: ${deviceId}`);
    
    const device = getDeviceById(deviceId);
    if (!device) {
        throw new Error(`Устройство ${deviceId} не найдено`);
    }
    
    const checkUrl = device.checkUrl;
    
    console.log(`🔧 Для проверки загрузки используем checkUrl из конфига: ${checkUrl}`);
    
    broadcastDeviceStatus(io, deviceId, 0);
    
    // 🔧 W3: модалка двигается — уходим из "WAN Configuration" в "Waiting for Device"
    if (io) {
        io.emit('device:modeChangeProgress', {
            deviceId, progress: 80, operationType: 'mode_change', step: 'waiting_online', timestamp: Date.now()
        });
    }
    
    console.log(`⏳ Защитная пауза 5 секунд перед началом проверок...`);
    await new Promise(resolve => setTimeout(resolve, 5000));
    
    let stableAccessCount = 0;
    const requiredStableAccess = 2;
    
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
            console.log(`🔍 Попытка ${attempt}/${maxAttempts}: проверка доступности устройства через ${checkUrl}...`);
            
            await new Promise(resolve => setTimeout(resolve, 2000));
            
            const response = await axios.get(`${checkUrl}/`, { 
                timeout: 8000,
                validateStatus: (status) => status < 500
            });
            
            console.log(`✅ Базовая доступность есть! HTTP статус: ${response.status}`);
            
            broadcastDeviceStatus(io, deviceId, 100);
            
            if (response.status < 500) {
                stableAccessCount++;
                console.log(`📈 Стабильная доступность: ${stableAccessCount}/${requiredStableAccess}`);
                
                if (stableAccessCount >= requiredStableAccess) {
                    console.log(`✅ Устройство доступно после перезагрузки через ${checkUrl}`);
                    broadcastDeviceStatus(io, deviceId, response.status);
                    
                    // 🔧 W3: устройство поднялось — модалка переходит в "Finalizing"
                    if (io) {
                        io.emit('device:modeChangeProgress', {
                            deviceId, progress: 95, operationType: 'mode_change', step: 'finalizing', timestamp: Date.now()
                        });
                    }
                    return { ok: true, timedOut: false };
                }
            } else {
                stableAccessCount = 0;
            }
            
            console.log(`⏳ Устройство загружается... стабильность: ${stableAccessCount}/${requiredStableAccess}`);
            
        } catch (error) {
            const timeRemaining = ((maxAttempts - attempt) * delay) / 60000;
            
            if (error.code === 'ECONNREFUSED' || error.code === 'ETIMEDOUT') {
                console.log(`⌛ Устройство еще загружается... Осталось попыток: ${maxAttempts - attempt}`);
                stableAccessCount = 0;
                broadcastDeviceStatus(io, deviceId, 0);
            } else {
                console.log(`⚠️ Ошибка подключения: ${error.message}`);
                stableAccessCount = 0;
            }
            
            if (attempt === maxAttempts) {
                console.log(`⚠️ Устройство все еще загружается после ${maxAttempts} попыток`);
                broadcastDeviceStatus(io, deviceId, 0);
                // 🔧 B15: раньше возвращали true — вызывающий считал провал успехом
                return { ok: false, timedOut: true };
            }
            
            console.log(`💤 Ожидание ${delay / 1000} секунд перед следующей попыткой...`);
            await new Promise(resolve => setTimeout(resolve, delay));
        }
    }
    
    return { ok: false, timedOut: false };
}

// options.extenderPassword (mode extender + routerId): пароль, который ставится
// экстендеру ДО смены режима — по умолчанию пароль роутера: MWS-контроллер
// заходит на экстендер со своим паролем, при другом кандидат висит
// DISCONNECTED «access unauthorized»
export const changeSystemMode = async (deviceId, routerId, mode, password, routerPassword = null, io = null, connectionType = 'direct', targetUrl = null, options = {}) => {
    let currentMode;
    const originalPassword = password;
    
    try {
        console.log(`🔄 Смена режима для устройства ${deviceId} на ${mode} (connectionType: ${connectionType})`);
        
        const device = getDeviceById(deviceId);
        if (!device) {
            throw new Error(`Устройство ${deviceId} не найдено`);
        }

        if (!password) {
            throw new Error(`Пароль устройства не указан`);
        }

        // ✅ ИСПРАВЛЕНИЕ: ВСЕГДА используем checkUrl из конфига для операций
        let url;
        if (targetUrl) {
            // Если URL передан явно - используем его (но это должен быть checkUrl)
            url = targetUrl;
            console.log(`🔧 Используем явно переданный URL: ${url}`);
        } else {
            // ✅ ВСЕГДА берем checkUrl из конфига устройства
            url = device.checkUrl;
            console.log(`🔧 Используем checkUrl из конфига: ${url}`);
        }

        // Проверяем, что URL не пустой
        if (!url) {
            throw new Error(`checkUrl не настроен для устройства ${deviceId}`);
        }

        // ✅ ОТПРАВЛЯЕМ СТАТУС "В ПРОЦЕССЕ" ПЕРЕД НАЧАЛОМ ОПЕРАЦИИ
        broadcastDeviceStatus(io, deviceId, 100);

        // 🔑 MWS: пароль роутера приходит уже проверенным (resolveRouterPassword).
        // Пароль экстендера вместо него НЕ подставляем — это другое устройство.
        if (mode === 'extender' && routerId && !routerPassword) {
            throw new Error(`Не передан пароль роутера ${routerId} для MWS-подключения`);
        }
        const finalRouterPassword = routerPassword;

        const login = 'admin';

        if (mode === 'extender' && routerId) {
            await ensureExtenderMac(device, url, password);
        }

        // ✅ ШАГ 1: Проверяем текущий режим
        const currentModeResult = await checkDeviceMode(url, login, password);
        if (!currentModeResult.success) {
            throw new Error(`Не удалось проверить текущий режим: ${currentModeResult.message}`);
        }
        
        currentMode = currentModeResult.mode;
        
        console.log(`📋 Текущий режим: ${currentMode}, целевой режим: ${mode}`);

        // Заводское состояние (EULA не принята) — выяснится на шаге пароля
        let defaultState = false;

        // 🔑 Пароль экстендера = пароль роутера (или выбранный пользователем) —
        // пока устройство ещё роутер и доступно напрямую
        if (mode === 'extender' && routerId && options.extenderPassword && options.extenderPassword !== password) {
            console.log(`🔑 ${device.hwId}: setting admin password for MWS (${options.extenderPasswordSource || 'router'})`);
            if (io) {
                io.emit('device:modeChangeProgress', {
                    deviceId, progress: 40, operationType: 'mode_change', step: 'applying_config',
                    details: 'Setting extender password', timestamp: Date.now()
                });
            }
            defaultState = false;
            try {
                await setAdminPassword(url, password, options.extenderPassword);
            } catch (pwError) {
                // Устройство в заводском состоянии (EULA не принята, пароля нет):
                // пароль не ставим — контроллер захватит его и задаст свой
                // (77, 1713, 29.10.2026). Пароль нужен только устройству со своим
                // паролем: иначе контроллер получает «access unauthorized».
                if (!isEulaError(pwError)) {
                    throw new Error(`Не удалось сменить пароль устройства перед переводом в extender: ${pwError.message}`);
                }
                defaultState = true;
                console.log(`🔑 ${device.hwId}: factory state (EULA not accepted) — password left to the controller`);
            }
            if (!defaultState) {
                password = options.extenderPassword;
                rememberDevicePassword(deviceId, password);
                console.log(`✅ ${device.hwId}: admin password changed and saved`);
            }
        }

        // Уже extender, а нужно подключить к роутеру — смену режима и ребут
        // пропускаем, но подключение (свич, ожидание, пробросы) делаем.
        // Раньше тут был ранний return «уже в режиме» — портал записывал
        // extender_connect без VLAN роутера и без пробросов.
        const connectOnly = mode === 'extender' && !!routerId &&
            ['extender', 'extender_connect'].includes(currentMode);

        if (currentMode === mode && !connectOnly) {
            return { 
                success: true, 
                message: `Устройство уже находится в режиме ${mode}` 
            };
        }

        if (connectOnly) {
            console.log(`🔧 ${device.hwId} уже в режиме extender — без смены режима, сразу MWS-подключение`);
        } else {
            // ✅ ШАГ 2-4: Смена режима и перезагрузка
            console.log(`🔄 Отправка команды смены режима на ${mode}...`);
            
            const modeToSend = mode === 'extender_connect' ? 'extender' : mode;
            // Ответ проверяем: прошивка отвечает 200 и при отказе
            // (например, «execute blocked in MWS member mode»)
            // Сначала EULA/DPN, если не приняты (заводское состояние), потом режим
            if (defaultState) {
                console.log(`📜 ${device.hwId}: accepting EULA/DPN before the mode change`);
                await acceptEulaDpn(url, login, password);
            }
            const sendMode = async () => assertRciOk(
                await makeAuthenticatedRequest(url, login, password, '/rci/system/mode', 'POST', { mode: modeToSend }),
                'system mode');
            try {
                await sendMode();
            } catch (modeError) {
                // Шаг пароля не выполнялся (или не показал заводское состояние)
                if (!isEulaError(modeError) || defaultState) throw modeError;
                console.log(`📜 ${device.hwId}: mode change needs EULA — accepting EULA/DPN and retrying`);
                await acceptEulaDpn(url, login, password);
                await sendMode();
            }

            console.log(`⏳ Ожидание перед перезагрузкой...`);
            await new Promise(resolve => setTimeout(resolve, 2000));

            console.log(`🔄 Отправка команды перезагрузки...`);
            await makeAuthenticatedRequest(url, login, password, '/rci/system/reboot', 'POST', {});
        }

        // модалка покидает "WAN Configuration" — команда ребута ушла
        if (io) {
            io.emit('device:modeChangeProgress', {
                deviceId, progress: 60, operationType: 'mode_change', step: 'rebooting', timestamp: Date.now()
            });
        }

        // ✅ ШАГ 5: MWS ПОДКЛЮЧЕНИЕ ТОЛЬКО ЕСЛИ УКАЗАН ROUTER_ID ДЛЯ EXTENDER
        if (mode === 'extender' && routerId) {
            console.log(`🔗 Выполняем подключение MWS для экстендера ${deviceId} к роутеру ${routerId}`);
         // длинная MWS-фаза не должна выглядеть как зависание
        if (io) {
                io.emit('device:modeChangeProgress', {
                    deviceId, progress: 70, operationType: 'mode_change', step: 'port_forwarding', timestamp: Date.now()
                });
            }    
            try {
                await connectToMws({
                    deviceId: deviceId,
                    routerId: routerId,
                    action: "connect",
                    routerPassword: finalRouterPassword,
                    useDevicePassword: true
                }, universalPromptRegex);
                
                console.log(`✅ MWS подключение успешно выполнено`);

                await waitForExtenderInMwsCandidates(routerId, device.macAddress, finalRouterPassword);

                // Подпорка: кандидат DISCONNECTED «access unauthorized» —
                // заходим на экстендер (пробросы через роутер) с паролем,
                // который был на нём при переводе, снимаем пароль
                // (user admin no password) и просим контроллер повторить
                // приём (mws revisit <mac>); дальше ждём нормальный статус
                let forwardingReady = false;
                const recoverUnauthorized = async () => {
                    if (io) {
                        io.emit('device:modeChangeProgress', {
                            deviceId, progress: 75, operationType: 'mode_change', step: 'port_forwarding',
                            details: 'Router: access unauthorized — removing extender password, mws revisit',
                            timestamp: Date.now()
                        });
                    }
                    if (!forwardingReady) {
                        await manageIptablesForExtender(deviceId, routerId, device, finalRouterPassword);
                        forwardingReady = true;
                    }
                    const extUrl = device.checkUrl;
                    const candidates = [...new Set([password, originalPassword, finalRouterPassword].filter(Boolean))];
                    let cleared = false;
                    let lastError = null;
                    for (const candidate of candidates) {
                        try {
                            sessionManager.clearSession(extUrl, 'admin');
                            const res = await makeAuthenticatedRequest(extUrl, login, candidate, '/rci/', 'POST', [
                                { parse: 'user admin no password' },
                                { parse: 'system configuration save' }
                            ]);
                            assertRciOk(res, 'user admin no password');
                            cleared = true;
                            break;
                        } catch (err) {
                            lastError = err;
                        }
                    }
                    if (!cleared) throw new Error(`extender password not removed: ${lastError?.message}`);
                    console.log(`🔓 ${device.hwId}: extender admin password removed`);

                    const router = getParamRouter(routerId);
                    const res = await makeAuthenticatedRequest(router.URL, login, finalRouterPassword, '/rci/', 'POST', [
                        { parse: `mws revisit ${String(device.macAddress).toLowerCase()}` }
                    ]);
                    assertRciOk(res, 'mws revisit');
                    console.log(`🔁 ${routerId}: mws revisit ${device.macAddress}`);
                };

                await waitForExtenderConnection(routerId, device.macAddress, finalRouterPassword, 60, 5000, recoverUnauthorized);

                console.log(`⏳ Даем время на полное подключение...`);
                await new Promise(resolve => setTimeout(resolve, 5000));

                if (!forwardingReady) {
                    console.log(`🔧 Настройка проброса портов...`);
                    await manageIptablesForExtender(deviceId, routerId, device, finalRouterPassword);
                }
                console.log(`✅ Проброс портов настроен`);
                
            } catch (mwsError) {
                console.error(`❌ Ошибка MWS подключения:`, mwsError);
                // Откат: порт экстендера на свиче → его VLAN, пробросы и запись
                // связки — снять. Иначе экстендер остаётся в VLAN роутера, а
                // связка в портале не записана (сброс её не откатит): после
                // сброса в сети роутера оказывается второй 192.168.1.1.
                let rolledBack = false;
                try {
                    await DisconnectManager.reconfigureSwitchWithLocalVlan(deviceId, routerId);
                    await DisconnectManager.removeIptablesRulesOnly(deviceId, routerId);
                    rolledBack = true;
                    console.log(`↩️ MWS ${deviceId}: switch and port forwarding rolled back`);
                } catch (rollbackError) {
                    console.error(`❌ MWS ${deviceId}: rollback failed: ${rollbackError.message}`);
                }
                throw new Error(`MWS подключение не удалось: ${mwsError.message}. ` +
                    (rolledBack
                        ? 'Свич и пробросы откатаны; устройство осталось в режиме extender — верните его в router или сбросьте.'
                        : 'Откат свича/пробросов не удался — проверьте порт устройства на свиче.'));
            }
        } else if (mode === 'extender' && !routerId) {
            console.log(`🔧 Переход в режим extender без подключения к роутеру`);
            console.log(`⏳ Ожидаем загрузки устройства в автономном режиме...`);
        }
        else if (mode === 'router') {
            console.log(`🔧 Переход в режим router - дополнительные действия не требуются`);
        }

        // ✅ ШАГ 6: ДОПОЛНИТЕЛЬНАЯ ПАУЗА ДЛЯ ВСЕХ РЕЖИМОВ
        console.log(`⏳ Дополнительная пауза для стабилизации устройства...`);
        await new Promise(resolve => setTimeout(resolve, 5000));

        // ✅ ШАГ 7: Ждем полной загрузки устройства
        console.log(`⏳ Ожидание полной загрузки устройства...`);
        
        // 🔧 B15: провал загрузки больше не маскируется под успех.
        // Аргументы: (io, deviceId, maxAttempts, delay) — URL и режим внутри не нужны.
        let bootWarning = null;
        const bootResult = await waitForDeviceBoot(io, deviceId, 30, 5000);
        if (!bootResult.ok) {
            bootWarning = bootResult.timedOut
                ? 'Устройство не подтвердило загрузку за отведённое время'
                : 'Устройство отвечает, но доступ нестабилен после перезагрузки';
            console.warn(`⚠️ B15: ${bootWarning}`);
        }

        // ✅ ШАГ 8: ФИНАЛЬНАЯ ПРОВЕРКА И ОТПРАВКА СТАТУСА
        console.log(`🔧 Финальная проверка статуса устройства через checkUrl...`);
        try {
            // используем device.checkUrl для финальной проверки
            const finalDeviceStatus = await getDeviceStatusCode(device, device.checkUrl);
            console.log(`🎯 Финальный статус устройства: ${finalDeviceStatus}`);
            
            // ✅ ГАРАНТИРОВАННАЯ ОТПРАВКА ФИНАЛЬНОГО СТАТУСА
            broadcastDeviceStatus(io, deviceId, finalDeviceStatus);
            
            if (finalDeviceStatus !== 200) {
                console.warn(`⚠️ Устройство загружено, но системный статус: ${finalDeviceStatus}`);
            } else {
                console.log(`✅ Статус 200 успешно отправлен на фронтенд`);
            }
        } catch (statusError) {
            console.warn(`⚠️ Не удалось проверить финальный статус: ${statusError.message}`);
            broadcastDeviceStatus(io, deviceId, 0);
        }

        // ✅ ШАГ 9: Проверяем новый режим после перезагрузки
        // 🔧 B21: проверка мягкая — сразу после ребута RCI может быть ещё не готов
        // (сессия сброшена, сервис не поднялся), и жёсткий throw здесь ронял УЖЕ
        // ВЫПОЛНЕННУЮ операцию: catch внизу отдавал success:false + статус 0,
        // хотя режим реально сменился. Фронт по success:false откатил бы режим.
        let newMode = mode;
        let modeCheckWarning = null;
        try {
            const newModeResult = await checkDeviceMode(url, login, password);
            if (newModeResult?.mode) {
                newMode = newModeResult.mode;
            } else {
                modeCheckWarning = newModeResult?.message || 'Режим после перезагрузки не подтверждён';
            }
        } catch (modeCheckError) {
            modeCheckWarning = `Не удалось подтвердить режим после перезагрузки: ${modeCheckError.message}`;
        }
        if (modeCheckWarning) console.warn(`⚠️ ${modeCheckWarning}`);

        let finalMessage = `Режим успешно изменен на ${mode}. Устройство перезагружено.`;

        if (mode === 'extender' && routerId) {
            finalMessage += ` MWS подключение к роутеру выполнено.`;
        } else if (mode === 'extender' && !routerId) {
            finalMessage += ` Устройство работает в автономном режиме экстендера.`;
        } else if (mode === 'router') {
            finalMessage += ` Устройство работает в режиме роутера.`;
        }

        return { 
            success: true, 
            message: finalMessage,
            previousMode: currentMode,
            newMode: newMode,
            mwsConnected: (mode === 'extender' && routerId) ? true : false,
            warning: [bootWarning, modeCheckWarning].filter(Boolean).join('; ') || undefined
        };

    } catch (error) {
        console.error('❌ Ошибка при смене режима:', error.message);
        broadcastDeviceStatus(io, deviceId, 0);
        
        return { 
            success: false, 
            message: `Ошибка при смене режима: ${error.message}`,
            previousMode: currentMode || 'unknown'
        };
    }
};
export const disconnectAndChangeToRouter = async (deviceId, routerId, password, routerPassword = null, io = null, connectionType = 'router', targetUrl = null) => {
    try {
        console.log(`🔄 Отключение экстендера ${deviceId} и перевод в режим router (connectionType: ${connectionType})`);
        
        const device = getDeviceById(deviceId);
        if (!device) {
            throw new Error(`Устройство ${deviceId} не найдено`);
        }

        // ✅ ИСПРАВЛЕНИЕ: ВСЕГДА используем checkUrl из конфига
        let url;
        if (targetUrl) {
            url = targetUrl;
            console.log(`🔧 Используем явно переданный URL: ${url}`);
        } else {
            url = device.checkUrl;
            console.log(`🔧 Используем checkUrl из конфига: ${url}`);
        }

        // Проверяем, что URL не пустой
        if (!url) {
            throw new Error(`checkUrl не настроен для устройства ${deviceId}`);
        }

        // ✅ ОТПРАВЛЯЕМ СТАТУС "В ПРОЦЕССЕ"
        broadcastDeviceStatus(io, deviceId, 100);

        // ✅ ШАГ 1: ОТКЛЮЧАЕМ WAN (включая Dual WAN)
        // 🔧 B16: changeWanType(null) отключает любые WAN — дублированные ветки
        // Dual/обычный схлопнуты в одну; добавлен честный флаг wanDisabled
        // (раньше возвращался wanDisabled: true даже при ошибке отключения)
        const isDualWan = device.currentWanType && 
                         typeof device.currentWanType === 'object' && 
                         device.currentWanType.type === 'dual_wan';
        
        console.log(`🔧 Отключаем WAN для устройства ${deviceId}${isDualWan ? ' (Dual WAN)' : ''}...`);
        
        let wanDisabled = false;
        try {
            // ⚠️ Динамический import: оставить ТОЛЬКО если есть циклическая
            // зависимость changeWanType.js -> ... -> changeModeType.js.
            // Если её нет — перенести в статические импорты наверх файла.
            const { changeWanType } = await import("./changeWanType.js");
            await changeWanType(deviceId, null, universalPromptRegex);
            wanDisabled = true;
            console.log(`✅ WAN отключен для устройства ${deviceId}`);
        } catch (wanError) {
            console.warn(`⚠️ Ошибка при отключении WAN (продолжаем): ${wanError.message}`);
        }

        // ✅ ШАГ 2: ИСПОЛЬЗУЕМ ПОЛНОЕ ОТКЛЮЧЕНИЕ ИЗ DISCONNECT MANAGER
        console.log(`🔧 Запускаем полное отключение через DisconnectManager...`);
        await DisconnectManager.fullDisconnect(deviceId, routerId, password, url);
        // 🔧 W3: модалка уходит из "Applying Configuration" в "Device Rebooting"
        if (io) {
            io.emit('device:modeChangeProgress', {
                deviceId, progress: 60, operationType: 'mode_change', step: 'rebooting', timestamp: Date.now()
            });
        }
        // ✅ ШАГ 3: ДАЕМ ВРЕМЯ НА ПЕРЕЗАГРУЗКУ
        console.log(`⏳ Даем время на перезагрузку устройства (30 секунд)...`);
        await new Promise(resolve => setTimeout(resolve, 30000));

        // ✅ ШАГ 4: ЖДЕМ ПОЛНОЙ ЗАГРУЗКИ УСТРОЙСТВА
        console.log(`⏳ Ожидание полной загрузки устройства...`);
        
        const checkUrl = device.checkUrl;
        // 🔧 W3: "Waiting for Device"
        if (io) {
            io.emit('device:modeChangeProgress', {
                deviceId, progress: 80, operationType: 'mode_change', step: 'waiting_online', timestamp: Date.now()
            });
        }
        
        let deviceOnline = false;
        for (let attempt = 1; attempt <= 10; attempt++) {
          try {
            await new Promise(resolve => setTimeout(resolve, 5000));
            const finalDeviceStatus = await getDeviceStatusCode(device, checkUrl);
            console.log(`📊 Проверка доступности ${deviceId} (${attempt}/10): ${finalDeviceStatus}`);
            
            if (finalDeviceStatus === 200) {
              deviceOnline = true;
              console.log(`✅ Устройство ${deviceId} доступно после отключения`);
              if (io) {
                  io.emit('device:modeChangeProgress', {
                      deviceId, progress: 95, operationType: 'mode_change', step: 'finalizing', timestamp: Date.now()
                  });
              }
              break;
            }
          } catch (error) {
            console.log(`⚠️ Проверка ${attempt} не удалась:`, error.message);
          }
        }

        // ✅ ШАГ 5: ОТПРАВЛЯЕМ ФИНАЛЬНЫЙ СТАТУС
        try {
            const finalDeviceStatus = deviceOnline ? 200 : 0;
            console.log(`🎯 Финальный статус устройства: ${finalDeviceStatus}`);
            
            broadcastDeviceStatus(io, deviceId, finalDeviceStatus);
            
            if (finalDeviceStatus !== 200) {
                console.warn(`⚠️ Устройство загружено, но системный статус: ${finalDeviceStatus}`);
            } else {
                console.log(`✅ Устройство успешно загружено после отключения`);
            }
        } catch (statusError) {
            console.warn(`⚠️ Не удалось проверить финальный статус: ${statusError.message}`);
            broadcastDeviceStatus(io, deviceId, 0);
        }

        // ✅ ОТПРАВЛЯЕМ ОБНОВЛЕНИЕ РЕЖИМА
        // 🔧 B17: аппаратный AP-переключатель сильнее софта — устройство с hwType
        // после ребута вернётся в extender независимо от отправленных команд.
        // Раньше здесь всегда хардкодился 'router' — для NC-3013 портал врал о режиме
        const newMode = isApSwitchOn(device) ? 'extender' : 'router';
        if (io) {
            io.emit('device:modeUpdated', {
                deviceId: deviceId,
                mode: newMode,
                routerId: null,
                timestamp: Date.now(),
                source: 'disconnect_complete'
            });
        }

        const wanMessage = wanDisabled
            ? `WAN отключен${isDualWan ? ' (оба порта)' : ''}`
            : 'WAN отключить НЕ удалось (см. логи сервера)';

        return { 
            success: true, 
            message: `Устройство отключено от роутера. ${wanMessage}.`,
            previousMode: 'extender',
            newMode: newMode,
            mwsConnected: false,
            modeChanged: true,
            rebooted: true,
            deviceOnline: deviceOnline,
            wanDisabled: wanDisabled,
            dualWanDisabled: isDualWan && wanDisabled
        };

    } catch (error) {
        console.error('❌ Ошибка при отключении и смене режима:', error.message);
        broadcastDeviceStatus(io, deviceId, 0);
        
        // TODO этап 2: распознавание «нормального ребута» по тексту ошибки — хрупко.
        // Проверять коды ошибок (ETIMEDOUT/ECONNRESET) и факт, что fullDisconnect
        // успел отработать, а не падение на сетевом шаге
        const deviceSlow = !(error instanceof SwitchDetachError) &&
            (error.message.includes('timeout') || error.message.includes('slow to respond'));
        if (deviceSlow) {
            // fullDisconnect мог оборваться ДО свича и пробросов: раньше это
            // считалось успехом, а порт оставался в VLAN роутера. Снимаем их
            // здесь (повтор безвреден); не вышло — отключения не было.
            try {
                await DisconnectManager.reconfigureSwitchWithLocalVlan(deviceId, routerId);
                await DisconnectManager.removeIptablesRulesOnly(deviceId, routerId);
            } catch (cleanupError) {
                return {
                    success: false,
                    message: `Ошибка при отключении: ${error.message}; ${cleanupError.message}`
                };
            }
            console.log(`⚠️ Устройство перезагружается, это нормально`);
            return { 
                success: true, 
                message: `Устройство отключено от роутера и перезагружается. Оно станет доступно через несколько минут.`,
                previousMode: 'extender', 
                // device объявлен в try — здесь он вне области видимости
                newMode: isApSwitchOn(getDeviceById(deviceId)) ? 'extender' : 'router',
                mwsConnected: false,
                deviceOnline: false,
                warning: 'Device is rebooting'
            };
        }
        
        return { 
            success: false, 
            message: `Ошибка при отключении: ${error.message}` 
        };
    }
};


export {
  waitForDeviceBoot
};