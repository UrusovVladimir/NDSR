import { getSSHConfig } from "../utils/hostConfig.js";
import { SSHManager } from "../actions/sshManager.js";
import { DockerManager } from "./dockerManager.js";
import { getDeviceById, getParamRouter } from "../devices.js";
import { detachSwitchPort } from "../actions/switchDetach.js";
import { makeAuthenticatedRequest } from "../actions/athentication.js";
import { findMwsMember, releaseMwsMember, assertRciOk, isMemberModeBlocked } from "../actions/mwsRci.js";
import { resolveRouterPassword } from "../services/passwordService.js";



export class DisconnectManager {
    /**
     * Контроллер (роутер) отпускает экстендер — no mws member <mac>.
     * Участник MWS не принимает смену режима («system mode: execute blocked
     * in MWS member mode»), а запись mws member в конфиге роутера переживает
     * и смену VLAN, и сброс экстендера. Не участник / не вышло — false
     * (ошибки не бросает: вызывающий решает по результату смены режима).
     */
    static async releaseFromController(deviceId, routerId) {
        const device = getDeviceById(deviceId);
        const router = getParamRouter(routerId);
        if (!device?.macAddress || !router?.URL) return false;
        try {
            const routerPassword = await resolveRouterPassword(routerId, null);
            const member = await findMwsMember(router.URL, routerPassword, device.macAddress);
            if (!member) {
                console.log(`🔗 ${device.hwId} не числится участником MWS роутера ${routerId}`);
                return false;
            }
            await releaseMwsMember(router.URL, routerPassword, device.macAddress);
            console.log(`🔓 ${routerId}: no mws member ${device.macAddress} (${device.hwId})`);
            return true;
        } catch (error) {
            console.warn(`⚠️ Не удалось отпустить ${device.hwId} у контроллера ${routerId}: ${error.message}`);
            return false;
        }
    }

    /**
     * ПРАВИЛЬНЫЙ порядок отключения extender'а
     */
    static async fullDisconnect(deviceId, routerId, password, deviceUrl = null) {
        console.log(`🔧 Полное отключение extender'а ${deviceId} от роутера ${routerId}`);
        
        const device = getDeviceById(deviceId);
        const router = getParamRouter(routerId);
        
        if (!device || !router) {
            throw new Error(`Устройство ${deviceId} или роутер ${routerId} не найдены`);
        }
        
        // ✅ Используем переданный URL или получаем стандартный
        let finalDeviceUrl = deviceUrl;
        if (!finalDeviceUrl) {
            finalDeviceUrl = device.checkDeviceMode || device.checkUrl || device.URL;
            console.log(`🔧 URL не передан, используем из конфига: ${finalDeviceUrl}`);
        } else {
            console.log(`🔧 Используем переданный URL для отключения: ${finalDeviceUrl}`);
        }
        
        // ✅ ПОЛУЧАЕМ ПАРОЛЬ УСТРОЙСТВА
        let devicePassword = password;
        if (!devicePassword) {
            throw new Error(`Пароль устройства не указан для отключения`);
        }
            
        console.log(`📋 Device info:`, {
            id: device.id,
            deviceURL: finalDeviceUrl, // ✅ Переданный URL
            checkDeviceMode: device.checkDeviceMode, // Из конфига (10.10.19.2:4910)
            checkUrl: device.checkUrl, // Из конфига (172.16.78.254:4910)
            URL: device.URL, // Из конфига
            macAddress: device.macAddress,
            vlanLocal: device.vlanLocal,
            switchPortLan: device.switchPortLan
        });

        try {
            // ✅ ШАГ 0: участника MWS контроллер сначала отпускает — иначе
            // экстендер отвечает «execute blocked in MWS member mode»
            console.log(`🔓 ШАГ 0: Освобождаем экстендер у контроллера ${routerId}...`);
            await this.releaseFromController(deviceId, routerId);

            // ✅ ШАГ 1: СНАЧАЛА ОТПРАВЛЯЕМ КОМАНДУ СМЕНЫ РЕЖИМА
            console.log(`🔄 ШАГ 1: Отправляем команду смены режима на устройство...`);
            await this.sendModeChangeCommand(device, devicePassword, finalDeviceUrl);
            
            // ✅ ШАГ 2: ЖДЕМ ГАРАНТИРОВАННОГО ПОЛУЧЕНИЯ КОМАНДЫ
            console.log(`⏳ ШАГ 2: Ждем гарантированного получения команды устройством... (15 секунд)`);
            await new Promise(resolve => setTimeout(resolve, 15000));

            // ✅ ШАГ 3: ПЕРЕНАСТРАИВАЕМ СВИЧ
            console.log(`🔧 ШАГ 3: Перенастраиваем свич...`);
            await this.reconfigureSwitchWithLocalVlan(deviceId, routerId);

            // ✅ ШАГ 4: УДАЛЯЕМ ФАЕРВОЛ ПРАВИЛА
            console.log(`🔧 ШАГ 4: Удаляем фаервол правила...`);
            await this.removeIptablesRulesOnly(deviceId, routerId);

            // ✅ ШАГ 5: ЖДЕМ ПОЛНОЙ ПЕРЕЗАГРУЗКИ УСТРОЙСТВА
            console.log(`⏳ ШАГ 5: Ожидаем полной перезагрузки устройства...`);
            
            // ✅ ДЛЯ ПРОВЕРКИ ДОСТУПНОСТИ ПОСЛЕ ОТКЛЮЧЕНИЯ ИСПОЛЬЗУЕМ ПРЯМОЙ URL
            const directCheckUrl = device.checkDeviceMode || device.checkUrl || device.URL;
            await this.verifyDeviceAvailability(deviceId, 20, 15000, directCheckUrl);

            console.log(`✅ Полное отключение extender'а ${deviceId} завершено`);

        } catch (error) {
            console.error(`❌ Ошибка при полном отключении:`, error);
            throw error;
        }
    }

