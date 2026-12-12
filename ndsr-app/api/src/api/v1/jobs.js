// api/v1/jobs.js — долгие операции API как задачи (job).
//
// Смена режима и подключение к роутеру идут от десятков секунд до десятков
// минут (ребуты, ожидание MWS). POST отвечает сразу 202 + задача, дальше —
// GET /api/v1/jobs/:id (с ?wait=<сек> — дождаться окончания).
//
// Журнал задачи собирается из тех же событий, что видит портал
// (device:modeChangeProgress, device:mwsOperationProgress, …): операция
// получает обёртку над io (tapIo), которая пишет их в задачу и шлёт дальше.
//
// Задачи живут в памяти: после перезапуска бэкенда их нет (операция,
// прерванная рестартом, и так не завершится). Хранятся JOB_TTL_MS после
// окончания, не больше MAX_JOBS.
//
// Одно устройство — одна задача API за раз (busy): вторая получает 409.
// Подключение занимает и экстендер, и роутер.
import { randomUUID } from 'crypto';

const JOB_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_JOBS = 500;
const MAX_EVENTS = 300;

const jobs = new Map();          // id → job
const busy = new Map();          // deviceId → jobId
const waiters = new Map();       // id → Set<resolve>

// События портала, которые попадают в журнал задачи
const RECORDED = new Set([
  'device:modeChangeProgress',
  'device:mwsOperationProgress',
  'device:modeChangeResult',
  'device:modeUpdated',
  'device:mwsStatusUpdated',
]);

export class JobConflict extends Error {
  constructor(deviceId, jobId) {
    super(`Device ${deviceId} already has an operation in progress (job ${jobId})`);
    this.code = 'device_busy';
    this.status = 409;
    this.jobId = jobId;
  }
}

function prune() {
  const now = Date.now();
  for (const [id, job] of jobs) {
    if (job.finishedAt && now - Date.parse(job.finishedAt) > JOB_TTL_MS) jobs.delete(id);
  }
  // Сверх лимита — самые старые завершённые
  if (jobs.size > MAX_JOBS) {
    for (const [id, job] of jobs) {
      if (jobs.size <= MAX_JOBS) break;
      if (job.finishedAt) jobs.delete(id);
    }
  }
}

// type: 'mode' | 'connect' | 'disconnect'; deviceIds — что занимает задача
// (первый — само устройство); request — параметры без паролей
export function createJob({ type, deviceIds, owner, request }) {
  prune();
  const ids = [...new Set(deviceIds.filter(Boolean).map(String))];
  for (const d of ids) {
    if (busy.has(d)) throw new JobConflict(d, busy.get(d));
  }
  const job = {
    id: randomUUID(),
    type,
    deviceId: ids[0],
    routerId: ids[1] || null,
    owner,
    request,
    state: 'pending',          // pending → running → succeeded | failed
    progress: 0,
    step: null,
    createdAt: new Date().toISOString(),
    startedAt: null,
    finishedAt: null,
    result: null,
    error: null,
    events: [],
    _locks: ids,
  };
  jobs.set(job.id, job);
  for (const d of ids) busy.set(d, job.id);
  return job;
}

export const getJob = (id) => jobs.get(String(id)) || null;
export const listJobs = (owner) => [...jobs.values()].filter(j => j.owner === owner);

export function markRunning(job) {
  if (job.state !== 'pending') return;
  job.state = 'running';
  job.startedAt = new Date().toISOString();
}

function finish(job, patch) {
  if (job.finishedAt) return;
  Object.assign(job, patch, { finishedAt: new Date().toISOString() });
  for (const d of job._locks) if (busy.get(d) === job.id) busy.delete(d);
  for (const resolve of waiters.get(job.id) || []) resolve();
  waiters.delete(job.id);
}

export const succeed = (job, result) => finish(job, { state: 'succeeded', progress: 100, result });
export const fail = (job, code, message, result = null) =>
  finish(job, { state: 'failed', error: { code, message }, result });

// Отказ до старта: задачи как бы не было — снимаем блокировки и удаляем
export function discard(job) {
  for (const d of job._locks) if (busy.get(d) === job.id) busy.delete(d);
  jobs.delete(job.id);
}

// Дождаться окончания задачи, но не дольше timeoutMs
export function waitFor(job, timeoutMs) {
  if (job.finishedAt || timeoutMs <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    let set = waiters.get(job.id);
    if (!set) waiters.set(job.id, (set = new Set()));
    const done = () => { clearTimeout(timer); set.delete(done); resolve(); };
    const timer = setTimeout(done, timeoutMs);
    set.add(done);
  });
}

// io для операции: всё уходит в портал как обычно, события этой задачи
// (по deviceId) ещё и пишутся в журнал
export function tapIo(io, job) {
  const emit = (event, payload, ...rest) => {
    try {
      if (RECORDED.has(event) && payload && String(payload.deviceId) === job.deviceId) {
        const e = { at: new Date().toISOString(), event };
        for (const k of ['progress', 'step', 'error', 'mode', 'routerId', 'status', 'success', 'message', 'warning']) {
          if (payload[k] !== undefined && payload[k] !== null) e[k] = payload[k];
        }
        job.events.push(e);
        if (job.events.length > MAX_EVENTS) job.events.splice(0, job.events.length - MAX_EVENTS);
        if (typeof payload.progress === 'number' && payload.progress > 0) {
          job.progress = payload.progress;
          if (payload.step) job.step = payload.step;
        }
      }
    } catch { /* журнал не должен ломать операцию */ }
    return io.emit(event, payload, ...rest);
  };
  return new Proxy(io, {
    get(target, prop) {
      if (prop === 'emit') return emit;
      const v = Reflect.get(target, prop);
      return typeof v === 'function' ? v.bind(target) : v;
    }
  });
}

// Задача для ответа клиенту (без служебных полей)
export function publicJob(job, { events = true } = {}) {
  const { _locks, events: ev, ...rest } = job;
  return events ? { ...rest, events: ev } : rest;
}
