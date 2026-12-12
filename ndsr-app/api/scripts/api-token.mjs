#!/usr/bin/env node
// Токены REST API (/api/v1, docs/api/README.md).
//
//   node scripts/api-token.mjs create <имя> [--devices 2312,2710]   — новый токен (печатается один раз)
//   node scripts/api-token.mjs list                                 — список (без токенов)
//   node scripts/api-token.mjs disable|enable <имя>                 — отключить / включить
//   node scripts/api-token.mjs delete <имя>                         — удалить
//
// Файл — API_TOKENS_PATH (как у бэкенда; на 196 запускать в контейнере:
// docker exec -it ndsr-app-back node scripts/api-token.mjs …). Бэкенд
// подхватывает изменения сам, без перезапуска.
//
// Имя: строчные латинские буквы, цифры, . _ - (до 48), например
// autotest-mws. Пользователь в портале — api:<имя> (брони, журнал).
import '../loadEnv.js';
import { readTokens, writeTokens, generateToken, hashToken, TOKEN_NAME, TOKENS_PATH } from '../src/api/v1/tokens.js';

const [cmd, name, ...rest] = process.argv.slice(2);
const die = (msg) => { console.error(msg); process.exit(1); };

function opt(flag) {
  const i = rest.indexOf(flag);
  return i >= 0 ? rest[i + 1] : undefined;
}

const tokens = [...readTokens()];
const find = (n) => tokens.find(t => t.name === n);

switch (cmd) {
  case 'create': {
    if (!name || !TOKEN_NAME.test(name)) die('Имя: строчные латинские буквы, цифры, . _ - (до 48 символов)');
    if (find(name)) die(`Токен «${name}» уже есть (удалите его или выберите другое имя)`);
    const devicesArg = opt('--devices');
    const devices = devicesArg ? devicesArg.split(',').map(s => s.trim()).filter(Boolean) : null;
    const token = generateToken();
    tokens.push({ name, hash: hashToken(token), createdAt: new Date().toISOString(), devices, disabled: false });
    writeTokens(tokens);
    console.log(`Токен «${name}» создан (${TOKENS_PATH}), пользователь api:${name}` +
      (devices ? `, устройства: ${devices.join(', ')}` : ', все устройства'));
    console.log('Сохраните его сейчас — повторно показать нельзя:\n');
    console.log(token);
    break;
  }
  case 'list':
    if (!tokens.length) console.log(`Токенов нет (${TOKENS_PATH})`);
    for (const t of tokens) {
      console.log(`${t.disabled ? '✗' : '✓'} ${t.name}  создан ${t.createdAt || '?'}  устройства: ${t.devices ? t.devices.join(',') : 'все'}`);
    }
    break;
  case 'disable':
  case 'enable': {
    const t = find(name) || die(`Токена «${name}» нет`);
    t.disabled = cmd === 'disable';
    writeTokens(tokens);
    console.log(`Токен «${name}» ${t.disabled ? 'отключён' : 'включён'}`);
    break;
  }
  case 'delete': {
    if (!find(name)) die(`Токена «${name}» нет`);
    writeTokens(tokens.filter(t => t.name !== name));
    console.log(`Токен «${name}» удалён`);
    break;
  }
  default:
    die('Использование: api-token.mjs create <имя> [--devices id,id] | list | disable <имя> | enable <имя> | delete <имя>');
}
