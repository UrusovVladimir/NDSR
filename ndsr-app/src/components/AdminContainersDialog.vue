<template>
  <Dialog
    v-model:visible="adminStore.showContainers"
    modal
    header="Device Containers"
    :style="{ width: '900px', maxWidth: '95vw' }"
    @show="load"
  >
    <div class="ct-toolbar">
      <InputText v-model="filter" placeholder="Filter..." class="ct-filter p-inputtext-sm" />
      <Button label="Refresh" icon="pi pi-sync" class="p-button-sm p-button-text"
              :loading="loading" :disabled="!!busy" @click="load" />
      <label class="ct-check">
        <Checkbox v-model="showMissing" binary />
        <span>Show devices without a container</span>
      </label>
    </div>

    <div class="ct-dhcp">
      <label class="ct-check">
        <Checkbox v-model="tempDhcp" binary :disabled="!!busy" />
        <strong>Temporary DHCP (router in U-Boot)</strong>
      </label>
      <small>
        The router LAN is attached with docker-net-dhcp: a container starts only after it gets a DHCP lease
        from the router. When the router does not answer (U-Boot, flashing), tick this — the host serves one
        address ({{ dhcpNet }}.254) on that LAN bridge for the operation only. Do not use it while the router
        is up: there would be a second DHCP server in its LAN for up to 90 s.
      </small>
    </div>

    <div class="ct-list">
      <div v-for="c in visible" :key="c.container" class="ct-row">
        <div class="ct-name">
          <span class="ct-container">{{ c.container }}</span>
          <span class="ct-device">{{ c.deviceName }}</span>
        </div>
        <div class="ct-tags">
          <Tag :value="c.status" :severity="statusSeverity(c.status)" class="ct-tag" />
          <Tag v-if="c.status !== 'missing'" :value="c.tftp ? 'TFTP' : 'no TFTP'"
               :severity="c.tftp ? 'success' : 'warning'" class="ct-tag"
               v-tooltip.bottom="c.tftp ? '/tftp is mounted from the FileManager folder' : '/tftp is not mounted — recreate the container'" />
        </div>
        <div class="ct-nets">
          <span v-for="n in c.networks" :key="n.name">{{ n.name }}: {{ n.ip || '—' }}</span>
        </div>
        <div class="ct-buttons">
          <template v-if="c.status !== 'missing'">
          <Button label="Start" icon="pi pi-play" class="p-button-sm p-button-success p-button-outlined"
                  :disabled="!!busy || c.status === 'running'" @click="ask(c, 'start')" />
          <Button label="Recreate" icon="pi pi-refresh" class="p-button-sm p-button-warning p-button-outlined"
                  :disabled="!!busy || !c.service" @click="ask(c, 'recreate')"
                  v-tooltip.bottom="c.service ? 'docker compose up -d --force-recreate (applies ndsr.yml changes)' : 'Not created by docker compose'" />
          </template>
        </div>
        <!-- Ошибка старта и результат операции — отдельной строкой во всю ширину -->
        <div v-if="c.error" class="ct-msg ct-error">{{ c.error }}</div>
        <div v-if="busy === c.container || results[c.container]" class="ct-msg"
             :class="results[c.container]?.success === false ? 'ct-error' : 'ct-done'">
          <template v-if="busy === c.container"><i class="pi pi-spin pi-spinner"></i> working…</template>
          <template v-else>{{ results[c.container].text }}</template>
        </div>
      </div>
      <div v-if="!visible.length" class="ct-empty">{{ loading ? 'Loading…' : 'No containers' }}</div>
    </div>
  </Dialog>

  <Dialog v-model:visible="confirm.visible" modal :header="confirmHeader" :style="{ width: '480px' }">
    <p class="mt-0" v-if="confirm.action === 'recreate'">
      The container <strong>{{ confirm.item?.container }}</strong> will be recreated: open VNC / web sessions to
      this router are cut. Console (Moxa) is not affected.
    </p>
    <p class="mt-0" v-else>Start the container <strong>{{ confirm.item?.container }}</strong>.</p>
    <Message v-if="bookedBy" severity="warn" :closable="false">Booked by {{ bookedBy }}</Message>
    <Message v-if="tempDhcp" severity="info" :closable="false">With temporary DHCP ({{ dhcpNet }}.254).</Message>
    <template #footer>
      <Button label="Cancel" icon="pi pi-times" class="p-button-text" @click="confirm.visible = false" />
      <Button :label="confirm.action === 'recreate' ? 'Recreate' : 'Start'" icon="pi pi-check"
              :class="confirm.action === 'recreate' ? 'p-button-warning' : 'p-button-success'" @click="run" />
    </template>
  </Dialog>
</template>

<script setup>
// Контейнеры устройств — только администратору: состояние (running /
// created / exited), подключён ли /tftp, Start и Recreate, при необходимости
// с временным DHCP на мосту LAN (роутер в U-Boot). Бэкенд:
// socket/handlers/adminContainers.js, services/containerAdmin.js.
import { ref, reactive, computed } from 'vue'
import { useToast } from 'primevue/usetoast'
import Checkbox from 'primevue/checkbox'
import { socket } from '@/socket'
import { useAdminStore } from '@/stores/useAdminStore'
import { useDeviceStore } from '@/stores/useDeviceStore'

