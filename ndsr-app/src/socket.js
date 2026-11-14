import { reactive } from "vue";
import { io } from "socket.io-client";

export const state = reactive({
    connected: false,
    // AUTH_INFO от бэкенда (stores/useAuthStore.js). Слушаем здесь, при
    // создании сокета: событие приходит сразу после подключения, раньше,
    // чем смонтируются компоненты.
    authInfo: null,
    //fooEvents: [],
    //barEvents: []
});

// Пустой VITE_WS_HOST — подключаемся к адресу страницы (nginx проксирует
// /socket.io/ на бэкенд). io('') дал бы битый URL "http://".
export const socket = io(import.meta.env.VITE_WS_HOST || undefined, {
    path: "/socket.io/",
    transports: ['websocket', 'polling']
  });

socket.on("AUTH_INFO", (data) => { state.authInfo = data || null; });

// ✅ ГЛОБАЛЬНЫЕ ОБРАБОТЧИКИ ПОДКЛЮЧЕНИЯ
socket.on("connect", () => {
    console.log('🔌 Socket connected');
    state.connected = true;
    
    // Триггерим глобальное событие для всех компонентов/stores
    window.dispatchEvent(new CustomEvent('socket:connected', {
        detail: { socketId: socket.id }
    }));
});

socket.on("disconnect", () => {
    console.log('🔌 Socket disconnected');
    state.connected = false;
    
    window.dispatchEvent(new CustomEvent('socket:disconnected'));
});

// 🔐 Сессия Authentik (AUTH_MODE=proxy). Когда вход истёк, NPM отвечает на
// запросы сокета редиректом на страницу входа — сокет видит только ошибку
// подключения. Проверяем /api/auth/me без следования редиректу:
//   редирект или 401 → перезагружаем страницу (NPM покажет вход);
//   200 → сессия жива, просто переподключаемся.
// В режиме ip /api/auth/me всегда 200 — поведение прежнее.
let sessionCheck = null;
let lastSessionCheck = 0;
let retryTimer = null;
// Сокет мог закрыть сервер (auth:recheck) — тогда socket.io сам не
// переподключится. Если проверку пришлось пропустить или она не удалась,
// пробуем позже, пока сокет не поднимется.
const retryLater = () => {
    if (retryTimer) return;
    retryTimer = setTimeout(() => { retryTimer = null; checkSessionAndReconnect(); }, 10_000);
};
export function checkSessionAndReconnect() {
    if (sessionCheck || Date.now() - lastSessionCheck < 10_000) {
        if (!socket.connected) retryLater();
        return;
    }
    lastSessionCheck = Date.now();
    const apiBase = import.meta.env.VITE_API_URL || '';
    sessionCheck = fetch(`${apiBase}/api/auth/me`, { redirect: 'manual', cache: 'no-store', credentials: 'same-origin' })
        .then((res) => {
            if (res.type === 'opaqueredirect' || res.status === 401) {
                console.warn('🔐 Session expired — reloading to sign in');
                window.location.reload();
            } else if (!socket.connected) {
                socket.connect();
            }
        })
        .catch(() => { if (!socket.connected) retryLater(); })
        .finally(() => { sessionCheck = null; });
}

socket.on("connect_error", () => checkSessionAndReconnect());

// Бэкенд периодически закрывает сокет (AUTH_SOCKET_RECHECK_MIN), чтобы
// переподключение заново прошло проверку входа в NPM/Authentik
socket.on("auth:recheck", () => {
    lastSessionCheck = 0;
    setTimeout(checkSessionAndReconnect, 500);
});

socket.on("reconnect", () => {
    console.log('🔁 Socket reconnected');
    state.connected = true;
    
    window.dispatchEvent(new CustomEvent('socket:reconnected', {
        detail: { socketId: socket.id }
    }));
});

/*socket.on("foo", (...args) => {
    state.fooEvents.push(args);
});

socket.on("bar", (...args) => {
    state.barEvents.push(args);
});*/