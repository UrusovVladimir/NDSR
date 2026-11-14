// auth/identity.js — кто прислал запрос (socket.io и HTTP API).
//
// Два режима (AUTH_MODE):
//   ip     — как было всегда: пользователь = IP клиента (users.json), админ —
//            IP из ADMIN_IPS. Логинов нет. Стенды 77/78.
//   proxy  — перед бэкендом NPM + Authentik (docs/auth/backend.md):
//            пользователь = логин из заголовка X-authentik-username, который
//            NPM ставит ТОЛЬКО после успешной проверки сессии в Authentik.
//            Заголовкам верим лишь от адресов AUTH_TRUSTED_PROXIES (NPM);
//            запрос с любого другого адреса отклоняется целиком.
//
// Результат identify():
//   { ok: true,  userId, name, email, groups, isAdmin, remoteIp }
//   { ok: false, reason }
// userId — ключ брони/чата/VM (bookedBy, attachedBy, …), remoteIp — сетевой
// адрес браузера (нужен только для правила RDP к тестовой VM).
import { resolveClientIp } from '../utils/clientIp.js';

const MODES = new Set(['ip', 'proxy']);
const rawMode = String(process.env.AUTH_MODE || 'ip').trim().toLowerCase();
if (!MODES.has(rawMode)) {
    // Опечатка в режиме не должна молча открыть портал — падаем при старте
    throw new Error(`AUTH_MODE must be "ip" or "proxy", got "${process.env.AUTH_MODE}"`);
}
export const AUTH_MODE = rawMode;
export const isProxyMode = () => AUTH_MODE === 'proxy';

const ADMIN_GROUP = String(process.env.AUTH_ADMIN_GROUP || 'ndsr-admins').trim();

// ------------------------------------------------ доверенные прокси (IPv4)
const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const ipToInt = (ip) => ip.split('.').reduce((acc, o) => ((acc << 8) | Number(o)) >>> 0, 0);

function parseCidrList(value) {
    return String(value || '').split(',').map(s => s.trim()).filter(Boolean).map((item) => {
        const [ip, bitsRaw] = item.split('/');
        const bits = bitsRaw === undefined ? 32 : Number(bitsRaw);
        if (!IPV4.test(ip) || !Number.isInteger(bits) || bits < 0 || bits > 32) {
            throw new Error(`AUTH_TRUSTED_PROXIES: bad entry "${item}" (IPv4 or IPv4/mask expected)`);
        }
        const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
        return { net: (ipToInt(ip) & mask) >>> 0, mask };
    });
}

const TRUSTED = parseCidrList(process.env.AUTH_TRUSTED_PROXIES);
if (isProxyMode() && TRUSTED.length === 0) {
    throw new Error('AUTH_MODE=proxy requires AUTH_TRUSTED_PROXIES (IP of NPM, e.g. 10.10.22.240)');
}

const normalizeAddr = (addr) => String(addr || '').replace(/^::ffff:/, '');

export function isTrustedProxy(addr) {
    const ip = normalizeAddr(addr);
    if (!IPV4.test(ip)) return false;
    const n = ipToInt(ip);
    return TRUSTED.some(({ net, mask }) => ((n & mask) >>> 0) === net);
}

// ------------------------------------------------ заголовки Authentik
// Node читает значения заголовков как latin1, Authentik шлёт UTF-8 —
// перекодируем, иначе «Иван» превратится в кракозябры.
const utf8Header = (v) => {
    if (v === undefined || v === null) return '';
    const s = Array.isArray(v) ? v[0] : String(v);
    try { return Buffer.from(s, 'latin1').toString('utf8').trim(); } catch { return s.trim(); }
};

// Логин: буквы/цифры (в т.ч. не латиница), . _ @ + - ; до 150 символов
// (ограничение Authentik). Ничего другого в ключи брони не пускаем.
const USERNAME = /^[\p{L}\p{N}._@+-]{1,150}$/u;

