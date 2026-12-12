#!/usr/bin/env node
// npm-sync.mjs — приводит хосты Nginx Proxy Manager в соответствие с NDSR.
//
// Что делает (идемпотентно, можно запускать сколько угодно раз):
//   1. входит в API NPM (логин/пароль администратора NPM из env);
//   2. находит или создаёт сертификат на <домен> и *.<домен>
//      (Let's Encrypt через DNS Selectel/Beget или свой файл сертификата);
//   3. создаёт/обновляет proxy-хосты:
//        auth.<домен>           → Authentik (страница входа)
//        <домен>                → портал: статика фронта, /socket.io/ и /api/ → бэкенд,
//                                 /api/v1/ → бэкенд без входа Authentik (токен API),
//                                 /guacamole/ → браузерный RDP бэкенда
//        <slug>.<домен>         → веб устройства (контейнер:порт)
//        vnc-<slug>.<домен>     → noVNC устройства (контейнер:6080)
//      все, кроме auth, — только после входа (forward auth Authentik);
//   4. удаляет созданные им раньше хосты, которых больше нет (устройство убрали).
//      Чужие хосты (без метки «# ndsr-managed») не трогает.
//
// Куда NPM ходит за устройством (devices.mode, можно переопределить для
// устройства в devices.overrides.<id>.mode):
//   container — по имени контейнера CFK и порту внутри него (NPM в сети устройств);
//   url       — на адрес из devices.json (IP docker-хоста:порт), как браузер без NPM;
//   auto      — container, если такой контейнер есть на хосте, иначе url.
//
// Запуск:
//   node scripts/npm-sync.mjs --config stands/196/npm-sync.json [--dry-run]
// Секреты — из переменных окружения (обычно из того же .env, что у compose):
//   NPM_ADMIN_EMAIL, NPM_ADMIN_PASSWORD           — вход в NPM
//   certificate.type=letsencrypt-dns, по certificate.dnsProvider:
//     selectelv2: SELECTEL_ACCOUNT_ID, SELECTEL_PROJECT_NAME, SELECTEL_USERNAME, SELECTEL_PASSWORD
//     beget:      BEGET_API_LOGIN, BEGET_API_PASSWORD
//     другой плагин NPM: NPM_DNS_CREDENTIALS — готовый текст credentials
// Подробно: docs/auth/npm.md
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const MARK = '# ndsr-managed';
const SNIPPETS = '/data/nginx/custom/ndsr';

// ------------------------------------------------------------ аргументы
const args = process.argv.slice(2);
const opt = (name) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
};
const flag = (name) => args.includes(name);
const configPath = opt('--config');
const envFile = opt('--env-file');
const dryRun = flag('--dry-run');
if (!configPath) {
    console.error('Usage: node npm-sync.mjs --config <file.json> [--env-file <.env>] [--dry-run]');
    process.exit(2);
}

// Простейший разбор .env (KEY=VALUE, # комментарии), чтобы не тащить dotenv
if (envFile) {
    for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
        const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
        if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
    }
}

const configDir = path.dirname(path.resolve(configPath));
const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
const rel = (p) => (p && !path.isAbsolute(p) ? path.join(configDir, p) : p);

const need = (v, what) => {
    if (v === undefined || v === null || v === '') throw new Error(`Missing ${what}`);
    return v;
};

const baseDomain = need(cfg.baseDomain, 'baseDomain').toLowerCase();
const publicPort = Number(cfg.publicPort || 443);
const portSuffix = publicPort === 443 ? '' : `:${publicPort}`;
const portalHost = (cfg.portalHost || baseDomain).toLowerCase();
const authHost = (cfg.authHost || `auth.${baseDomain}`).toLowerCase();
const authUrl = `https://${authHost}${portSuffix}`;