const adminStore = useAdminStore()
const deviceStore = useDeviceStore()
const toast = useToast()

const dhcpNet = ref('192.168.1') // DHCP_HELPER_NET бэкенда
const containers = ref([])
const loading = ref(false)
const busy = ref(null) // имя контейнера, с которым идёт операция
const filter = ref('')
const showMissing = ref(false)
const tempDhcp = ref(false)
const results = ref({})
const confirm = reactive({ visible: false, action: null, item: null })

const visible = computed(() => {
  const q = filter.value.trim().toLowerCase()
  return containers.value
    .filter(c => showMissing.value || c.status !== 'missing')
    .filter(c => !q || [c.container, c.deviceName].some(v => String(v).toLowerCase().includes(q)))
    .sort((a, b) => a.container.localeCompare(b.container))
})

const statusSeverity = (s) => ({ running: 'success', created: 'danger', exited: 'danger', restarting: 'warning', missing: 'secondary' }[s] || 'secondary')

const load = () => {
  loading.value = true
  socket.emit('admin:containersList', (res) => {
    loading.value = false
    if (!res?.success) {
      toast.add({ severity: 'error', summary: 'Device Containers', detail: res?.error || 'Cannot read containers', life: 6000 })
      return
    }
    containers.value = res.containers || []
    if (res.dhcpNet) dhcpNet.value = res.dhcpNet
  })
}

const confirmHeader = computed(() =>
  `${confirm.action === 'recreate' ? 'Recreate' : 'Start'}: ${confirm.item?.container || ''}`)

const bookedBy = computed(() => {
  const d = deviceStore.devices.find(x => String(x.id) === String(confirm.item?.deviceId))
  return d?.booking?.isBooked ? deviceStore.getUserName(d.booking.bookedBy) : ''
})

const ask = (item, action) => {
  confirm.item = item
  confirm.action = action
  confirm.visible = true
}

const run = () => {
  const { item, action } = confirm
  confirm.visible = false
  busy.value = item.container
  results.value = { ...results.value, [item.container]: null }
  socket.emit('admin:containerAction', { deviceId: item.deviceId, action, tempDhcp: tempDhcp.value }, (res) => {
    busy.value = null
    const text = res?.success
      ? (res.steps || []).filter(s => /temporary DHCP|done/.test(s)).join('; ') || 'done'
      : (res?.error || 'Failed')
    results.value = { ...results.value, [item.container]: { success: !!res?.success, text } }
    toast.add({
      severity: res?.success ? 'success' : 'error',
      summary: `${action === 'recreate' ? 'Recreate' : 'Start'} ${item.container}`,
      detail: res?.success ? 'Done' : text,
      life: res?.success ? 4000 : 10000
    })
    load()
  })
}
</script>

<style scoped>
.ct-toolbar {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
  margin-bottom: 0.75rem;
}

.ct-filter {
  flex: 1 1 200px;
}

.ct-check {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  font-size: 0.85rem;
  cursor: pointer;
}

.ct-dhcp {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
  padding: 0.6rem 0.75rem;
  margin-bottom: 0.75rem;
  border: 1px solid var(--surface-200);
  border-radius: 8px;
  background: var(--surface-50);
}

.ct-dhcp small {
  color: var(--text-color-secondary);
}

.ct-list {
  max-height: 55vh;
  overflow-y: auto;
  border: 1px solid var(--surface-200);
  border-radius: 8px;
}

.ct-row {
  display: grid;
  grid-template-columns: 140px auto minmax(0, 1fr) auto;
  align-items: center;
  column-gap: 0.75rem;
  row-gap: 0.3rem;
  padding: 0.5rem 0.75rem;
  border-bottom: 1px solid var(--surface-100);
}

.ct-row:last-child {
  border-bottom: none;
}

.ct-name {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.ct-container {
  font-weight: 600;
  overflow-wrap: anywhere;
}

.ct-device {
  font-size: 0.8rem;
  color: var(--text-color-secondary);
}

.ct-tags {
  display: flex;
  gap: 0.4rem;
}

.ct-tag {
  font-size: 0.7rem;
}

.ct-nets {
  display: flex;
  flex-direction: column;
  min-width: 0;
  font-size: 0.75rem;
  color: var(--text-color-secondary);
  overflow-wrap: anywhere;
}

.ct-buttons {
  display: flex;
  gap: 0.4rem;
  justify-self: end;
}

/* Строка во всю ширину под основной */
.ct-msg {
  grid-column: 1 / -1;
  font-size: 0.75rem;
  overflow-wrap: anywhere;
}

.ct-error {
  color: var(--red-600);
}

.ct-done {
  color: var(--green-600);
}

@media (max-width: 640px) {
  .ct-row {
    grid-template-columns: minmax(0, 1fr) auto;
  }
  .ct-nets,
  .ct-buttons {
    grid-column: 1 / -1;
    justify-self: start;
  }
}

.ct-empty {
  padding: 1rem;
  text-align: center;
  color: var(--text-color-secondary);
}
</style>
