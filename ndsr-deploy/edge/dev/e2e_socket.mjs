// DEV: подключение socket.io через NPM с cookie сессии (после dev/e2e_login.py).
//   NODE_EXTRA_CA_CERTS=dev/state/certs/ndsr-dev-ca.crt node dev/e2e_socket.mjs <cookie-file> [origin]
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(new URL('../../../ndsr-app/package.json', import.meta.url));
const { io } = require('socket.io-client');

const cookie = fs.readFileSync(process.argv[2], 'utf8').trim();
const origin = process.argv[3] || 'https://ndsr.localhost:18443';
const socket = io('https://ndsr.localhost:18443', {
    path: '/socket.io/', transports: ['polling', 'websocket'],
    extraHeaders: { Cookie: cookie, Origin: origin }, reconnection: false, timeout: 8000,
});
const got = {};
const done = (code) => { console.log(JSON.stringify(got, null, 1)); socket.close(); process.exit(code); };
socket.on('connect', () => { got.connected = true; got.transport = socket.io.engine.transport.name; });
socket.io.engine?.on?.('upgrade', (t) => { got.upgraded = t.name; });
socket.on('connect_error', (e) => { got.connect_error = e.message; done(1); });
socket.on('CLIENT_IP', (id) => { got.CLIENT_IP = id; });
socket.on('AUTH_INFO', (i) => { got.AUTH_INFO = { userId: i.userId, name: i.name, isAdmin: i.isAdmin, mode: i.mode }; });
socket.on('device:users', (u) => { got.users = u.map(x => `${x.id}=${x.name}`); });
setTimeout(() => {
    socket.emit('admin:whoami', (r) => { got.whoami = r; socket.emit('device:reloadConfigs', (r2) => { got.reloadConfigs = r2?.success ?? r2; setTimeout(() => done(0), 500); }); });
}, 1500);
