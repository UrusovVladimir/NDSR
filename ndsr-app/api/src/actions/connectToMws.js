import {TelnetConnection} from "./telnetClassEthernet.js"
import {getParamRouter, devices, wanTypes} from "../devices.js";
import { getManagmentID } from "./getManagmentID.js";
import { detachSwitchPort } from "./switchDetach.js";
import { rebootDevice } from "./rebootDevice.js";

// ✅ ОБНОВЛЕННАЯ ФУНКЦИЯ - ПРИНИМАЕТ ОБЪЕКТ ДАННЫХ
async function connectToMws(data, universalPromptRegex) {
    let connection = null;
    
    try {
        const { 
            deviceId, 
            routerId, 
            action, 
            routerPassword, 
            useDevicePassword = true 
        } = data;

        console.log("🔗 MWS Connection Parameters (new format):", { 
            deviceId, 
            routerId, 
            action,
            hasRouterPassword: !!routerPassword,
            useDevicePassword
        });

        // ✅ ПОЛУЧАЕМ УСТРОЙСТВА С ПРОВЕРКОЙ
        const extender = devices.find(extender => String(extender.id) === String(deviceId));
        const router = getParamRouter(routerId);

        if (!extender) {
            throw new Error(`Extender with ID ${deviceId} not found`);
        }
        if (!router) {
            throw new Error(`Router with ID ${routerId} not found`);
        }

        // ✅ ПРОВЕРКА И УСТАНОВКА ЗНАЧЕНИЙ ПО УМОЛЧАНИЮ
        if (!router.vlanLocal) {
            console.warn('⚠️ Router missing vlanLocal property, using default value');
            router.vlanLocal = '100';
        }
        if (!extender.vlanLocal) {
            console.warn('⚠️ Extender missing vlanLocal property, using default value');
            extender.vlanLocal = '200';
        }

        // Отключение: порт в свой VLAN с проверкой (не вышло — ошибка), затем
        // перезагрузка устройства
        if (action === 'disconnect' || action === 'extender_disconnect') {
            await detachSwitchPort(extender, router);
            try {
                await rebootDevice(deviceId);
                console.log(`✅ Устройство ${deviceId} перезагружено после отключения, ждём 10 секунд`);
                await new Promise(resolve => setTimeout(resolve, 10000));
            } catch (rebootError) {
                console.warn(`⚠️ Не удалось перезагрузить устройство ${deviceId}: ${rebootError.message}`);
            }
            console.log("✅ MWS operation completed successfully");
            return;
        }

        let PVID = wanTypes.find(command => "onVlanPVID" === command.setting);
        let VLAN_ACCESS = wanTypes.find(command => "onVlanFixPort" === command.setting);
        let VLAN_TRUNKING = wanTypes.find(command => "VlanTrunking" === command.setting);
        let lanVlan = router.vlanLocal;
        // 🔧 B23: router.port может отсутствовать в конфиге — тогда
        // 'interface port-channel' ушёл бы БЕЗ порта (риск применения не туда)
        let PORTS = [extender.switchPortLan, router.port].filter(Boolean);
        if (PORTS.length < 2) {
            console.warn(`⚠️ B23: неполный список портов для MWS ${deviceId}:`, {
                extenderPort: extender.switchPortLan,
                routerPort: router.port,
                hint: 'у роутера должно быть поле port (порт коммутатора)'
            });
        }
        
        const IPs = process.env.SWITCH_IPs;
        const switchAddress = getManagmentID(IPs);
        const switchBaseUrl = switchAddress[extender.switchID];
        
        // ✅ СОЗДАЕМ СОЕДИНЕНИЕ
        connection = new TelnetConnection(switchBaseUrl, process.env.SWITCH_LOGIN, process.env.SWITCH_PASSWORD);
        
        console.log("🔗 MWS Connection Details:", { 
            extender: extender.hwId, 
            router: router.hwId, 
            action: action,
            extenderVlan: extender.vlanLocal, 
            routerVlan: router.vlanLocal,
            switch: switchBaseUrl,
            ports: PORTS
        });

        await connection.connect();

        // ✅ ВХОДИМ В РЕЖИМ КОНФИГУРАЦИИ ОДИН РАЗ
        await connection.executeCommand('configure', null, universalPromptRegex);

        // ✅ ПОДКЛЮЧЕНИЕ (оставляем без изменений)
        console.log(`🔗 CONNECT: Applying router VLAN ${lanVlan} to ports ${PORTS.join(', ')}`);
        
        // 1. Настройка PVID для порта экстендера
        console.log("📋 Applying PVID commands:");
        for (let cmd of PVID.commands) {
            let param = null;
            if (cmd === 'interface port-channel') {
                param = extender.switchPortLan;
            } else if (cmd === 'pvid') {
                param = lanVlan; // VLAN роутера при подключении
            }
            console.log(`➡️ PVID: ${cmd} ${param || ''}`);
            await connection.executeCommand(cmd, param, universalPromptRegex);
        }

        // 2. Выходим из интерфейса перед настройкой VLAN
        await connection.executeCommand("exit", null, universalPromptRegex);

        // 3. Настройка VLAN access
        console.log("📋 Applying VLAN Access commands:");
        await connection.executeCommand("vlan", lanVlan, universalPromptRegex);
        for (let cmd of VLAN_ACCESS.commands) {
            console.log(`➡️ VLAN Access: ${cmd} ${extender.switchPortLan}`);
            await connection.executeCommand(cmd, extender.switchPortLan, universalPromptRegex);
        }
        await connection.executeCommand("exit", null, universalPromptRegex);

        // 4. Настройка VLAN trunking для всех портов
        console.log("📋 Applying VLAN Trunking commands:");
        for (let port of PORTS) {
            await connection.executeCommand("vlan", lanVlan, universalPromptRegex);
            for (let cmd of VLAN_TRUNKING.commands) {
                let param = null;
                if (cmd === 'interface port-channel') {
                    param = port;
                }
                console.log(`➡️ VLAN Trunking: ${cmd} ${param || ''} (port: ${port})`);
                await connection.executeCommand(cmd, param, universalPromptRegex);
            }
            await connection.executeCommand("exit", null, universalPromptRegex);
        }

        // ✅ ВЫХОДИМ ИЗ РЕЖИМА КОНФИГУРАЦИИ
        await connection.executeCommand("exit", null, universalPromptRegex);
        
        console.log("✅ MWS operation completed successfully");

    } catch (error) {
        console.error('❌ MWS Connection Error:', error);
        throw error;
    } finally {
        // ✅ ГАРАНТИРОВАННОЕ ЗАКРЫТИЕ СОЕДИНЕНИЯ С ПРОВЕРКОЙ
        if (connection) {
            try {
                await connection.end();
                console.log("🔒 Connection closed successfully");
            } catch (closeError) {
                console.warn("⚠️ Error closing connection:", closeError.message);
            }
        }
    }
}

export {
    connectToMws
}