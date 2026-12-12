// api/v1/router.js — REST API для внешних тестовых приложений (/api/v1).
// Описание, примеры и перенос на другие стенды — docs/api/README.md.
//
// Вход — только токен (Authorization: Bearer ndsr_…, api/v1/tokens.js),
// без Authentik и без IP-пользователей: в NPM путь /api/v1/ идёт мимо
// forward auth (ndsr-deploy/edge, npm-sync.mjs). Пользователь — `api:<имя
// токена>`, права те же, что у человека в портале: операции — только над
// устройствами в своей брони (бронь API берёт само, POST …/booking).
//
// Операции — те же функции, что у портала (services/modeOps.js,
// services/bookingOps.js); их прогресс видят и окна портала.
import express from 'express';
import { devices, getDeviceById, getParamRouter } from '../../devices.js';
import { connectsBySwitchOnly, isApSwitchOn, isRelay, isRival } from '../../utils/deviceFlags.js';
import { currentModes } from '../../state/modes.js';
import { deviceBookings } from '../../state/bookings.js';
import { deviceStatusCache } from '../../state/statusCache.js';
import { getIO } from '../../state/io.js';
import { getSwitchPosition } from '../../services/switchPosition.js';
import { buildBookingPayload } from '../../services/bookingService.js';
import { changeMode, mwsConnection, detectMode, OpRefused } from '../../services/modeOps.js';
import { inspectLink, confirmLink, linkedRouterId } from '../../services/linkVerify.js';
import { bookDevice, extendBooking, releaseBooking, BookingError } from '../../services/bookingOps.js';
import { verifyBearer } from './tokens.js';
import {
  createJob, getJob, listJobs, markRunning, succeed, fail, discard, waitFor, tapIo, publicJob, JobConflict
} from './jobs.js';

const MAX_WAIT_SEC = 600;

class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const io = () => {
  const s = getIO();
  if (!s) throw new ApiError(503, 'not_ready', 'Backend is starting, try again');
  return s;
};

const iso = (ms) => (ms ? new Date(ms).toISOString() : null);

// ------------------------------------------------------------ устройства
function deviceView(d, who) {
  const id = String(d.id);
  const cm = currentModes.get(id) || null;
  const b = deviceBookings.get(id);
  const status = deviceStatusCache.get(id) ?? deviceStatusCache.get(d.id);
  return {
    id,
    hwId: d.hwId,
    name: d.shortName || null,
    type: d.type || null,
    // как подключается к роутеру: 'switch' — коммутатором без смены режима
    // (AP с аппаратным переключателем, relay), 'mode' — сменой режима
    connectMethod: connectsBySwitchOnly(d) ? 'switch' : 'mode',
    hardwareSwitch: isApSwitchOn(d),
    relay: isRelay(d),
    rival: isRival(d),
    mode: cm?.mode || null,
    routerId: cm?.mode === 'extender_connect' ? (cm.routerId ? String(cm.routerId) : null) : null,
    modeUpdatedAt: iso(cm?.timestamp),
    switchPosition: getSwitchPosition(id),   // 'router' (A) | 'extender' (B) | null
    httpStatus: typeof status === 'number' ? status : null,
    booking: b ? { bookedBy: b.bookedBy, mine: b.bookedBy === who.userId, expiresAt: iso(b.expiresAt * 1000) } : null,
  };
}

// Бронь для ответа: даты — ISO, как в deviceView; пароль брони виден всем
// пользователям портала (PROJECT.md 8.3) — отдаём и API
function bookingView(id, who) {
  const b = buildBookingPayload(String(id));
  if (!b.isBooked) return null;
  return {
    bookedBy: b.bookedBy,
    mine: b.bookedBy === who.userId,
    expiresAt: iso(b.expiresAt * 1000),
    remainingSec: b.remainingTime,
    accessPassword: b.accessPassword,
    passwordInvalidated: b.passwordInvalidated,
  };
}

// Устройство из пути + проверка, что токену оно разрешено
function deviceParam(req, paramValue = req.params.id) {
  const d = getDeviceById(paramValue);
  if (!d) throw new ApiError(404, 'not_found', `Device ${paramValue} not found`);
  allowDevice(req.who, d.id);
  return d;
}

function allowDevice(who, id) {
  if (who.devices && !who.devices.includes(String(id))) {
    throw new ApiError(403, 'device_not_allowed', `Token "${who.name}" has no access to device ${id}`);
  }
}

const strOrNull = (v, name) => {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || v.length > 200) throw new ApiError(400, 'bad_request', `${name} must be a string`);
  return v;
};

