// hwType: аппаратный переключатель режима AP. Установлен — после ребута
// устройство вернётся в extender, софтовый переход в router невозможен.
// Конфиги встречали 'yes'/'true'/'1' — принимаем все варианты.
export const isApSwitchOn = (device) =>
  ['true', 'yes', '1'].includes(String(device?.hwType ?? '').toLowerCase())

// rivals: устройство конкурента. Доступны только бронь, статус, VNC и веб —
// никаких операций (питание, сброс, WAN, режимы, консоль, прошивка),
// ночной сброс его не трогает.
export const isRival = (device) =>
  device?.rivals === true || String(device?.rivals ?? '').toLowerCase() === 'true'

// Имя CFK-контейнера устройства на docker-хосте. Обычно совпадает с hwId, но
// бывает другим (на 77 устройство NC-1013 живёт в контейнере KN-1013 — имя
// осталось от прежней модели) — тогда в devices.json задаётся "container".
export const containerNameOf = (device) => String(device?.container || device?.hwId || '')

// type: 'relay' — LTE-модем в постоянном режиме relay (мост LTE ↔ LAN, у
// него нет WAN-портов на свиче). Режим не меняется (device:changeMode
// отклоняет); его LAN-VLAN подаётся на WAN 1 забронированного роутера
// (services/lanWanService.js, тип WAN router_lan с upstream = relay).
export const isRelay = (device) => String(device?.type ?? '').toLowerCase() === 'relay'

// К роутеру подключается только коммутатором (device:mwsConnected →
// connectToMws: LAN-порт устройства — в VLAN роутера, затем пробросы), без
// смены режима на самом устройстве: AP с аппаратным переключателем и relay
// (режим постоянный). Остальные — device:changeMode extender_connect.
export const connectsBySwitchOnly = (device) => isApSwitchOn(device) || isRelay(device)
