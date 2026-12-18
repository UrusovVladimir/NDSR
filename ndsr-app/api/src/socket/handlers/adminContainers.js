// socket/handlers/adminContainers.js — контейнеры устройств (только админ):
//   admin:containersList   → { success, containers: [...], dhcpNet }
//   admin:containerAction  { deviceId, action: start|recreate, tempDhcp }
//                          → { success, steps, error? }
// Логика — services/containerAdmin.js. Одновременно — одна операция.
import { on } from '../wrap.js';
import { requireAdmin } from '../../services/adminService.js';
import { listContainers, containerAction, helperNet } from '../../services/containerAdmin.js';

export function register(socket) {
  on(socket, 'admin:containersList', async (callback) => {
    requireAdmin(socket);
    callback({ success: true, containers: await listContainers(), dhcpNet: helperNet() });
  });

  on(socket, 'admin:containerAction', async (data, callback) => {
    requireAdmin(socket);
    const { deviceId, action, tempDhcp } = data || {};
    // stop — только для «Relay как WAN» (сервер сам), из окна админа — нет
    if (!['start', 'recreate'].includes(action)) throw new Error(`Unknown action: ${action}`);
    console.log(`[ADMIN] ${socket.clientIp}: container ${action} device ${deviceId}${tempDhcp ? ' (temporary DHCP)' : ''}`);
    callback(await containerAction({ deviceId, action, tempDhcp: !!tempDhcp, by: socket.clientIp }));
  });
}
