// stores/useAuthStore.js — кто вошёл в портал (событие AUTH_INFO от бэкенда,
// его ловит socket.js в state.authInfo).
//
// mode 'ip'    — входа нет, пользователь = IP (стенды без Authentik);
// mode 'proxy' — вход через Authentik (NPM): имя, выход, ссылка на личный
//                кабинет Authentik (пароль, 2FA, привязка Google/Yandex),
//                публичные адреса веба/VNC устройств через NPM.
// Права проверяет бэкенд; здесь только то, что показывать в UI.
import { defineStore } from 'pinia'
import { computed } from 'vue'
import { state } from '@/socket'

export const useAuthStore = defineStore('auth', () => {
  const info = computed(() => state.authInfo)
  const isProxy = computed(() => info.value?.mode === 'proxy')
  const displayName = computed(() => info.value?.name || info.value?.userId || '')

  // Выход: outpost Authentik удаляет сессию на всём домене и ведёт на вход
  const logout = () => {
    if (info.value?.logoutUrl) window.location.href = info.value.logoutUrl
  }

  return { info, isProxy, displayName, logout }
})
