// socket/handlers/booking.js — бронирование устройств:
// device:book, device:extend, device:get-booking-status,
// device:release, device:releaseMultiple.
//
// Владелец брони — IP клиента (socket.clientIp). Пароль брони намеренно
// виден всем пользователям портала: следующий взявший устройство должен
// зайти на него без factory reset.
import { on } from '../wrap.js';
import { detachVmsForDevice } from '../../services/vmService.js';
import { dismantleChainOf } from '../../services/lanWanService.js';
import { getDeviceById } from '../../devices.js';
import { deviceBookings, saveBookings } from '../../state/bookings.js';
import { buildBookingPayload, emitBookingUpdate } from '../../services/bookingService.js';
import { bookDevice, extendBooking, releaseBooking, BookingError } from '../../services/bookingOps.js';

export function register(socket, io) {
  // Ядро — services/bookingOps.js (его же вызывает REST API)
  on(socket, 'device:book', (data, callback) => {
    const { deviceId, duration } = data || {};
    try {
      callback({ success: true, ...bookDevice(io, socket.clientIp, deviceId, duration) });
    } catch (err) {
      if (!(err instanceof BookingError)) throw err;
      callback({ success: false, message: err.message, error: err.message });
    }
  });

  on(socket, 'device:extend', (data, callback) => {
    const { deviceId, additionalDuration } = data || {};
    try {
      callback({ success: true, ...extendBooking(socket.clientIp, deviceId, additionalDuration) });
    } catch (err) {
      if (!(err instanceof BookingError)) throw err;
      callback({ success: false, message: err.message, error: err.message });
    }
  });

  on(socket, 'device:get-booking-status', (deviceId, callback) => {
    callback(buildBookingPayload(deviceId));
  });

  // Принимает и deviceId, и { deviceId } — фронт шлёт оба варианта
  on(socket, 'device:release', async (data, callback) => {
    const deviceId = data && typeof data === 'object' ? data.deviceId : data;
    try {
      await releaseBooking(io, socket.clientIp, deviceId);
    } catch (err) {
      if (!(err instanceof BookingError)) throw err;
      return callback({ success: false, message: err.message });
    }
    callback({ success: true });
    socket.emit('device:released', { deviceId });
  });

  on(socket, 'device:releaseMultiple', async (data, callback) => {
    const deviceIds = data?.deviceIds;
    if (!Array.isArray(deviceIds)) {
      return callback({ success: false, message: 'Batch release operation failed', error: 'deviceIds array is required' });
    }

    const userId = socket.clientIp;
    console.log(`🔄 Batch release requested by user ${userId} for ${deviceIds.length} devices`);

    const successful = [];
    const failed = [];

    for (const deviceId of deviceIds) {
      if (!getDeviceById(deviceId)) {
        failed.push({ deviceId, error: 'Device not found' });
        continue;
      }
      const booking = deviceBookings.get(deviceId);
      if (!booking || booking.bookedBy !== userId) {
        failed.push({ deviceId, error: 'Not authorized or device not booked by user' });
        continue;
      }
      const chain = await dismantleChainOf(io, deviceId, { reason: 'released' });
      if (!chain.ok) {
        failed.push({ deviceId, error: `WAN chain was not dismantled: ${chain.errors.join('; ')}` });
        continue;
      }
      deviceBookings.delete(deviceId);
      detachVmsForDevice(deviceId, 'released');
      successful.push(deviceId);
    }

    console.log(`✅ Batch release completed: ${successful.length} successful, ${failed.length} failed`);

    if (successful.length > 0) {
      saveBookings();

      // Раньше слался только batch-event: клиенты, которые слушают лишь
      // device:bookingUpdated, видели устройство занятым до F5
      for (const deviceId of successful) emitBookingUpdate(deviceId);

      io.emit('device:batchBookingUpdated', {
        action: 'release',
        userId,
        successful,
        failed,
        timestamp: new Date().toISOString()
      });
    }

    callback({
      success: true,
      released: successful.length,
      failed: failed.length,
      details: { successful, failed }
    });
  });
}
