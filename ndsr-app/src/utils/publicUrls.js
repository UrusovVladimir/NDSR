// utils/publicUrls.js — адреса веба и noVNC устройства для браузера.
//
// В AUTH_MODE=proxy устройства открываются через NPM по поддоменам:
//   AUTH_DEVICE_WEB_URL = https://{slug}.ndsr.example.com
//   AUTH_DEVICE_VNC_URL = https://vnc-{slug}.ndsr.example.com
// (шаблоны приходят от бэкенда в AUTH_INFO). Путь и параметры (например
// /vnc.html?autoconnect=1) берутся из device.URL / device.vncUrl.
// Без шаблонов — как раньше, device.URL / device.vncUrl напрямую.
//
// slug считается так же, как в ndsr-deploy/edge/scripts/npm-sync.mjs
// (deviceSlug) — менять синхронно.
export function deviceSlug(hwId) {
  return String(hwId || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
}

function viaTemplate(template, device, original) {
  if (!original) return null
  if (!template) return original
  const slug = deviceSlug(device?.hwId || device?.id)
  if (!slug) return original
  let rest = ''
  try {
    const u = new URL(original)
    rest = `${u.pathname === '/' ? '' : u.pathname}${u.search}${u.hash}`
  } catch {
    rest = ''
  }
  return template.replace('{slug}', slug).replace(/\/$/, '') + (rest || '/')
}

export const deviceWebUrl = (device, authInfo) => viaTemplate(authInfo?.deviceWebUrl, device, device?.URL)
export const deviceVncUrl = (device, authInfo) => viaTemplate(authInfo?.deviceVncUrl, device, device?.vncUrl)

// Окно веба/VNC устройства без window.opener: страница роутера (её прошивку
// может залить пользователь) не должна иметь доступ к вкладке портала
// (например, подменить её на фишинговую через opener.location).
// Не через фичу 'noopener' — с ней браузеры игнорируют размеры попапа VNC.
export function openDeviceWindow(url, name = '_blank', features) {
  const win = window.open(url, name, features)
  if (win) {
    try { win.opener = null } catch { /* окно уже на чужом адресе */ }
  }
  return win
}