    static async sendModeChangeCommand(device, password = null, deviceURL = null) {
        try {
            console.log(`🔧 Отправка команды смены режима на устройство ${device.id}`);
            
            // ✅ ИСПОЛЬЗУЕМ ПЕРЕДАННЫЙ URL ИЛИ СТАНДАРТНЫЙ
            let finalDeviceUrl;
            
            if (deviceURL) {
                // ✅ Если URL передан явно - используем его
                finalDeviceUrl = deviceURL;
                console.log(`🔧 Используем переданный URL: ${finalDeviceUrl}`);
            } else {
                // ✅ Иначе используем checkDeviceMode из конфига
                finalDeviceUrl = device.checkDeviceMode || device.checkUrl || device.URL;
                console.log(`🔧 Используем стандартный URL из конфига: ${finalDeviceUrl}`);
            }
            
            if (!finalDeviceUrl) {
                throw new Error(`URL устройства ${device.id} не найден`);
            }
        
            if (!password) {
                throw new Error(`Пароль устройства не указан для смены режима`);
            }
        
            console.log(`🔧 Финальный URL для отправки: ${finalDeviceUrl}`);
        
            // ✅ ПРОВЕРКА ДОСТУПНОСТИ
            console.log(`🔍 Проверяем доступность устройства перед отправкой команды...`);
            const isAccessible = await this.simpleAvailabilityCheck(finalDeviceUrl);
            if (!isAccessible) {
                console.error(`❌ Устройство ${device.id} недоступно по URL: ${finalDeviceUrl}`);
                throw new Error(`Устройство ${device.id} недоступно перед отправкой команды`);
            }
            console.log(`✅ Устройство доступно, отправляем команды...`);
    
            // ✅ ОТПРАВЛЯЕМ КОМАНДУ СМЕНЫ РЕЖИМА С ПОВТОРЕНИЕМ
            console.log(`🔄 Отправка команды смены режима...`);
            // Ответ проверяем: прошивка отвечает 200 и при отказе. Раньше
            // «execute blocked in MWS member mode» считался успехом — дальше
            // шли ребут и переключение свича, а устройство оставалось extender.
            // Отказ «member mode» — ждём, пока экстендер выйдет из MWS после
            // no mws member (до ~1 мин), прочие ошибки — одна повторная попытка.
            let changeResult;
            let lastError = null;
            for (let attempt = 1; attempt <= 12; attempt++) {
                try {
                    changeResult = await makeAuthenticatedRequest(
                        finalDeviceUrl,
                        'admin',
                        password,
                        '/rci/system/mode',
                        'POST',
                        { mode: 'router' }
                    );
                    assertRciOk(changeResult, 'system mode');
                    lastError = null;
                    console.log(`✅ Команда смены режима принята (попытка ${attempt})`);
                    break;
                } catch (error) {
                    lastError = error;
                    const blocked = isMemberModeBlocked(error);
                    if (!blocked && attempt >= 2) break;
                    console.warn(`⚠️ Смена режима не принята (попытка ${attempt}): ${error.message}`);
                    await new Promise(resolve => setTimeout(resolve, blocked ? 5000 : 3000));
                }
            }
            if (lastError) {
                throw isMemberModeBlocked(lastError)
                    ? new Error('device is still an MWS member of the router — mode change is blocked ' +
                        '(system mode: execute blocked in MWS member mode); switch and port forwarding were not changed')
                    : lastError;
            }
    
            // ✅ КОРОТКАЯ ПАУЗА МЕЖДУ КОМАНДАМИ
            await new Promise(resolve => setTimeout(resolve, 2000));
    
            // ✅ ОТПРАВЛЯЕМ КОМАНДУ ПЕРЕЗАГРУЗКИ С ПОВТОРЕНИЕМ
            console.log(`🔄 Отправка команды перезагрузки...`);
            let rebootResult;
            try {
                rebootResult = await makeAuthenticatedRequest(
                    finalDeviceUrl,
                    'admin',
                    password,
                    '/rci/system/reboot', 
                    'POST',
                    {}
                );
                console.log(`✅ Команда перезагрузки отправлена:`, rebootResult);
            } catch (error) {
                console.warn(`⚠️ Первая попытка перезагрузки не удалась: ${error.message}`);
                console.log(`🔄 Повторная отправка команды перезагрузки...`);
                // Повторная попытка
                await new Promise(resolve => setTimeout(resolve, 3000));
                rebootResult = await makeAuthenticatedRequest(
                    finalDeviceUrl,
                    'admin',
                    password,
                    '/rci/system/reboot', 
                    'POST',
                    {}
                );
                console.log(`✅ Команда перезагрузки отправлена (повторно):`, rebootResult);
            }
    
            // ✅ ПРОВЕРЯЕМ ЧТО КОМАНДЫ УСПЕШНО ОТПРАВЛЕНЫ
            console.log(`📋 Итог отправки команд:`);
            console.log(`   - Смена режима: ${changeResult ? 'Успешно' : 'Ошибка'}`);
            console.log(`   - Перезагрузка: ${rebootResult ? 'Успешно' : 'Ошибка'}`);
    
            return { changeResult, rebootResult };
    
        } catch (error) {
            console.error(`❌ Критическая ошибка отправки команды смены режима:`, error);
            throw new Error(`Не удалось отправить команды на устройство: ${error.message}`);
        }
    }
    // LAN-порт экстендера → его VLAN, прочь из VLAN роутера; результат
    // проверяется на коммутаторе, не подтвердился — ошибка (switchDetach.js)
    static async reconfigureSwitchWithLocalVlan(deviceId, routerId) {
        const device = getDeviceById(deviceId);
        if (!device) {
            throw new Error(`Устройство ${deviceId} не найдено`);
        }
        const router = getParamRouter(routerId);
        if (!router) {
            throw new Error(`Роутер ${routerId} недоступен или не найден`);
        }
        console.log(`🔧 Перенастройка свича для отключения экстендера ${deviceId} от роутера ${routerId}`);
        await detachSwitchPort(device, router);
    }
    static async verifyDeviceAvailability(deviceId, maxAttempts = 20, delay = 15000, deviceUrl = null) {
        const device = getDeviceById(deviceId);
        if (!device) {
            throw new Error(`Устройство ${deviceId} не найдено`);
        }
    
        // ✅ ИСПОЛЬЗУЕМ ПЕРЕДАННЫЙ URL ИЛИ checkDeviceMode
        let checkUrl = deviceUrl;
        if (!checkUrl) {
            checkUrl = device.checkDeviceMode || device.URL || device.url;
        }
        
        console.log(`⏳ Ожидание доступности устройства ${deviceId} (${checkUrl})...`);
        
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
            try {
                console.log(`🔍 Попытка ${attempt}/${maxAttempts}: проверка доступности...`);
                
                const isAccessible = await this.simpleAvailabilityCheck(checkUrl);
                if (isAccessible) {
                    console.log(`✅ Устройство ${deviceId} доступно! (попытка ${attempt}/${maxAttempts})`);
                    return true;
                }
                
                console.log(`⌛ Устройство еще не доступно...`);
                
            } catch (error) {
                console.log(`⚠️ Ошибка проверки доступности: ${error.message}`);
            }
    
            if (attempt === maxAttempts) {
                throw new Error(`Устройство ${deviceId} не стало доступным после ${maxAttempts} попыток`);
            }
    
            const timeRemaining = ((maxAttempts - attempt) * delay) / 60000;
            console.log(`💤 Ожидание ${delay/1000} сек... (осталось ~${timeRemaining.toFixed(1)} мин)`);
            await new Promise(resolve => setTimeout(resolve, delay));
        }
    }

