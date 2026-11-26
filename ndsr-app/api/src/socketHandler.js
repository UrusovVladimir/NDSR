import { broadcastDevicesStatus } from './services/statusService.js';
import { sendInitData } from './services/initData.js';
import { startBackgroundTasks, initPasswordSystem } from './bootstrap.js';
import { AUTH_MODE, isProxyMode, clientAuthInfo } from './auth/identity.js';
import { rememberUser, publicUsers } from './auth/users.js';
import { register as registerAdmin } from './socket/handlers/admin.js';
import { register as registerPower } from './socket/handlers/power.js';
import { register as registerWan } from './socket/handlers/wan.js';
import { register as registerMode } from './socket/handlers/mode.js';
import { register as registerBooking } from './socket/handlers/booking.js';
import { register as registerAccess } from './socket/handlers/access.js';
import { register as registerFirmware } from './socket/handlers/firmware.js';
import { register as registerPasswords } from './socket/handlers/passwords.js';
import { register as registerChat } from './socket/handlers/chat.js';
import { register as registerVm } from './socket/handlers/vm.js';
import { register as registerAdminBulk } from './socket/handlers/adminBulk.js';
import { register as registerAdminContainers } from './socket/handlers/adminContainers.js';
import { register as registerConsoleCapture } from './socket/handlers/consoleCapture.js';
import { register as registerConsoleTerminal } from './socket/handlers/consoleTerminal.js';
import { register as registerLanWan } from './socket/handlers/lanWan.js';

// Кто подключился, определяется ДО подключения — в io.use (server.js) через
// auth/identity.js, и лежит в socket.data.who:
//   userId   — id пользователя: ключ брони, чата, VM (IP в AUTH_MODE=ip,
//              логин Authentik в AUTH_MODE=proxy);
//   remoteIp — сетевой адрес браузера (только для правила RDP к тестовой VM);
//   isAdmin  — ADMIN_IPS (ip) или группа ndsr-admins (proxy).
const VPN_IP_PREFIXES = (process.env.VPN_IP_PREFIXES || '172.16.').split(',');
// proxy: раз в N минут сокет переподключается — заново через NPM/Authentik,
// чтобы пользователь, чью сессию завершили (выход, деактивация, удаление
// сессий в Authentik), не остался в открытой вкладке портала. Исключение из
// группы само по себе действующую сессию НЕ прерывает (docs/auth/authentik.md)
const RECHECK_MS = Math.max(1, Number(process.env.AUTH_SOCKET_RECHECK_MIN || 30)) * 60_000;

startBackgroundTasks();

function setupEvents(socket, io) {
  const who = socket.data.who;
  socket.userId = who.userId;
  socket.remoteIp = who.remoteIp;
  socket.isAdmin = who.isAdmin;
  socket.userName = who.name;

  // Аудит: подключение из неожиданной подсети
  if (!VPN_IP_PREFIXES.some(p => String(socket.remoteIp).startsWith(p))) {
    console.warn(`⚠️ Client from unexpected subnet: ${socket.remoteIp}`);
  }
  console.log('🔗 Client connected:', {
    user: socket.userId,
    ip: socket.remoteIp,
    admin: socket.isAdmin,
    mode: AUTH_MODE
  });

  if (rememberUser(who)) io.emit('device:users', publicUsers());

  // Имя события историческое: фронт берёт из него id текущего пользователя
  socket.emit('CLIENT_IP', socket.userId);
  socket.emit('AUTH_INFO', clientAuthInfo(who));

  if (isProxyMode()) {
    const timer = setTimeout(() => {
      socket.emit('auth:recheck');
      socket.disconnect(true);
    }, RECHECK_MS + Math.floor(Math.random() * 60_000));
    socket.on('disconnect', () => clearTimeout(timer));
  }

  registerAdmin(socket, io);
  registerPower(socket, io);
  registerWan(socket, io);
  registerMode(socket, io);
  registerBooking(socket, io);
  registerAccess(socket, io);
  registerFirmware(socket, io);
  registerPasswords(socket, io);
  registerChat(socket, io);
  registerVm(socket, io);
  registerAdminBulk(socket, io);
  registerAdminContainers(socket);
  registerConsoleCapture(socket);
  registerConsoleTerminal(socket);
  registerLanWan(socket, io);
}

export {
  sendInitData,
  setupEvents,
  broadcastDevicesStatus,
  initPasswordSystem
}
