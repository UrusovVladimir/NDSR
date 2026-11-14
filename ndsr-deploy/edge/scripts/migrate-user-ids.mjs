#!/usr/bin/env node
// migrate-user-ids.mjs — перевод состояния портала с IP на логины Authentik
// при переключении бэкенда AUTH_MODE=ip → proxy (docs/auth/deploy-196.md, шаг 5).
//
// В режиме ip пользователь — это IP браузера, в режиме proxy — логин Authentik.
// Брони, VM, связки LAN→WAN и файлы, записанные на IP, после переключения
// стали бы «чужими». Скрипт заменяет IP на логин по таблице соответствия.
//
// Порядок:
//   1. node migrate-user-ids.mjs --state-dir ~/ndsr-state --template > ip-map.json
//      заготовка: все IP из users.json и из файлов состояния, значение — "?Имя"
//   2. в ip-map.json вписать логины: "10.150.17.2": "d.smirnov".
//      Значения, начинающиеся с "?", и пустые — пропускаются (запись остаётся на IP)
//   3. бэкенд ОСТАНОВЛЕН (иначе он перезапишет файлы своим состоянием из памяти)
//   4. node migrate-user-ids.mjs --state-dir ~/ndsr-state --map ip-map.json            — план
//      node migrate-user-ids.mjs --state-dir ~/ndsr-state --map ip-map.json --apply    — применить
//      Перед записью каждый файл копируется в <файл>.bak-ip-<время>.
//
// Что меняется:
//   bookings.json        bookedBy
//   vm_attachments.json  attachedBy (+ rdpFrom = прежний IP: по нему открыт RDP)
//   lan_wan_links.json   owner
//   uploads_meta.json    uploadedBy
// Чат хранится в памяти бэкенда — после перезапуска он и так пуст.
// Повторный запуск безопасен: уже переведённые записи не совпадут ни с одним IP.

import { readFileSync, writeFileSync, existsSync, copyFileSync } from 'fs';
import path from 'path';

const FILES = [
    { name: 'bookings.json', field: 'bookedBy' },
    { name: 'vm_attachments.json', field: 'attachedBy', keepIpAs: 'rdpFrom' },
    { name: 'lan_wan_links.json', field: 'owner' },
    { name: 'uploads_meta.json', field: 'uploadedBy' },
];
const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
// Логин Authentik попадает в логи и JSON; ограничиваемся безопасным набором
const LOGIN = /^[A-Za-z0-9._@+-]{1,150}$/;

function parseArgs(argv) {
    const a = { apply: false, template: false };
    for (let i = 0; i < argv.length; i++) {
        const k = argv[i];
        if (k === '--apply') a.apply = true;
        else if (k === '--template') a.template = true;
        else if (k === '--state-dir') a.stateDir = argv[++i];
        else if (k === '--map') a.map = argv[++i];
        else if (k === '--users') a.users = argv[++i];
        else if (k === '-h' || k === '--help') a.help = true;
        else throw new Error(`unknown argument: ${k}`);
    }
    return a;
}

const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));

function main() {
    const args = parseArgs(process.argv.slice(2));
    if (args.help || !args.stateDir || (!args.template && !args.map)) {
        console.error('usage: migrate-user-ids.mjs --state-dir DIR (--template | --map ip-map.json [--apply]) [--users users.json]');
        process.exit(args.help ? 0 : 2);
    }
    const dir = args.stateDir;
    const usersPath = args.users || path.join(dir, 'users.json');
    const users = existsSync(usersPath) ? readJson(usersPath) : [];
    const nameByIp = new Map(users.map(u => [String(u.ip).trim(), u.name]));

    const files = FILES
        .map(f => ({ ...f, path: path.join(dir, f.name) }))
        .filter(f => existsSync(f.path))
        .map(f => ({ ...f, data: readJson(f.path) }));

    if (args.template) {
        const ips = new Set(nameByIp.keys());
        for (const f of files) {
            for (const rec of Object.values(f.data)) {
                if (IPV4.test(String(rec?.[f.field]))) ips.add(rec[f.field]);
            }
        }
        const sorted = [...ips].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
        const tpl = Object.fromEntries(sorted.map(ip => [ip, `?${nameByIp.get(ip) || ''}`]));
        process.stdout.write(JSON.stringify(tpl, null, 2) + '\n');
        return;
    }

    const rawMap = readJson(args.map);
    const map = new Map();
    for (const [ip, login] of Object.entries(rawMap)) {
        if (!login || String(login).startsWith('?')) continue;
        if (!IPV4.test(ip)) throw new Error(`map: "${ip}" is not an IPv4 address`);
        if (!LOGIN.test(login)) throw new Error(`map: login "${login}" for ${ip} has unexpected characters`);
        map.set(ip, login);
    }
    console.log(`Map: ${map.size} IP → login (${Object.keys(rawMap).length - map.size} not filled, skipped)`);

    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    let total = 0;
    const unmapped = new Set();
    for (const f of files) {
        let changed = 0;
        for (const [key, rec] of Object.entries(f.data)) {
            const ip = rec?.[f.field];
            if (!IPV4.test(String(ip))) continue;
            const login = map.get(ip);
            if (!login) { unmapped.add(`${ip} (${f.name} ${key})`); continue; }
            console.log(`  ${f.name.padEnd(20)} ${String(key).padEnd(24)} ${f.field}: ${ip} → ${login}`);
            rec[f.field] = login;
            if (f.keepIpAs && !rec[f.keepIpAs]) rec[f.keepIpAs] = ip;
            changed++;
        }
        if (changed && args.apply) {
            const bak = `${f.path}.bak-ip-${stamp}`;
            copyFileSync(f.path, bak);
            writeFileSync(f.path, JSON.stringify(f.data, null, 2));
            console.log(`✅ ${f.name}: ${changed} changed (backup ${path.basename(bak)})`);
        } else {
            console.log(`${changed ? '📝' : '·'} ${f.name}: ${changed} to change`);
        }
        total += changed;
    }
    for (const f of FILES) {
        if (!files.some(x => x.name === f.name)) console.log(`· ${f.name}: not found, skipped`);
    }
    if (unmapped.size) {
        console.warn(`⚠️  No login for ${unmapped.size} record(s) — they stay on IP (only an admin can unbook them):`);
        for (const u of unmapped) console.warn(`   ${u}`);
    }
    console.log(args.apply ? `Done: ${total} record(s) migrated.` : `Dry run: ${total} record(s) would change. Add --apply to write.`);
}

try {
    main();
} catch (e) {
    console.error(`❌ ${e.message}`);
    process.exit(1);
}