/**
 * Простая проверка доступности устройства
 */
static async simpleAvailabilityCheck(url) {
    try {
        const response = await fetch(url, {
            method: 'GET',
            timeout: 5000,
            headers: {
                'User-Agent': 'Mozilla/5.0'
            }
        });
        return response.status === 200;
    } catch (error) {
        return false;
    }
}
static async removeIptablesRulesOnly(deviceId, routerId) {
    let sshManager = null;
    
    try {
        console.log(`🔧 Удаление iptables правил для устройства ${deviceId} и роутера ${routerId}`);
        
        const device = getDeviceById(deviceId);
        const router = getParamRouter(routerId);
        
        if (!device || !router) {
            throw new Error(`Устройство или роутер не найдены`);
        }
        // 🔧 правка 28: единый SSH-конфиг (fail-fast, без кредо-дефолтов).
        // cfg ДО лога: при отсутствии env падаем до всяких попыток подключения
        const cfg = getSSHConfig();
        console.log(`📋 Параметры подключения:`, {
            host: cfg.host,
            port: cfg.port,
            username: cfg.username
        });

        sshManager = new SSHManager(cfg.host, cfg.port, cfg.username, cfg.privateKeyPath);

        
        await sshManager.connect();
        console.log(`✅ SSH подключение установлено`);
        
        // ✅ ИНИЦИАЛИЗИРУЕМ DOCKER MANAGER
        const dockerManager = new DockerManager(sshManager);
        console.log(`✅ DockerManager инициализирован`);

        // ✅ УДАЛЯЕМ ПРАВИЛА ПРОБРОСА ПОРТОВ
        console.log(`🔧 Запускаем removePortForwarding...`);
        await dockerManager.removePortForwarding(deviceId, routerId);
        
        console.log(`✅ Правила проброса портов удалены для устройства ${deviceId}`);

    } catch (error) {
        console.error(`❌ Ошибка удаления iptables правил:`, error);
        throw error;
    } finally {
        if (sshManager) {
            sshManager.disconnect();
            console.log(`🔧 SSH подключение закрыто`);
        }
    }
}
}