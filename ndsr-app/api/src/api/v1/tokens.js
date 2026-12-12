// api/v1/tokens.js — токены внешнего API (docs/api/README.md).
//
// Файл API_TOKENS_PATH (по умолчанию ./api_tokens.json, на 196 —
// /app/state/api_tokens.json):
//   { "tokens": [ { "name": "autotest", "hash": "<sha256 токена, hex>",
//                   "createdAt": "…", "devices": ["2312", "2710"] | null,
//                   "disabled": false } ] }
// Сам токен (ndsr_…) нигде не хранится — только sha256: показывается один
// раз при создании (scripts/api-token.mjs). Файл перечитывается при
// изменении (mtime) — создание и отзыв работают без перезапуска бэкенда.
//
// Пользователь токена — `api:<name>`: под этим именем API берёт брони, и
// под ним же их видят в портале (столбец Booked by).
import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import { readFileSync, writeFileSync, statSync, renameSync } from 'fs';

export const TOKENS_PATH = process.env.API_TOKENS_PATH || './api_tokens.json';
export const TOKEN_PREFIX = 'ndsr_';
// Имя токена — часть userId (`api:<name>`) и ключ брони
export const TOKEN_NAME = /^[a-z0-9][a-z0-9._-]{0,47}$/;

export const hashToken = (token) => createHash('sha256').update(String(token), 'utf8').digest('hex');
export const generateToken = () => TOKEN_PREFIX + randomBytes(32).toString('base64url');

let cache = { mtimeMs: -1, tokens: [] };

export function readTokens() {
  let st;
  try {
    st = statSync(TOKENS_PATH);
  } catch {
    cache = { mtimeMs: -1, tokens: [] };
    return cache.tokens;
  }
  if (st.mtimeMs === cache.mtimeMs) return cache.tokens;
  try {
    const raw = JSON.parse(readFileSync(TOKENS_PATH, 'utf8'));
    const tokens = Array.isArray(raw?.tokens) ? raw.tokens.filter(t =>
      t && TOKEN_NAME.test(String(t.name)) && /^[0-9a-f]{64}$/.test(String(t.hash))) : [];
    cache = { mtimeMs: st.mtimeMs, tokens };
    console.log(`🔑 API tokens loaded: ${tokens.filter(t => !t.disabled).length} active (${TOKENS_PATH})`);
  } catch (err) {
    // Битый файл — ни один токен не действует (а не «все»)
    console.error(`❌ API tokens: cannot read ${TOKENS_PATH}: ${err.message}`);
    cache = { mtimeMs: st.mtimeMs, tokens: [] };
  }
  return cache.tokens;
}

// Запись атомарно (tmp + rename) — бэкенд может читать файл в этот момент
export function writeTokens(tokens) {
  const tmp = `${TOKENS_PATH}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify({ tokens }, null, 2) + '\n', { mode: 0o600 });
  renameSync(tmp, TOKENS_PATH);
}

// Authorization: Bearer ndsr_… → { name, userId, devices } или null
export function verifyBearer(header) {
  const m = /^Bearer\s+(\S+)$/i.exec(String(header || '').trim());
  if (!m || !m[1].startsWith(TOKEN_PREFIX) || m[1].length > 200) return null;
  const hash = Buffer.from(hashToken(m[1]), 'hex');
  for (const t of readTokens()) {
    if (t.disabled) continue;
    const known = Buffer.from(t.hash, 'hex');
    if (known.length === hash.length && timingSafeEqual(known, hash)) {
      return {
        name: t.name,
        userId: `api:${t.name}`,
        devices: Array.isArray(t.devices) ? t.devices.map(String) : null
      };
    }
  }
  return null;
}