// ------------------------------------------------------------ задачи
// Запускает операцию задачей. Ответ — когда операция либо началась
// (onStarted → 202 + задача), либо отказала до старта (4xx, задачи нет).
function startJob(res, who, { type, deviceIds, request }, run) {
  const job = createJob({ type, deviceIds, owner: who.userId, request });
  const tio = tapIo(io(), job);
  return new Promise((resolve) => {
    let answered = false;
    const answer = (fn) => { if (!answered) { answered = true; fn(); } resolve(); };
    const started = () => {
      markRunning(job);
      answer(() => res.status(202).location(`/api/v1/jobs/${job.id}`).json({ job: publicJob(job, { events: false }) }));
    };

    run(tio, started, job).then((out) => {
      if (out.ok) succeed(job, out.result);
      else fail(job, out.code || 'operation_failed', out.error, out.result || null);
      // Операция кончилась, не вызвав onStarted (так не бывает, но на всякий случай)
      answer(() => res.status(202).json({ job: publicJob(job, { events: false }) }));
    }).catch((err) => {
      if (!job.startedAt) {
        discard(job);
        answer(() => sendError(res, err));
        return;
      }
      console.error(`❌ API job ${job.id} (${type} ${job.deviceId}):`, err);
      fail(job, err.code || 'operation_failed', err.message);
      answer(() => {});
    });
  });
}

// Подключение/отключение: выполнить операцию и проверить на коммутаторе,
// роутере и самом устройстве, что вышло (services/linkVerify.js). succeeded —
// только подтверждённый результат; при failed result тоже есть: в нём
// фактическое состояние после операции.
async function runLink(job, who, { target, device, routerId, method, password, routerPassword }, op) {
  let opError = null;
  try {
    opError = await op();
  } catch (err) {
    if (!job.startedAt) throw err;            // отказ до изменений → 4xx
    console.error(`❌ API job ${job.id} (${job.type} ${job.deviceId}):`, err);
    opError = err.message;
  }

  job.step = 'verifying';
  const id = String(device.id);
  const opts = { routerId, userId: who.userId, password, routerPassword };
  let link, problem;
  try {
    // Операция сама сказала «не вышло» — ждать нечего, одна проверка
    ({ link, problem } = await confirmLink(target, id, opts, opError ? { timeoutMs: 0 } : {}));
  } catch (err) {
    link = { state: 'unknown', routerId: null, online: null, mode: null, checks: [], checkedAt: new Date().toISOString() };
    problem = { code: 'unconfirmed', message: `Could not confirm the result: ${err.message}` };
  }

  // Портал уже записал «отключено», а порт всё ещё в сети роутера —
  // возвращаем запись, иначе и портал, и повторный disconnect считали бы
  // устройство свободным
  if (target === 'disconnected' && link.checks.some(x => x.check === 'port' && x.value === 'connected')) {
    const cur = currentModes.get(id);
    if (cur?.mode !== 'extender_connect') {
      currentModes.set(id, { mode: 'extender_connect', routerId, timestamp: Date.now() });
      io().emit('device:modeUpdated', { deviceId: id, mode: 'extender_connect', routerId, timestamp: Date.now(), source: 'api_verify' });
    }
  }

  const result = { confirmed: !problem, method, ...link };
  if (opError) {
    const now = problem ? problem.message : `Nevertheless the device is now ${link.state}`;
    return { ok: false, code: problem?.code || 'operation_failed', error: `${opError}. ${now}`, result };
  }
  return problem ? { ok: false, code: problem.code, error: problem.message, result } : { ok: true, result };
}

// ------------------------------------------------------------ ошибки
function sendError(res, err) {
  if (err instanceof ApiError || err instanceof OpRefused || err instanceof BookingError || err instanceof JobConflict) {
    const body = { error: { code: err.code, message: err.message } };
    if (err.jobId) body.error.jobId = err.jobId;
    return res.status(err.status || 409).json(body);
  }
  console.error('❌ API v1 error:', err);
  return res.status(500).json({ error: { code: 'internal', message: err.message || 'Internal error' } });
}

// ------------------------------------------------------------ маршруты
async function disconnectJob(res, who, d, routerId, password) {
  const id = String(d.id);
  const method = connectsBySwitchOnly(d) ? 'switch' : 'mode';
  await startJob(res, who, { type: 'disconnect', deviceIds: [id, routerId], request: { routerId, method } },
    (tio, started, job) => runLink(job, who, { target: 'disconnected', device: d, routerId, method, password }, async () => {
      if (method === 'switch') {
        const out = await mwsConnection(tio, who, { deviceId: id, routerId, action: 'disconnect' }, { onStarted: started });
        return out.ok ? null : out.error;
      }
      const out = await changeMode(tio, who, { deviceId: id, mode: 'extender_disconnect', routerId, password }, { onStarted: started });
      return out.success ? null : out.error;
    }));
}

