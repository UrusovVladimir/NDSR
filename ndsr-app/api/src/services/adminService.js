// services/adminService.js — администраторы портала.
// Кто админ, решается при подключении (auth/identity.js) и лежит в
// socket.isAdmin:
//   AUTH_MODE=ip    — IP клиента входит в ADMIN_IPS (через запятую);
//   AUTH_MODE=proxy — пользователь в группе Authentik AUTH_ADMIN_GROUP
//                     (по умолчанию ndsr-admins).
import { isProxyMode } from '../auth/identity.js';

const isAdmin = (socket) => !!socket?.isAdmin;

function requireAdmin(socket) {
  if (!isAdmin(socket)) {
    throw new Error('Available to portal administrators only.');
  }
}

export { isAdmin, requireAdmin };

// Служебные операции (добавить/удалить устройство, cron, reloadConfigs):
// при входе через Authentik — только админам; в режиме ip — всем, как раньше.
function requireAdminWhenAuthenticated(socket) {
  if (isProxyMode()) requireAdmin(socket);
}

export { requireAdminWhenAuthenticated };
