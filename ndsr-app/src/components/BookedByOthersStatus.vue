<template>
  <span v-if="rows.length" class="booked-others">
    <span
      class="booked-others-count"
      role="button"
      tabindex="0"
      v-tooltip.bottom="'Who booked devices and for how long'"
      @click="panel.toggle($event)"
      @keydown.enter="panel.toggle($event)"
    >
      <i class="pi pi-bookmark"></i>
      {{ rows.length }} booked by others
    </span>

    <OverlayPanel ref="panel" class="booked-others-panel" @show="onPanelShow" @hide="onPanelHide">
      <div class="booked-others-title">
        Booked by others: {{ rows.length }}
      </div>
      <div class="booked-others-list">
        <div v-for="group in groups" :key="group.user" class="booked-others-group">
          <div class="booked-others-user">
            <i class="pi pi-user"></i>
            <span>{{ group.user }}</span>
            <small>{{ group.items.length }}</small>
          </div>
          <div v-for="row in group.items" :key="row.id" class="booked-others-row">
            <i class="pi pi-circle-fill booked-others-dot" :class="row.online ? 'online' : 'offline'"></i>
            <div class="booked-others-device">
              <span>{{ row.hwId }}</span>
              <small v-if="row.shortName">{{ row.shortName }}</small>
            </div>
            <span class="booked-others-left" v-tooltip.left="row.untilText">{{ row.left }}</span>
          </div>
        </div>
      </div>
    </OverlayPanel>
  </span>
</template>

<script setup>
// Сводка чужих броней в шапке таблицы устройств (как SharedVmsStatus):
// счётчик «N booked by others», по клику — список по пользователям:
// какое устройство и сколько осталось (до booking.expiresAt). Данные — из
// deviceStore, бэкенд не нужен. rival — какая вкладка (Our / Rival Devices).
import { ref, computed, onBeforeUnmount } from 'vue'
import OverlayPanel from 'primevue/overlaypanel'
import { useDeviceStore } from '@/stores/useDeviceStore'
import { useNow } from '@/composables/useNow'
import { isRival } from '@/utils/deviceFlags'

const props = defineProps({
  rival: { type: Boolean, default: false }
})

const deviceStore = useDeviceStore()
const now = useNow()
const panel = ref(null)

// Закрываем панель на прокрутку страницы/таблицы (иначе уезжает под шапку),
// кроме прокрутки собственного списка
const onScroll = (e) => {
  if (e.target?.closest?.('.booked-others-panel')) return
  panel.value?.hide()
}
const onPanelShow = () => window.addEventListener('scroll', onScroll, true)
const onPanelHide = () => window.removeEventListener('scroll', onScroll, true)
onBeforeUnmount(onPanelHide)

const formatLeft = (expiresAt) => {
  if (!expiresAt) return ''
  const minutes = Math.ceil((expiresAt * 1000 - now.value) / 60000)
  if (minutes <= 0) return 'ending'
  const days = Math.floor(minutes / 1440)
  const hours = Math.floor((minutes % 1440) / 60)
  const mins = minutes % 60
  if (days > 0) return `${days}d ${hours}h left`
  if (hours > 0) return `${hours}h ${mins}m left`
  return `${mins}m left`
}

const rows = computed(() => deviceStore.devices
  .filter(d => isRival(d) === props.rival && d.booking?.isBooked && d.booking.bookedBy !== deviceStore.currentUserId)
  .map(d => ({
    id: d.id,
    hwId: d.hwId || String(d.id),
    shortName: d.shortName,
    online: d.statusCode === 200,
    user: deviceStore.getUserName(d.booking.bookedBy),
    expiresAt: d.booking.expiresAt || 0,
    left: formatLeft(d.booking.expiresAt),
    untilText: d.booking.expiresAt ? `Until ${new Date(d.booking.expiresAt * 1000).toLocaleString()}` : ''
  })))

// По пользователям (по алфавиту), внутри — сначала те, что освободятся раньше
const groups = computed(() => {
  const byUser = new Map()
  for (const r of rows.value) {
    if (!byUser.has(r.user)) byUser.set(r.user, [])
    byUser.get(r.user).push(r)
  }
  return [...byUser.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([user, items]) => ({ user, items: items.sort((x, y) => x.expiresAt - y.expiresAt) }))
})
</script>

<style scoped>
.booked-others-count {
  color: var(--orange-500);
  font-weight: 600;
  cursor: pointer;
  border-bottom: 1px dashed currentColor;
}

.booked-others-count:hover {
  color: var(--orange-600);
}

.booked-others-title {
  font-weight: 700;
  margin-bottom: 0.5rem;
}

.booked-others-list {
  display: flex;
  flex-direction: column;
  min-width: 340px;
  max-height: 60vh;
  overflow-y: auto;
}

.booked-others-group + .booked-others-group {
  margin-top: 0.4rem;
}

.booked-others-user {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  padding: 0.35rem 0.25rem;
  font-weight: 700;
  background: var(--surface-50);
  border-radius: 6px;
}

.booked-others-user small {
  margin-left: auto;
  font-weight: 600;
  color: var(--text-color-secondary);
}

.booked-others-row {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  padding: 0.35rem 0.25rem 0.35rem 1rem;
  border-bottom: 1px solid var(--surface-100);
}

.booked-others-row:last-child {
  border-bottom: none;
}

.booked-others-dot {
  font-size: 0.55rem;
}

.booked-others-dot.online {
  color: var(--green-500);
}

.booked-others-dot.offline {
  color: var(--red-400);
}

.booked-others-device {
  display: flex;
  flex-direction: column;
  line-height: 1.25;
  font-weight: 600;
}

.booked-others-device small {
  font-weight: 400;
  font-size: 0.75rem;
  color: var(--text-color-secondary);
}

.booked-others-left {
  margin-left: auto;
  font-size: 0.8rem;
  white-space: nowrap;
  color: var(--text-color-secondary);
}

@media (max-width: 480px) {
  .booked-others-list {
    min-width: 0;
    width: calc(100vw - 4rem);
  }
}
</style>