export function createApiV1Router() {
  const r = express.Router();

  r.use(express.json({ limit: '64kb' }));

  // Токен. Ответ без кэша; CORS не нужен (браузерам этот API не предназначен).
  r.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const who = verifyBearer(req.headers.authorization);
    if (!who) {
      res.set('WWW-Authenticate', 'Bearer realm="ndsr"');
      return res.status(401).json({ error: { code: 'unauthorized', message: 'Missing or invalid API token' } });
    }
    req.who = who;
    next();
  });

  r.get('/me', (req, res) => {
    res.json({ name: req.who.name, userId: req.who.userId, devices: req.who.devices });
  });

  r.get('/devices', (req, res) => {
    const list = devices
      .filter(d => !req.who.devices || req.who.devices.includes(String(d.id)))
      .map(d => deviceView(d, req.who));
    res.json({ devices: list });
  });

  r.get('/devices/:id', (req, res) => {
    res.json({ device: deviceView(deviceParam(req), req.who) });
  });

  // Режим: по умолчанию — что знает портал (current_modes); ?refresh=1 —
  // спросить у самого устройства (пароль — из брони/конфига или X-Device-Password)
  r.get('/devices/:id/mode', async (req, res) => {
    const d = deviceParam(req);
    const id = String(d.id);
    if (!['1', 'true'].includes(String(req.query.refresh || ''))) {
      const v = deviceView(d, req.who);
      return res.json({ source: 'portal', mode: v.mode, routerId: v.routerId, switchPosition: v.switchPosition });
    }
    const password = strOrNull(req.get('x-device-password'), 'X-Device-Password');
    const m = await detectMode(io(), req.who, id, { password });
    res.json({ source: 'device', mode: m.mode, routerId: m.routerId ? String(m.routerId) : null,
      hasMwsConnections: m.hasMwsConnections, switchPosition: getSwitchPosition(id) });
  });

  // ---------------- бронь
  r.get('/devices/:id/booking', (req, res) => {
    const d = deviceParam(req);
    res.json({ booking: bookingView(d.id, req.who) });
  });

  // Взять (или перевзять свою) бронь на duration секунд
  r.post('/devices/:id/booking', (req, res) => {
    const d = deviceParam(req);
    const out = bookDevice(io(), req.who.userId, String(d.id), req.body?.duration);
    console.log(`📅 API ${req.who.userId}: booked ${d.id} for ${req.body.duration}s`);
    res.status(201).json({ booking: bookingView(d.id, req.who), powerStatus: out.powerStatus });
  });

  r.post('/devices/:id/booking/extend', (req, res) => {
    const d = deviceParam(req);
    extendBooking(req.who.userId, String(d.id), req.body?.duration);
    res.json({ booking: bookingView(d.id, req.who) });
  });

  r.delete('/devices/:id/booking', async (req, res) => {
    const d = deviceParam(req);
    await releaseBooking(io(), req.who.userId, String(d.id));
    console.log(`📅 API ${req.who.userId}: released ${d.id}`);
    res.status(204).end();
  });

  // ---------------- режим
  // { mode: 'router' | 'extender', password? }. У подключённого экстендера
  // router = отключение от роутера (как в портале). Устройства с аппаратным
  // переключателем и relay режим не меняют — 409.
  r.post('/devices/:id/mode', async (req, res) => {
    const d = deviceParam(req);
    const id = String(d.id);
    const mode = req.body?.mode;
    if (mode !== 'router' && mode !== 'extender') {
      throw new ApiError(400, 'bad_request', 'mode must be "router" or "extender"; to connect to a router use POST /devices/:id/connect');
    }
    const password = strOrNull(req.body?.password, 'password');
    const linked = currentModes.get(id);
    // Подключённое устройство → router: это отключение, с той же проверкой
    if (mode === 'router' && linked?.mode === 'extender_connect' && linked.routerId && !connectsBySwitchOnly(d)) {
      allowDevice(req.who, linked.routerId);
      return disconnectJob(res, req.who, d, String(linked.routerId), password);
    }

    await startJob(res, req.who, { type: 'mode', deviceIds: [id], request: { mode } }, async (tio, started) => {
      const out = await changeMode(tio, req.who, {
        deviceId: id, mode, password, action: mode === 'extender' ? 'wan_off' : null
      }, { onStarted: started });
      return out.success
        ? { ok: true, result: out }
        : { ok: false, error: out.error };
    });
  });

  // ---------------- фактическое состояние подключения (без изменений)
  r.get('/devices/:id/connection', async (req, res) => {
    const d = deviceParam(req);
    const password = strOrNull(req.get('x-device-password'), 'X-Device-Password');
    const routerPassword = strOrNull(req.get('x-router-password'), 'X-Router-Password');
    const link = await inspectLink(String(d.id), { userId: req.who.userId, password, routerPassword });
    res.json({ connection: link });
  });

  // ---------------- подключение к роутеру
  // { routerId, routerPassword?, password?, extenderPasswordMode?: 'router'|'custom',
  //   extenderPassword? }. Путь выбирается по устройству:
  //   connectMethod 'switch' (AP с переключателем, relay) — MWS Connect коммутатором;
  //   'mode' — смена режима extender_connect (уже в extender — без смены
  //   режима и ребута, только захват контроллером).
  r.post('/devices/:id/connect', async (req, res) => {
    const d = deviceParam(req);
    const id = String(d.id);
    const routerIdRaw = req.body?.routerId;
    if (routerIdRaw === undefined || routerIdRaw === null || routerIdRaw === '') {
      throw new ApiError(400, 'bad_request', 'routerId is required');
    }
    const router = getParamRouter(routerIdRaw);
    if (!router) throw new ApiError(404, 'router_not_found', `Router ${routerIdRaw} not found`);
    const routerId = String(router.id);
    allowDevice(req.who, routerId);
    if (routerId === id) throw new ApiError(400, 'bad_request', 'A device cannot be connected to itself');

    const cur = currentModes.get(id);
    if (cur?.mode === 'extender_connect' && cur.routerId) {
      const same = String(cur.routerId) === routerId;
      throw new ApiError(409, same ? 'already_connected' : 'connected_to_router',
        same ? `Device ${d.hwId} is already connected to ${router.hwId}`
          : `Device ${d.hwId} is connected to ${getDeviceById(cur.routerId)?.hwId || cur.routerId} — disconnect it first`);
    }

    const routerPassword = strOrNull(req.body?.routerPassword, 'routerPassword');
    const password = strOrNull(req.body?.password, 'password');
    const extenderPasswordMode = req.body?.extenderPasswordMode === 'custom' ? 'custom' : 'router';
    const extenderPassword = strOrNull(req.body?.extenderPassword, 'extenderPassword');
    const method = connectsBySwitchOnly(d) ? 'switch' : 'mode';

    await startJob(res, req.who, { type: 'connect', deviceIds: [id, routerId], request: { routerId, method } },
      (tio, started, job) => runLink(job, req.who, { target: 'connected', device: d, routerId, method, password, routerPassword }, async () => {
        if (method === 'switch') {
          const out = await mwsConnection(tio, req.who, { deviceId: id, routerId, action: 'connect', routerPassword }, { onStarted: started });
          return out.ok ? null : out.error;
        }
        const out = await changeMode(tio, req.who, {
          deviceId: id, mode: 'extender_connect', routerId, password, routerPassword,
          action: 'wan_off', extenderPasswordMode, extenderPassword
        }, { onStarted: started });
        return out.success ? null : out.error;
      }));
  });

  // ---------------- отключение от роутера
  // { password? }. 'switch' — порт свича назад + ребут; 'mode' — отключение
  // и режим router (как Disconnect в портале).
  r.post('/devices/:id/disconnect', async (req, res) => {
    const d = deviceParam(req);
    const id = String(d.id);
    // Роутер: что помнит портал; routerId в теле — чтобы дочистить связку,
    // которую портал уже не помнит (прошлое отключение не подтвердилось)
    const known = linkedRouterId(id);
    const router = getParamRouter(known || req.body?.routerId || '');
    if (!router) {
      throw new ApiError(409, 'not_connected', `Device ${d.hwId} is not connected to a router`);
    }
    const routerId = String(router.id);
    allowDevice(req.who, routerId);
    const password = strOrNull(req.body?.password, 'password');
    await disconnectJob(res, req.who, d, routerId, password);
  });

  // ---------------- задачи
  r.get('/jobs', (req, res) => {
    res.json({ jobs: listJobs(req.who.userId).map(j => publicJob(j, { events: false })) });
  });

  // ?wait=<сек> (до 600) — ответить, когда задача закончится или выйдет время
  r.get('/jobs/:jobId', async (req, res) => {
    const job = getJob(req.params.jobId);
    if (!job || job.owner !== req.who.userId) throw new ApiError(404, 'not_found', 'Job not found');
    const wait = Math.min(MAX_WAIT_SEC, Math.max(0, Number(req.query.wait) || 0));
    if (wait > 0) {
      // Клиент ушёл, не дождавшись, — отвечать некому
      let gone = false;
      res.on('close', () => { if (!res.writableEnded) gone = true; });
      await waitFor(job, wait * 1000);
      if (gone) return;
    }
    res.json({ job: publicJob(job) });
  });

  r.use((req, res) => res.status(404).json({ error: { code: 'not_found', message: `No route ${req.method} ${req.path}` } }));

  // Express 5 передаёт сюда и ошибки async-обработчиков
  // eslint-disable-next-line no-unused-vars
  r.use((err, req, res, next) => {
    if (err?.type === 'entity.parse.failed') {
      return res.status(400).json({ error: { code: 'bad_request', message: 'Invalid JSON body' } });
    }
    sendError(res, err);
  });

  return r;
}
