// services/bookingOps.js — взять / продлить / снять бронь. Общее ядро для
// socket-обработчиков портала (socket/handlers/booking.js) и REST API
// (src/api/v1). Отказ — исключение BookingError (code, status для HTTP);
// тексты ошибок — прежние, их показывает фронт.
import { getDevicePassword } from '../devices.js';
import { deviceBookings, saveBookings } from '../state/bookings.js';
import { devicePowerStatus } from '../state/power.js';
import { buildBookingPayload, emitBookingUpdate } from './bookingService.js';
import { detachVmsForDevice } from './vmService.js';
import { dismantleChainOf } from './lanWanService.js';
import { getPortPowerStatus } from '../actions/getPortPowerStatus.js';

const nowSec = () => Math.floor(Date.now() / 1000);

export class BookingError extends Error {
  constructor(message, { code = 'refused', status = 409 } = {}) {
    super(message);
    this.name = 'BookingError';
    this.code = code;
    this.status = status;
  }
}

// Длительность приходит в секундах; без проверки отрицательное или
// строковое значение давало истёкшую бронь или конкатенацию строк
export function isValidDuration(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function emitPowerStatus(io, deviceId, status, changed) {
  io?.emit('device:powerStatus', { deviceId, status, timestamp: Date.now(), changed });
}

// Новая бронь (или перезапись своей — как device:book). Возвращает
// { expiresAt, accessPassword, passwordInvalidated, powerStatus }.
export function bookDevice(io, userId, deviceId, duration) {
  if (!deviceId || !isValidDuration(duration)) {
    throw new BookingError('Device ID and positive duration (seconds) are required', { code: 'bad_request', status: 400 });
  }
  const existingBooking = deviceBookings.get(deviceId);
  if (existingBooking && existingBooking.bookedBy !== userId) {
    throw new BookingError('Device is already booked by another user', { code: 'booked_by_other' });
  }

  const expiresAt = nowSec() + duration;

  // 🔑 Пароль брони: из конфига, если известен. После reset пароля нет —
  // бронь создаётся БЕЗ пароля (passwordInvalidated), вместо лжи про daily
  const knownPassword = getDevicePassword(deviceId);
  deviceBookings.set(deviceId, {
    bookedBy: userId,
    expiresAt,
    accessPassword: knownPassword || null,
    passwordInvalidated: !knownPassword
  });
  saveBookings();

  const cachedPowerStatus = devicePowerStatus.get(deviceId);
  const powerStatus = cachedPowerStatus && cachedPowerStatus !== 'unknown' ? cachedPowerStatus : 'unknown';
  const payload = buildBookingPayload(deviceId);

  emitBookingUpdate(deviceId);
  emitPowerStatus(io, deviceId, powerStatus, false);

  // Если статуса питания нет — получаем в фоне
  if (powerStatus === 'unknown') {
    getPortPowerStatus(deviceId)
      .then(result => {
        const status = result.power || result;
        devicePowerStatus.set(deviceId, status);
        emitPowerStatus(io, deviceId, status, true);
      })
      .catch(error => console.error(`[BOOK] Background power status failed:`, error.message));
  }

  return {
    expiresAt,
    accessPassword: payload.accessPassword,
    passwordInvalidated: payload.passwordInvalidated,
    powerStatus
  };
}

// Продлить свою бронь на additionalDuration секунд. Возвращает { expiresAt, accessPassword }.
export function extendBooking(userId, deviceId, additionalDuration) {
  if (!deviceId || !isValidDuration(additionalDuration)) {
    throw new BookingError('Device ID and positive additional duration (seconds) are required', { code: 'bad_request', status: 400 });
  }
  const currentBooking = deviceBookings.get(deviceId);
  if (!currentBooking) throw new BookingError('No active booking found', { code: 'not_booked', status: 404 });
  if (currentBooking.bookedBy !== userId) throw new BookingError('Not your booking', { code: 'booked_by_other', status: 403 });

  const expiresAt = currentBooking.expiresAt + additionalDuration;
  deviceBookings.set(deviceId, { ...currentBooking, expiresAt });
  saveBookings();
  emitBookingUpdate(deviceId);
  return { expiresAt, accessPassword: currentBooking.accessPassword };
}

// Снять свою бронь. Звено схемы «LAN как WAN» — сначала разобрать всю схему
// (WAN-порты, подсети); не вышло — бронь не снимаем, иначе роутер уйдёт с
// VLAN чужого LAN. Тестовые VM живут, пока жива бронь устройства.
export async function releaseBooking(io, userId, deviceId) {
  const currentBooking = deviceBookings.get(deviceId);
  if (!currentBooking) throw new BookingError('No active booking found for this device', { code: 'not_booked', status: 404 });
  if (currentBooking.bookedBy !== userId) throw new BookingError('Not your booking', { code: 'booked_by_other', status: 403 });

  const chain = await dismantleChainOf(io, deviceId, { reason: 'released' });
  if (!chain.ok) {
    throw new BookingError(`WAN chain was not dismantled: ${chain.errors.join('; ')}`, { code: 'wan_chain' });
  }

  deviceBookings.delete(deviceId);
  saveBookings();
  detachVmsForDevice(deviceId, 'released');
  emitBookingUpdate(deviceId);
}