function identifyProxy(headers, remoteAddress) {
    if (!isTrustedProxy(remoteAddress)) {
        return { ok: false, reason: `request not from trusted proxy (${normalizeAddr(remoteAddress)})` };
    }
    const username = utf8Header(headers['x-authentik-username']);
    if (!username) return { ok: false, reason: 'no X-authentik-username (forward auth not applied?)' };
    if (!USERNAME.test(username)) return { ok: false, reason: 'invalid username in X-authentik-username' };

    const groups = utf8Header(headers['x-authentik-groups']).split('|').map(g => g.trim()).filter(Boolean);
    const realIp = String(headers['x-real-ip'] || '').trim();
    return {
        ok: true,
        userId: username,
        name: utf8Header(headers['x-authentik-name']).slice(0, 100) || username,
        email: utf8Header(headers['x-authentik-email']).slice(0, 200),
        groups,
        isAdmin: groups.includes(ADMIN_GROUP),
        remoteIp: IPV4.test(realIp) ? realIp : 'unknown',
    };
}

// ------------------------------------------------ режим ip (как раньше)
function adminIps() {
    return new Set(String(process.env.ADMIN_IPS || '').split(',').map(s => s.trim()).filter(Boolean));
}

function identifyIp(headers, remoteAddress) {
    const ip = resolveClientIp(headers, remoteAddress);
    return { ok: true, userId: ip, name: null, email: '', groups: [], isAdmin: adminIps().has(ip), remoteIp: ip };
}

export function identify(headers = {}, remoteAddress = null) {
    return isProxyMode() ? identifyProxy(headers, remoteAddress) : identifyIp(headers, remoteAddress);
}

// ------------------------------------------------ Origin (CSRF / CSWSH)
// В режиме proxy вход — cookie Authentik, а её браузер приложит и к запросу
// с чужого сайта. Поэтому запросы с чужим Origin отклоняем. Нет Origin —
// пропускаем: браузер не ставит его на обычные same-origin GET, а cross-site
// WebSocket/fetch без Origin не бывает.
const ALLOWED_ORIGINS = new Set(String(process.env.AUTH_ALLOWED_ORIGINS || process.env.AUTH_PUBLIC_URL || '')
    .split(',').map(s => s.trim().replace(/\/$/, '').toLowerCase()).filter(Boolean));
if (isProxyMode() && ALLOWED_ORIGINS.size === 0) {
    throw new Error('AUTH_MODE=proxy requires AUTH_PUBLIC_URL (portal URL, e.g. https://ndsr.example.com)');
}

export function isOriginAllowed(origin) {
    if (!isProxyMode()) return true;
    if (!origin) return true;
    return ALLOWED_ORIGINS.has(String(origin).replace(/\/$/, '').toLowerCase());
}

// ------------------------------------------------ данные для клиента
// Шаблоны публичных адресов устройств: {slug} → kn-4210 (см. npm-sync.mjs).
export function clientAuthInfo(who) {
    const proxy = isProxyMode();
    return {
        mode: AUTH_MODE,
        userId: who.userId,
        name: who.name || null,
        email: who.email || '',
        isAdmin: !!who.isAdmin,
        logoutUrl: proxy ? '/outpost.goauthentik.io/sign_out' : null,
        accountUrl: proxy ? (process.env.AUTH_ACCOUNT_URL || null) : null,
        deviceWebUrl: proxy ? (process.env.AUTH_DEVICE_WEB_URL || null) : null,
        deviceVncUrl: proxy ? (process.env.AUTH_DEVICE_VNC_URL || null) : null,
    };
}

console.log(`🔐 Auth mode: ${AUTH_MODE}${isProxyMode()
    ? ` (trusted proxies: ${process.env.AUTH_TRUSTED_PROXIES}, admin group: ${ADMIN_GROUP})`
    : ' (user = client IP)'}`);
