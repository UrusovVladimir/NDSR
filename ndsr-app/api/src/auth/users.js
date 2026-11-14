// auth/users.js — справочник «кто есть кто» для интерфейса (имена в бронях,
// чате, файлах).
//
//   ip    — users.json: [{ ip, name }] (как раньше, правится из портала);
//   proxy — пользователи заводятся в Authentik; сюда попадает каждый, кто
//           хоть раз вошёл (логин, имя, почта, последний вход). Файл
//           AUTH_USERS_PATH (по умолчанию auth_users.json рядом с users.json)
//           нужен, чтобы имена владельцев броней были видны и после рестарта.
//
// Клиенту уходит единый формат: [{ id, ip, name }] — id (и ip) совпадает с bookedBy.
import path from 'path';
import { users } from '../devices.js';
import { isProxyMode } from './identity.js';
import { PersistentMap } from '../utils/persistentMap.js';

const defaultPath = () => path.join(path.dirname(process.env.USER_CONFIG_PATH || './users.json'), 'auth_users.json');
const directory = isProxyMode()
    ? new PersistentMap(process.env.AUTH_USERS_PATH || defaultPath())
    : null;

// Отметить вход пользователя. true — справочник изменился (надо разослать).
export function rememberUser(who) {
    if (!directory || !who?.ok) return false;
    const prev = directory.get(who.userId);
    const next = {
        name: who.name || who.userId,
        email: who.email || '',
        lastSeen: Date.now(),
    };
    // lastSeen пишем на диск не чаще раза в час — без лишних записей
    const visibleChanged = !prev || prev.name !== next.name || prev.email !== next.email;
    if (visibleChanged || Date.now() - (prev.lastSeen || 0) > 3600_000) directory.set(who.userId, next);
    return visibleChanged;
}

export function getUserName(userId) {
    if (!userId || userId === 'unknown') return 'Unknown User';
    if (directory) return directory.get(userId)?.name || String(userId);
    const u = users.find(x => String(x.ip).trim() === String(userId).trim());
    if (u?.name) return u.name;
    return `User_${String(userId).split('.').pop()}`;
}

export function publicUsers() {
    if (directory) {
        return [...directory.entries()]
            // ip = id: старый фронт (чат, упоминания, BookingStatus) ищет
            // пользователя по полю ip — исторически это ключ пользователя
            .map(([id, u]) => ({ id, ip: id, name: u.name || id }))
            .sort((a, b) => a.name.localeCompare(b.name));
    }
    return users.map(u => ({ ...u, id: u.ip }));
}

// В режиме proxy пользователи живут в Authentik — правка из портала запрещена
export function assertUsersEditable() {
    if (isProxyMode()) throw new Error('Users are managed in Authentik (AUTH_MODE=proxy).');
}