// ------------------------------------------------------------ устройства
// slug — часть имени хоста: KN-4210 → kn-4210. Та же функция во фронте
// (ndsr-app/src/utils/publicUrls.js) — менять синхронно.
export function deviceSlug(hwId) {
    return String(hwId || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

function parseUrl(u) {
    try { return u ? new URL(u) : null; } catch { return null; }
}

function loadDevices(containerNames) {
    const d = cfg.devices || {};
    const file = rel(need(d.file, 'devices.file'));
    const list = JSON.parse(fs.readFileSync(file, 'utf8'));
    const mode = d.mode || 'container';
    const overrides = d.overrides || {};
    const exclude = new Set((d.exclude || []).map(String));
    const vncPort = Number(d.vncPort || 6080);
    const out = [];
    const seen = new Map();

    for (const dev of list) {
        const id = String(dev.id);
        if (exclude.has(id)) continue;
        const ov = overrides[id] || {};
        const slug = ov.slug || deviceSlug(dev.hwId || id);
        if (!slug) { console.warn(`⚠️  device ${id}: empty hwId, skipped`); continue; }
        if (seen.has(slug)) throw new Error(`Duplicate slug "${slug}" for devices ${seen.get(slug)} and ${id} — set devices.overrides.<id>.slug`);
        seen.set(slug, id);

        const web = parseUrl(dev.URL);
        const vnc = parseUrl(dev.vncUrl);
        const container = ov.container || dev.container || dev.hwId;
        let webUp = null;
        let vncUp = null;
        // auto: контейнер, если он есть на хосте, иначе адрес из devices.json
        let devMode = ov.mode || mode;
        if (devMode === 'auto') devMode = containerNames?.has(container) ? 'container' : 'url';
        if (devMode === 'container') {
            // NPM в сети контейнеров устройств: имя контейнера + порт внутри него
            const webPort = Number(ov.webPort || web?.port || dev.id);
            if (web) webUp = { host: container, port: webPort };
            if (vnc) vncUp = { host: container, port: Number(ov.vncPort || vncPort) };
        } else if (devMode === 'url') {
            // Как в devices.json (IP docker-хоста:порт) — тот же путь, что у
            // инженеров без NPM, включая пробросы хоста (MWS)
            if (web) webUp = { host: web.hostname, port: Number(web.port || 80) };
            if (vnc) vncUp = { host: vnc.hostname, port: Number(vnc.port || 80) };
        } else {
            throw new Error(`devices.mode must be "container", "url" or "auto", got "${devMode}"`);
        }
        out.push({ id, hwId: dev.hwId, slug, container, mode: devMode, webUp, vncUp });
    }
    return out;
}

// ------------------------------------------------------------ конфиги хостов
const authServer = () =>
    `set $ndsr_auth_url "${authUrl}";\ninclude ${SNIPPETS}/auth_server.conf;\n`;

// kind: 'portal' — порталу передаём, кто вошёл (auth_identity.conf);
//       'device' — устройству нет, и его cookie только на свой адрес
// routed: веб устройства — пока оно подключено к роутеру, upstream берётся
// из $ndsr_dev_route (map в http_top.conf, маршруты пишет бэкенд). В if только
// set, proxy_pass — переменной без URI: так if внутри location безопасен.
const protectedLocation = (loc, upstream, extra = '', kind = 'portal', routed = false) =>
    `location ${loc} {\n` +
    `    include ${SNIPPETS}/auth_location.conf;\n` +
    `    include ${SNIPPETS}/${kind === 'device' ? 'device_location' : 'auth_identity'}.conf;\n` +
    (extra ? extra.split('\n').filter(Boolean).map(l => `    ${l}\n`).join('') : '') +
    `    set $ndsr_up "${upstream}";\n` +
    (routed ? `    if ($ndsr_dev_route) { set $ndsr_up $ndsr_dev_route; }\n` : '') +
    `    proxy_pass $ndsr_up;\n` +
    `}\n`;

function upstreamUrl(u, what) {
    const p = parseUrl(need(u, what));
    if (!p) throw new Error(`Bad URL in ${what}: ${u}`);
    return { url: `${p.protocol}//${p.hostname}:${p.port || (p.protocol === 'https:' ? 443 : 80)}`, host: p.hostname, port: Number(p.port || 80), scheme: p.protocol.replace(':', '') };
}

function desiredHosts(devices) {
    const up = cfg.upstreams || {};
    const fe = upstreamUrl(up.frontend, 'upstreams.frontend');
    const be = upstreamUrl(up.backend, 'upstreams.backend');
    const gu = up.guacamole ? upstreamUrl(up.guacamole, 'upstreams.guacamole') : null;

    const hosts = [];
    hosts.push({
        domain: authHost,
        kind: 'auth',
        forward: { scheme: 'http', host: 'authentik-server', port: 9000 },
        blockExploits: true,
        advanced: `${MARK} auth\n# настоящий IP клиента, не X-Real-IP (см. ndsr/auth_server.conf)\nreal_ip_header proxy_protocol;\n\n# Вход (логин, пароль, код) идёт через API потоков — здесь строгий лимит против перебора\nlocation /api/v3/flows/executor/ {\n    limit_req zone=ndsr_auth burst=40 nodelay;\n    include ${SNIPPETS}/authentik_host.conf;\n}\n# Статика интерфейса Authentik (сотни файлов) — без лимита\nlocation /static/ {\n    include ${SNIPPETS}/authentik_host.conf;\n}\nlocation / {\n    limit_req zone=ndsr_app burst=200 nodelay;\n    include ${SNIPPETS}/authentik_host.conf;\n}\n`,
    });

    let portal = `${MARK} portal\n${authServer()}client_max_body_size 200m;\n\n`;
    portal += protectedLocation('/socket.io/', be.url, 'proxy_buffering off;');
    portal += protectedLocation('/api/', be.url, 'proxy_request_buffering off;\nproxy_buffering off;');
    // REST API тестовых приложений: вход токеном, без Authentik (docs/api/README.md)
    portal += `location /api/v1/ {\n    include ${SNIPPETS}/api_token_location.conf;\n    set $ndsr_up "${be.url}";\n    proxy_pass $ndsr_up;\n}\n`;
    if (gu) portal += protectedLocation('/guacamole/', gu.url, 'proxy_buffering off;');
    portal += protectedLocation('/', fe.url);
    hosts.push({ domain: portalHost, kind: 'portal', forward: fe, blockExploits: true, advanced: portal });

    for (const d of devices) {
        if (d.webUp) {
            hosts.push({
                domain: `${d.slug}.${baseDomain}`,
                kind: `web ${d.id}`,
                forward: { scheme: 'http', ...d.webUp },
                blockExploits: false, // не мешаем тестировать веб роутера
                advanced: `${MARK} web ${d.id} ${d.hwId}\n${authServer()}\n` +
                    protectedLocation('/', `http://${d.webUp.host}:${d.webUp.port}`, '', 'device', true),
            });
        }
        if (d.vncUp) {
            hosts.push({
                domain: `vnc-${d.slug}.${baseDomain}`,
                kind: `vnc ${d.id}`,
                forward: { scheme: 'http', ...d.vncUp },
                blockExploits: false,
                advanced: `${MARK} vnc ${d.id} ${d.hwId}\n${authServer()}\n` +
                    protectedLocation('/', `http://${d.vncUp.host}:${d.vncUp.port}`, '', 'device'),
            });
        }
    }
    return hosts;
}

// ------------------------------------------------------------ API NPM
const npmUrl = (cfg.npmUrl || 'http://127.0.0.1:81').replace(/\/$/, '');
let token = null;

async function api(method, p, body, { form } = {}) {
    const headers = token ? { Authorization: `Bearer ${token}` } : {};
    let payload;
    if (form) payload = form;
    else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
    const res = await fetch(`${npmUrl}/api${p}`, { method, headers, body: payload });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    if (!res.ok) {
        const msg = data?.error?.message || data?.error || text;
        throw new Error(`NPM ${method} ${p} → ${res.status}: ${typeof msg === 'string' ? msg : JSON.stringify(msg)}`);
    }
    return data;
}

async function login() {
    const r = await api('POST', '/tokens', {
        identity: need(process.env.NPM_ADMIN_EMAIL, 'env NPM_ADMIN_EMAIL'),
        secret: need(process.env.NPM_ADMIN_PASSWORD, 'env NPM_ADMIN_PASSWORD'),
    });
    if (!r?.token) throw new Error('NPM login: no token (2FA on the admin account is not supported by this script)');
    token = r.token;
}

// ------------------------------------------------------------ сертификат
async function ensureCertificate() {
    const c = cfg.certificate || {};
    const domains = [baseDomain, `*.${baseDomain}`];
    if (portalHost !== baseDomain && !portalHost.endsWith(`.${baseDomain}`)) domains.push(portalHost);
    const certs = await api('GET', '/nginx/certificates');

    if (c.type === 'id') return Number(need(c.id, 'certificate.id'));

    if (c.type === 'custom') {
        const name = c.name || `ndsr-${baseDomain}`;
        let cert = certs.find(x => x.provider === 'other' && x.nice_name === name);
        const certFile = rel(need(c.certFile, 'certificate.certFile'));
        const keyFile = rel(need(c.keyFile, 'certificate.keyFile'));
        if (cert && !flag('--upload-cert')) return cert.id;
        if (dryRun) { console.log(`[dry-run] ${cert ? 're-upload' : 'create'} custom certificate "${name}"`); return cert?.id || 0; }
        if (!cert) cert = await api('POST', '/nginx/certificates', { provider: 'other', nice_name: name, domain_names: [] });
        const form = new FormData();
        form.append('certificate', new Blob([fs.readFileSync(certFile)]), 'cert.pem');
        form.append('certificate_key', new Blob([fs.readFileSync(keyFile)]), 'key.pem');
        if (c.chainFile) form.append('intermediate_certificate', new Blob([fs.readFileSync(rel(c.chainFile))]), 'chain.pem');
        await api('POST', `/nginx/certificates/${cert.id}/upload`, undefined, { form });
        console.log(`🔐 custom certificate "${name}" uploaded (id ${cert.id})`);
        return cert.id;
    }

    if (c.type === 'letsencrypt-dns') {
        const same = (a, b) => a.length === b.length && a.every(x => b.includes(x));
        const existing = certs.find(x => x.provider === 'letsencrypt' && same(x.domain_names || [], domains));
        if (existing) return existing.id;
        const provider = c.dnsProvider || 'beget';
        // Значение уходит строкой в ini-файл certbot: перевод строки дописал бы
        // туда лишний ключ, поэтому одна строка без управляющих символов.
        // Certbot читает файл через configobj: без кавычек «#» начинает комментарий
        // (пароль обрезается → 401 у DNS-провайдера), «,» превращает значение в список.
        // Поэтому значение всегда в кавычках; экранирования в configobj нет —
        // берём вид кавычек, которого нет в самом значении.
        const cred = (name) => {
            const v = need(process.env[name], `env ${name}`);
            if (/[\x00-\x1f\x7f]/.test(v)) throw new Error(`env ${name}: control characters are not allowed`);
            for (const q of ['"', "'", '"""', "'''"]) {
                if (!v.includes(q[0]) || (q.length === 3 && !v.includes(q) && !v.endsWith(q[0]))) return q + v + q;
            }
            throw new Error(`env ${name}: value contains both """ and ''' — configobj cannot quote it`);
        };
        let credentials;
        if (provider === 'beget') {
            credentials = `beget_plugin_username = ${cred('BEGET_API_LOGIN')}\n` +
                `beget_plugin_password = ${cred('BEGET_API_PASSWORD')}`;
        } else if (provider === 'selectelv2') {
            // Selectel DNS-хостинг v2 (NS a–d.ns.selectel.ru), сервисный пользователь
            credentials = `dns_selectel_api_v2_account_id = ${cred('SELECTEL_ACCOUNT_ID')}\n` +
                `dns_selectel_api_v2_project_name = ${cred('SELECTEL_PROJECT_NAME')}\n` +
                `dns_selectel_api_v2_username = ${cred('SELECTEL_USERNAME')}\n` +
                `dns_selectel_api_v2_password = ${cred('SELECTEL_PASSWORD')}`;
        } else {
            credentials = need(process.env.NPM_DNS_CREDENTIALS, 'env NPM_DNS_CREDENTIALS');
        }
        if (dryRun) { console.log(`[dry-run] request Let's Encrypt (DNS ${provider}) for ${domains.join(', ')}`); return 0; }
        console.log(`🔐 requesting Let's Encrypt certificate via DNS (${provider}) for ${domains.join(', ')} — up to a few minutes…`);
        const cert = await api('POST', '/nginx/certificates', {
            provider: 'letsencrypt',
            domain_names: domains,
            meta: {
                dns_challenge: true,
                dns_provider: provider,
                dns_provider_credentials: credentials,
                propagation_seconds: Number(c.propagationSeconds ?? 120),
                key_type: c.keyType || 'ecdsa',
            },
        });
        console.log(`🔐 certificate issued (id ${cert.id})`);
        return cert.id;
    }
    throw new Error('certificate.type must be "letsencrypt-dns", "custom" or "id"');
}

// ------------------------------------------------------------ проверки
function dockerContainerNames() {
    try {
        return new Set(execFileSync('docker', ['ps', '-a', '--format', '{{.Names}}'], { encoding: 'utf8' }).split('\n').filter(Boolean));
    } catch {
        return null;
    }
}

function checkContainers(devices, names) {
    if (!names) {
        if (devices.some(d => d.mode === 'container')) console.warn('⚠️  docker not available — container names not checked');
        return;
    }
    for (const d of devices) {
        if (d.mode === 'container' && (d.webUp || d.vncUp) && !names.has(d.container)) {
            console.warn(`⚠️  device ${d.id} (${d.hwId}): container "${d.container}" not found — set "container" in devices.json or devices.overrides.${d.id}.container`);
        }
    }
}

// ------------------------------------------------------------ main
async function main() {
    const names = dockerContainerNames();
    if ((cfg.devices?.mode || 'container') === 'auto' && !names) throw new Error('devices.mode=auto needs docker on this host');
    const devices = loadDevices(names);
    checkContainers(devices, names);
    for (const d of devices) {
        if (d.webUp) console.log(`   ${d.slug.padEnd(16)} ${d.mode.padEnd(9)} web → ${d.webUp.host}:${d.webUp.port}${d.vncUp ? `, vnc → ${d.vncUp.host}:${d.vncUp.port}` : ''}`);
    }
    const want = desiredHosts(devices);
    await login();
    const certId = await ensureCertificate();
    const existing = await api('GET', '/nginx/proxy-hosts');

    const byDomain = new Map();
    for (const h of existing) for (const dn of h.domain_names || []) byDomain.set(dn.toLowerCase(), h);

    let created = 0, updated = 0, removed = 0, same = 0;
    const keep = new Set();
    for (const w of want) {
        const body = {
            domain_names: [w.domain],
            forward_scheme: w.forward.scheme || 'http',
            forward_host: w.forward.host,
            forward_port: w.forward.port,
            certificate_id: certId,
            ssl_forced: true,
            http2_support: true,
            hsts_enabled: cfg.hsts !== false,
            hsts_subdomains: cfg.hsts !== false,
            block_exploits: w.blockExploits,
            caching_enabled: false,
            allow_websocket_upgrade: true,
            access_list_id: 0,
            advanced_config: w.advanced,
            locations: [],
        };
        const cur = byDomain.get(w.domain);
        if (cur) {
            keep.add(cur.id);
            if (!String(cur.advanced_config || '').startsWith(MARK)) {
                console.warn(`⚠️  ${w.domain}: host exists but is not managed by npm-sync (no "${MARK}") — left as is`);
                continue;
            }
            const changed = ['forward_scheme', 'forward_host', 'forward_port', 'certificate_id', 'ssl_forced', 'http2_support',
                'hsts_enabled', 'hsts_subdomains', 'block_exploits', 'advanced_config']
                .some(k => String(cur[k]) !== String(body[k])) || !cur.enabled;
            if (!changed) { same++; continue; }
            console.log(`✏️  update ${w.domain} (${w.kind})`);
            if (!dryRun) {
                await api('PUT', `/nginx/proxy-hosts/${cur.id}`, body);
                if (!cur.enabled) await api('POST', `/nginx/proxy-hosts/${cur.id}/enable`);
            }
            updated++;
        } else {
            console.log(`➕ create ${w.domain} (${w.kind})`);
            if (!dryRun) {
                const r = await api('POST', '/nginx/proxy-hosts', body);
                keep.add(r.id);
            }
            created++;
        }
    }
    for (const h of existing) {
        if (keep.has(h.id) || !String(h.advanced_config || '').startsWith(MARK)) continue;
        console.log(`🗑️  delete ${h.domain_names.join(', ')} (no longer in devices.json)`);
        if (!dryRun) await api('DELETE', `/nginx/proxy-hosts/${h.id}`);
        removed++;
    }

    // NPM пишет конфиг, проверяет nginx -t и помечает ошибочный хост offline
    if (!dryRun) {
        const after = await api('GET', '/nginx/proxy-hosts');
        const broken = after.filter(h => String(h.advanced_config || '').startsWith(MARK) && h.meta?.nginx_online === false);
        for (const h of broken) console.error(`❌ ${h.domain_names.join(', ')}: ${h.meta?.nginx_err || 'nginx error'}`);
        if (broken.length) process.exitCode = 1;
    }
    console.log(`${dryRun ? '[dry-run] ' : ''}done: ${created} created, ${updated} updated, ${removed} removed, ${same} unchanged`);
}

main().catch((err) => {
    console.error(`❌ ${err.message}`);
    process.exit(1);
});
