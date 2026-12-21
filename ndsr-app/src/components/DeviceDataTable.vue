<template>
  <div class="devices-management">
    <BookedDevicesTable 
      :loading="deviceStore.loading"
      :wan-types="wanTypes"
      @open-modal="handleOpenModal"
      @open-console="handleOpenConsole"
      @open-change-mode="handleOpenChangeMode"
    />

    <div class="show-booked-section" v-if="showBookedSectionButton">
      <Button 
        icon="pi pi-eye" 
        :label="`Show My Booked Devices (${deviceStore.bookedDevicesCount})`" 
        class="p-button-text p-button-sm close-btn"
        @click="deviceStore.expandBookedSection"
      />
    </div>

    <div class="card">
      <!-- Logs: сервер логов (VITE_LOGS_URL) прямо на странице -->
      <div v-if="tableView === 'logs'" class="logs-view">
        <div class="table-header">
          <div class="common-section-header">
            <DeviceTableTabs
              :model-value="tableView"
              :our-total="ourDevicesTotal"
              :rival-total="rivalDevicesTotal"
              :show-logs="!!logsUrl"
              @update:model-value="setTableView"
            />
            <div class="common-section-actions">
              <Button
                icon="pi pi-refresh"
                label="Reload"
                class="p-button-sm p-button-text"
                @click="logsFrameKey++"
              />
              <a :href="logsUrl" target="_blank" rel="noopener" class="p-button p-button-sm p-button-text logs-open-link">
                <i class="pi pi-external-link mr-2"></i>Open in new tab
              </a>
            </div>
          </div>
        </div>
        <iframe
          :key="logsFrameKey"
          :src="logsUrl"
          class="logs-frame"
          title="Logs"
          referrerpolicy="no-referrer"
        ></iframe>
      </div>

      <DataTable
        v-else
        :key="tableView"
        :value="sortedAndFilteredDevices"
        :loading="deviceStore.loading"
        :sort-field="sortField"
        :sort-order="sortOrder"
        @sort="onSort"
        data-key="id"
        :paginator="true"
        :rows="25"
        paginator-template="FirstPageLink PrevPageLink PageLinks NextPageLink LastPageLink CurrentPageReport RowsPerPageDropdown"
        current-page-report-template="Showing {first} to {last} of {totalRecords} devices"
        :removable-sort="false"
        responsive-layout="scroll"
        class="full-width-table"
        :row-class="bulkRowClass"
        @row-click="onRowClick"
      >
        <template #header>
          <div class="table-header">
            <div class="common-section-header">
              <DeviceTableTabs
                :model-value="tableView"
                :our-total="ourDevicesTotal"
                :rival-total="rivalDevicesTotal"
                :show-logs="!!logsUrl"
                @update:model-value="setTableView"
              />
              <div class="common-section-actions">
                <!-- Счётчики — группами, на узком экране группа переносится целиком -->
                <span class="devices-count">
                  <span class="count-item">
                    <i class="pi pi-circle-fill online-icon"></i>
                    {{ viewStats.online }} online
                  </span>
                  <span class="count-item">
                    <i class="pi pi-circle-fill offline-icon"></i>
                    {{ viewStats.offline }} offline
                  </span>
                  <span class="count-item">
                    <i class="pi pi-calculator total-icon"></i>
                    {{ viewStats.total }} total
                  </span>
                  <!-- Чужие брони: по клику — кто, какое устройство и на сколько -->
                  <BookedByOthersStatus class="count-item" :rival="tableView === 'rival'" />
                  <!-- Общие VM: свободно/всего, по клику — кто занял и на сколько -->
                  <SharedVmsStatus class="count-item" />
                </span>

                <div class="common-search-wrapper">
                  <span class="p-input-icon-left common-search-input-container">
                    <i class="pi pi-search common-search-icon" />
                    <InputText 
                      v-model="globalFilter" 
                      placeholder="Search devices..." 
                      class="common-global-filter"
                    />
                    <button 
                      v-if="globalFilter" 
                      class="common-search-clear-btn p-button-text p-button-rounded"
                      @click="clearSearch"
                    >
                      <i class="pi pi-times"></i>
                    </button>
                  </span>
                  
                </div>
              </div>
            </div>
          </div>
        </template>
        <!-- Rival Devices: только Device, Status, HW Type, Booking, Actions (VNC/веб) -->
        <template v-if="tableView === 'rival'">
          <Column field="statusCode" header="Status" :sortable="true" class="status-column">
            <template #body="{ data }">
              <!-- Массовая бронь: пока есть выбор, у свободных устройств вместо
                   статуса галочка (клик по строке переключает её) -->
              <Checkbox
                v-if="bulkMode && isBulkSelectable(data)"
                :model-value="isBulkSelected(data)"
                binary
                class="bulk-checkbox"
                v-tooltip.bottom="'Click the row to select / deselect'"
              />
              <StatusIndicator v-else :status="data.statusCode" :type="data.type" />
            </template>
          </Column>

          <Column field="hwId" header="Device" :sortable="true" class="device-column">
            <template #body="{ data }">
              <div class="common-device-info-container">
                <div class="common-device-avatar" :class="getDeviceAvatarClass(data)">
                  <i :class="deviceIcon(data.type)" class="common-device-icon"></i>
                </div>
                <div class="common-device-info">
                  <div class="common-device-name">{{ data.shortName }}</div>
                  <div class="common-device-hwid">{{ data.hwId }}</div>
                  <div v-if="data.country" class="common-device-hwid">Country: {{ data.country }}</div>
                  <!-- Пароль конкурента — только из конфига (devicePassword); пароли открыты всем по замыслу -->
                  <div class="common-device-hwid">
                    Password: <b>{{ data.devicePassword || '—' }}</b>
                    <i
                      v-if="data.devicePassword"
                      class="pi pi-copy copy-password-icon"
                      role="button"
                      tabindex="0"
                      aria-label="Copy password"
                      v-tooltip="'Copy password'"
                      @click.stop="copyPassword(data)"
                      @keydown.enter.stop="copyPassword(data)"
                    ></i>
                  </div>
                </div>
              </div>
            </template>
          </Column>

          <Column field="type" header="HW Type" :sortable="true" class="type-column">
            <template #body="{ data }">
              <Tag :value="data.type?.toUpperCase()" :severity="getTypeSeverity(data.type)" class="type-tag" />
            </template>
          </Column>

          <Column field="booking.isBooked" header="Booking" class="booking-column">
            <template #body="{ data }">
              <BookedByOther
                v-if="data.booking?.isBooked && data.booking?.bookedBy !== deviceStore.currentUserId"
                :booking="data.booking"
              />
              <BookingStatus 
                v-else
                :device="data"
                :current-user-id="deviceStore.currentUserId"
              />
            </template>
          </Column>

          <Column header="Actions" class="actions-column">
            <template #body="{ data }">
              <DeviceActions 
                :device="data"
                :current-user-id="deviceStore.currentUserId"  
              />
            </template>
          </Column>
        </template>

        <template v-else>
          <Column field="statusCode" header="Status" :sortable="true" class="status-column">
            <template #body="{ data }">
              <!-- Массовая бронь: пока есть выбор, у свободных устройств вместо
                   статуса галочка (клик по строке переключает её) -->
              <Checkbox
                v-if="bulkMode && isBulkSelectable(data)"
                :model-value="isBulkSelected(data)"
                binary
                class="bulk-checkbox"
                v-tooltip.bottom="'Click the row to select / deselect'"
              />
              <StatusIndicator v-else :status="data.statusCode" :type="data.type" />
            </template>
          </Column>

          <Column field="hwId" header="Device" :sortable="true" class="device-column">
            <template #body="{ data }">
              <div class="common-device-info-container">
                <div class="common-device-avatar" :class="getDeviceAvatarClass(data)">
                  <i :class="deviceIcon(data.type)" class="common-device-icon"></i>
                </div>
                <div class="common-device-info">
                  <div class="common-device-name">{{ data.shortName }}</div>
                  <div class="common-device-hwid">{{ data.hwId }}</div>
                  <!-- Режим — и у чужих / свободных устройств (сервер шлёт режимы всех) -->
                  <div v-if="modeLabel(data)" class="common-device-hwid">Current Mode: <b>{{ modeLabel(data) }}</b></div>
                  <div v-if="connectedTo(data)" class="common-device-hwid">Connected to: <b>{{ connectedTo(data) }}</b></div>
                  <!-- Отдельной строкой: строка имени nowrap + overflow hidden обрезала тег -->
                  <div v-if="isApSwitchOn(data)" class="hw-switch-line">
                    <Tag :value="hwSwitchTag(data).value" icon="pi pi-lock" :severity="hwSwitchTag(data).severity" class="hw-switch-tag"
                      v-tooltip="hwSwitchTag(data).tooltip" />
                  </div>
                  <RelayTag v-if="isRelay(data)" :offline="data.statusCode !== 200" />
                  <div class="common-device-hwid">Country: {{ data.country }}</div>
                </div>
              </div>
            </template>
          </Column>

          <Column field="firmwareVersion" header="Firmware" bodyClass="firmware-column">
            <template #body="{ data }">
              <FirmwareVersion 
                :device="data"
                :current-user-id="deviceStore.currentUserId"
                :today-password="todayPassword"
                :auto-check-enabled="false"
                @firmware-updated="handleFirmwareUpdated"
              />
            </template>
          </Column>

          <Column field="type" header="HW Type" :sortable="true" class="type-column">
            <template #body="{ data }">
              <Tag :value="data.type.toUpperCase()" :severity="getTypeSeverity(data.type)" class="type-tag" />
            </template>
          </Column>

          <Column field="booking.isBooked" header="Booking" class="booking-column">
            <template #body="{ data }">
              <BookedByOther
                v-if="data.booking?.isBooked && data.booking?.bookedBy !== deviceStore.currentUserId"
                :booking="data.booking"
              />
              <BookingStatus 
                v-else
                :device="data"
                :current-user-id="deviceStore.currentUserId"
              />
            </template>
          </Column>

          <!-- WAN — всем, только показ (менять — в «My Booked Devices»).
               Колонки Actions здесь нет: без брони все действия неактивны -->
          <Column field="currentWanType" header="WAN" class="wan-column">
            <template #body="{ data }">
              <WanTypeDisplay 
                :device="data" 
                :wan-types="wanTypes"
                :current-user-id="deviceStore.currentUserId"
                readonly
              />
            </template>
          </Column>
        </template>

        <template #empty>
          <div class="empty-state">
            <span class="empty-text">No devices found.</span>
          </div>
        </template>

        <template #loading>
          <div class="loading-state">
            <ProgressSpinner class="loading-spinner" />
          </div>
        </template>
      </DataTable>

      <!-- Массовая бронь: панель с выбранными устройствами -->
      <transition name="bulk-bar">
        <div v-if="bulkMode && !showBulkBooking" class="bulk-booking-bar">
          <i class="pi pi-check-square"></i>
          <span>Selected: <strong>{{ bulkSelectedDevices.length }}</strong></span>
          <Button
            label="Book selected"
            icon="pi pi-lock"
            class="p-button-sm"
            @click="showBulkBooking = true"
          />
          <Button
            label="Clear"
            icon="pi pi-times"
            class="p-button-sm p-button-text bulk-clear-btn"
            @click="clearBulk"
          />
        </div>
      </transition>

      <BookingDurationDialog
        v-model:visible="showBulkBooking"
        :header="`Book ${bulkSelectedDevices.length} device${bulkSelectedDevices.length === 1 ? '' : 's'}`"
        action-label="Book"
        :loading="bulkBooking"
        @confirm="bookSelected"
      >
        <div class="bulk-device-list">
          <Tag
            v-for="d in bulkSelectedDevices"
            :key="d.id"
            :value="d.shortName ? `${d.hwId} · ${d.shortName}` : d.hwId"
            severity="info"
          />
        </div>
      </BookingDurationDialog>

      <PrimeDeviceModal
        ref="deviceModal"
        :device="selectedDevice"
        :wan-types="wanTypes"
        :filtered-devices="filteredDevices"
        :current-wan-type="currentDeviceWanType"
        @save="handleModalSave"
        @operation-started="handleOperationStarted"
      />
      
      <ProgressModal 
        ref="progressModal" 
        :device="selectedDevice"
      />
      
      <ChangeModeModal 
        ref="changeModeModal"
        :device="selectedDevice"
        :available-routers="deviceStore.routerDevices"
        @operation-started="handleOperationStarted"
        @mode-changed="handleModeChanged"
      />
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, nextTick, inject, watch, onBeforeUnmount } from 'vue'
import { useToast } from 'primevue/usetoast'
import { useDeviceStore } from '@/stores/useDeviceStore'
import { socket } from '@/socket'
import StatusIndicator from './StatusIndicator.vue'
import BookingStatus from './BookingStatus.vue'
import BookedByOther from './BookedByOther.vue'
import BookedByOthersStatus from './BookedByOthersStatus.vue'
import SharedVmsStatus from './SharedVmsStatus.vue'
import DeviceTableTabs from './DeviceTableTabs.vue'
import BookingDurationDialog from './BookingDurationDialog.vue'
import Checkbox from 'primevue/checkbox'
import WanTypeDisplay from './WanTypeDisplay.vue'
import DeviceActions from './DeviceActions.vue'
import PrimeDeviceModal from './PrimeDeviceModal.vue'
import ProgressModal from './ProgressModal.vue'
import ChangeModeModal from './ChangeModeModal.vue'
import FirmwareVersion from '@/components/FirmwareVersion.vue'
import BookedDevicesTable from './BookedDevicesTable.vue'
import { isRival, isApSwitchOn, hwSwitchTag, isRelay } from '@/utils/deviceFlags'
import RelayTag from './RelayTag.vue'
import { useModeStore } from '@/stores/useModeStore'
import Tag from 'primevue/tag'
import { useClipboardStore } from '@/stores/useClipboardStore'

const todayPassword = inject('todayPassword')
const toast = useToast()
const deviceStore = useDeviceStore()
const modeStore = useModeStore()

// Режим в таблице «Our Devices» (как «Current Mode» в «My Booked Devices»);
// неизвестный не показываем
const MODE_LABELS = { router: 'Router', extender: 'Extender', extender_connect: 'Extender (Connected)' }
const modeLabel = (device) => isRelay(device) ? 'Relay' : (MODE_LABELS[modeStore.getDeviceModeInfo(device.id)?.mode] || '')
const connectedTo = (device) => {
  const info = modeStore.getDeviceModeInfo(device.id)
  if (info?.mode !== 'extender_connect' || !info.routerId) return ''
  const r = deviceStore.devices.find(d => String(d.id) === String(info.routerId))
  const name = r ? (r.shortName ? `${r.hwId} (${r.shortName})` : r.hwId) : String(info.routerId)
  const ip = modeStore.getExtenderIp(device.id)
  return ip ? `${name} · ${ip}` : name
}
const clipboardStore = useClipboardStore()

const copyPassword = (device) => {
  clipboardStore.copyToClipboard(device.devicePassword, `Password for ${device.shortName || device.hwId} copied`)
}

const props = defineProps({
  wanTypes: {
    type: Array,
    default: () => []
  }
})

const globalFilter = ref('')
const selectedDevice = ref(null)
const deviceModal = ref(null)
const changeModeModal = ref(null)
const progressModal = ref(null)
const sortField = ref('statusCode')
const sortOrder = ref(-1)

// ========== МАССОВАЯ БРОНЬ ==========
// Клик по строке свободного устройства отмечает его (вместо статуса —
// галочка), панель внизу бронирует все отмеченные на одно время — тем же
// device:book, что и одиночная бронь. Клики по кнопкам/переключателям строки
// выбор не трогают. Esc — сбросить выбор.
const bulkSelected = ref(new Set())
const showBulkBooking = ref(false)
const bulkBooking = ref(false)

const isBulkSelectable = (device) => !device?.booking?.isBooked
const isBulkSelected = (device) => bulkSelected.value.has(String(device.id))

// Только ещё свободные: занятое кем-то за время выбора выпадает само
const bulkSelectedDevices = computed(() =>
  deviceStore.devices.filter(d => bulkSelected.value.has(String(d.id)) && isBulkSelectable(d))
)
const bulkMode = computed(() => bulkSelectedDevices.value.length > 0)

watch(bulkSelectedDevices, (list) => {
  if (list.length !== bulkSelected.value.size) {
    bulkSelected.value = new Set(list.map(d => String(d.id)))
  }
})

const toggleBulk = (device) => {
  if (!isBulkSelectable(device)) return
  const next = new Set(bulkSelected.value)
  const id = String(device.id)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  bulkSelected.value = next
}

const clearBulk = () => {
  bulkSelected.value = new Set()
}

// Кликабельные элементы строки, клик по которым — не выбор строки. Свои
// кликабельные иконки (<i @click>) помечать data-row-action (и @click.stop).
const ROW_INTERACTIVE = 'button, a, input, textarea, select, label, [role="button"], [role="switch"], ' +
  '[data-row-action], .p-togglebutton, .p-dropdown, .p-inputswitch, .p-slider'

const onRowClick = ({ originalEvent, data }) => {
  if (originalEvent?.target?.closest?.(ROW_INTERACTIVE)) return
  // Выделили текст мышью — это не выбор строки
  if (window.getSelection?.()?.toString()) return
  toggleBulk(data)
}

const bulkRowClass = (device) => ({
  'bulk-selectable': isBulkSelectable(device),
  'bulk-selected': isBulkSelected(device) && isBulkSelectable(device)
})

const bookSelected = async (seconds) => {
  const list = bulkSelectedDevices.value
  if (!list.length) return
  bulkBooking.value = true
  const failed = []
  // По очереди: каждая бронь на сервере ещё и запрашивает статус питания
  for (const device of list) {
    try {
      await deviceStore.bookDevice(String(device.id), seconds)
    } catch (error) {
      failed.push({ device, reason: error.message })
    }
  }
  bulkBooking.value = false
  showBulkBooking.value = false

  const booked = list.length - failed.length
  if (booked > 0) {
    toast.add({
      severity: 'success',
      summary: 'Devices booked',
      detail: `Booked ${booked} of ${list.length}`,
      life: 4000
    })
  }
  if (failed.length) {
    toast.add({
      severity: 'error',
      summary: `Not booked: ${failed.length}`,
      detail: failed.map(f => `${f.device.hwId}: ${f.reason}`).join('; '),
      life: 10000
    })
  }
  // В выборе остаются только неудачные — можно повторить
  bulkSelected.value = new Set(failed.map(f => String(f.device.id)))
}

const onBulkKeydown = (event) => {
  if (event.key === 'Escape' && bulkMode.value && !showBulkBooking.value) clearBulk()
}

// Our Devices / Rival Devices (rivals: true в devices.json). Выбор помним
// в localStorage — удобство, без него просто открывается Our Devices.
const TABLE_VIEW_KEY = 'devicesTableView'
// Вкладка Logs — только если задан адрес сервера логов (сборка 196)
const logsUrl = (import.meta.env.VITE_LOGS_URL || '').trim()
const logsFrameKey = ref(0)
const readTableView = () => {
  try {
    const saved = localStorage.getItem(TABLE_VIEW_KEY)
    if (saved === 'rival') return 'rival'
    if (saved === 'logs' && logsUrl) return 'logs'
    return 'our'
  } catch {
    return 'our'
  }
}
const tableView = ref(readTableView())
const setTableView = (view) => {
  tableView.value = view
  try {
    localStorage.setItem(TABLE_VIEW_KEY, view)
  } catch {
    // приватный режим / заблокированное хранилище — не страшно
  }
}

// ========== COMPUTED ==========
const showBookedSectionButton = computed(() => {
  return deviceStore.isBookedSectionCollapsed && deviceStore.bookedDevicesCount > 0
})

const currentDeviceWanType = computed(() => {
  if (!selectedDevice.value) return null
  
  const wanType = deviceStore.getDeviceWanType(selectedDevice.value.id)
  
  // Если это объект Dual WAN - возвращаем как есть
  if (wanType && typeof wanType === 'object' && wanType.type === 'dual_wan') {
    return wanType
  }
  
  // Если это строка - возвращаем строку
  if (wanType && typeof wanType === 'string') {
    return wanType
  }
  
  // Если это null или undefined
  return null
})
const ourDevicesTotal = computed(() => deviceStore.devices.filter(d => !isRival(d)).length)
const rivalDevicesTotal = computed(() => deviceStore.devices.filter(d => isRival(d)).length)

// Устройства текущей вкладки, кроме моих (мои — в My Booked Devices)
const viewDevices = computed(() => {
  const wantRival = tableView.value === 'rival'
  return deviceStore.availableDevices.filter(d => isRival(d) === wantRival)
})

// Счётчики в шапке — по всей вкладке, включая мои брони
const viewStats = computed(() => {
  const wantRival = tableView.value === 'rival'
  const all = deviceStore.devices.filter(d => isRival(d) === wantRival)
  return {
    online: all.filter(d => d.statusCode === 200).length,
    offline: all.filter(d => d.statusCode !== 200).length,
    total: all.length
  }
})

const filteredDevices = computed(() => {
  if (!globalFilter.value) return viewDevices.value
  const filter = globalFilter.value.toLowerCase()
  return viewDevices.value.filter(device => 
    device.hwId?.toLowerCase().includes(filter) || 
    device.id?.toString().toLowerCase().includes(filter) || 
    device.shortName?.toLowerCase().includes(filter) ||
    device.type?.toLowerCase().includes(filter)
  )
})

const sortedAndFilteredDevices = computed(() => {
  const devices = [...filteredDevices.value]
  if (!sortField.value) {
    return devices.sort((a, b) => {
      const aIsOnline = Number(a.statusCode) === 200
      const bIsOnline = Number(b.statusCode) === 200
      if (aIsOnline && !bIsOnline) return -1
      if (!aIsOnline && bIsOnline) return 1
      return 0
    })
  }
  return devices.sort((a, b) => {
    let aValue = getNestedValue(a, sortField.value)
    let bValue = getNestedValue(b, sortField.value)
    if (sortField.value === 'statusCode') {
      const aIsOnline = Number(aValue) === 200
      const bIsOnline = Number(bValue) === 200
      if (aIsOnline && !bIsOnline) return -1
      if (!aIsOnline && bIsOnline) return 1
      const aName = a.shortName?.toLowerCase() || ''
      const bName = b.shortName?.toLowerCase() || ''
      if (aName < bName) return -1
      if (aName > bName) return 1
      return 0
    }
    if (typeof aValue === 'string') {
      aValue = aValue.toLowerCase()
      bValue = bValue.toLowerCase()
    }
    let result = 0
    if (aValue < bValue) result = -1
    else if (aValue > bValue) result = 1
    return sortOrder.value === -1 ? -result : result
  })
})

// ========== UTILITY FUNCTIONS ==========
const clearSearch = () => {
  globalFilter.value = ''
}

const getNestedValue = (obj, path) => {
  return path.split('.').reduce((current, key) => {
    return current && current[key] !== undefined ? current[key] : null
  }, obj)
}

const onSort = (event) => {
  sortField.value = event.sortField
  sortOrder.value = event.sortOrder
}

const deviceIcon = (type) => {
  const icons = {
    router: 'bi bi-router',
    AP: 'bi bi-wifi',
    relay: 'bi bi-reception-4',
    switch: 'pi pi-sitemap'
  }
  return icons[type] || 'pi pi-question-circle'
}

const getDeviceAvatarClass = (device) => {
  if (device.statusCode !== 200) return 'offline'
  if (device.type === 'AP') return 'ap'
  return 'online'
}

const getTypeSeverity = (type) => {
  const severityMap = {
    router: 'info',
    AP: 'success',
    switch: 'warning'
  }
  return severityMap[type] || 'secondary'
}

const getDevicePassword = () => {
  // 1. Сначала сохраненный пароль из конфига
  if (props.device.devicePassword) {
    return props.device.password
  }
  // 2. Пароль из бронирования
  if (props.device.booking?.isBooked && 
      props.device.booking?.bookedBy === props.currentUserId &&
      props.device.booking?.accessPassword) {
    return props.device.booking.accessPassword
  }
  // 3. Daily password
  return props.todayPassword
}

// ========== HANDLERS ==========
const handleOperationStarted = (data) => {
  // console.log('📡 Operation started RECEIVED:', data);
  
  if (!data?.deviceId || !data?.operationType) {
    // console.warn('⚠️ Invalid operation started data:', data);
    return;
  }
  
  const device = deviceStore.devices.find(d => d.id === data.deviceId);
  // console.log('📡 Found device for progress modal:', device);
  
  if (device) {
    // console.log('📡 Showing progress modal with:', {
    //   operationType: data.operationType,
    //   device: device,
    //   operationData: data.operationData
    // });
    
    if (progressModal.value) {
      progressModal.value.show(
        data.operationType, 
        device, 
        data.operationData || {}
      );
    } else {
      console.error('❌ progressModal ref is not available');
    }
  } else {
    console.warn(`⚠️ Device with ID ${data.deviceId} not found in store`);
  }
};

const handleModeChanged = (data) => {
  // console.log('📡 Mode changed event:', data);
  // Можно обновить UI если нужно
};

const handleFirmwareUpdated = (data) => {
  // console.log('📡 Firmware updated event received:', data);
  
  if (data.deviceId && data.version) {
    const device = deviceStore.devices.find(d => d.id === data.deviceId);
    if (device) {
      device.firmwareVersion = data.version;
    }
  }
  
  if (data.message) {
    toast.add({
      severity: data.success ? 'success' : 'warn',
      summary: data.success ? 'Firmware Updated' : 'Firmware Check',
      detail: data.message,
      life: 3000
    });
  }
};

const handleBatchFirmwareUpdated = (data) => {
  if (data.successful) {
    data.successful.forEach(item => {
      const device = deviceStore.devices.find(d => d.id === item.deviceId);
      if (device) device.firmwareVersion = item.version;
    });
  }
  
  // ✅ Показываем тост ТОЛЬКО при ручной проверке и если есть ошибки
  if (data.isManual && data.failed && data.failed.length > 0) {
    toast.add({
      severity: 'warn',
      summary: 'Some checks failed',
      detail: `${data.failed.length} device(s) could not be checked`,
      life: 5000
    });
  }
}

// ========== MODAL HANDLERS ==========
const handleOpenModal = (device, modalType) => {
  selectedDevice.value = device
  
  let devicePassword = null
  let passwordSource = 'global'
  
  if (device.booking?.isBooked && 
      device.booking?.bookedBy === deviceStore.currentUserId &&
      device.booking?.accessPassword) {
    devicePassword = device.booking.accessPassword
    passwordSource = 'booking'
  }
  
  nextTick(() => {
    // ✅ Всегда передаем пароль, если он есть
    deviceModal.value?.show(modalType, devicePassword, passwordSource)
  })
}

const handleOpenConsole = async (device) => {
  try {
    if (!device.booking?.isBooked || device.booking?.bookedBy !== deviceStore.currentUserId) {
      toast.add({ 
        severity: 'error', 
        summary: 'Access Denied', 
        detail: 'You can only open console for your booked devices', 
        life: 4000 
      })
      return
    }
    const response = await new Promise((resolve, reject) => {
      socket.emit('device:getConsoleUrl', device.id, (response) => {
        if (response?.success) {
          resolve(response)
        } else {
          reject(new Error(response?.error || 'Failed to get console URL'))
        }
      })
      setTimeout(() => reject(new Error('Request timeout')), 5000)
    })
    const params = `scrollbars=no,resizable=no,status=no,location=no,toolbar=no,menubar=no,width=900,height=600,left=200,top=100`
    const openWindow = window.open(response.url, `console_${device.id}`, params)
    if (!openWindow) {
      throw new Error('Popup blocked. Please allow popups for this site.')
    }

  } catch (error) {
    console.error('Failed to open console:', error)
    toast.add({
      severity: 'error',
      summary: 'Error',
      detail: error.message,
      life: 4000
    })
  }
}

const handleOpenChangeMode = (device) => {
  if (!device.booking?.isBooked || device.booking?.bookedBy !== deviceStore.currentUserId) {
    toast.add({
      severity: 'error',
      summary: 'Access Denied',
      detail: 'You can only change mode for your booked devices',
      life: 4000
    })
    return
  }
  selectedDevice.value = device
  let password = null
  let source = 'global'
  if (device.booking?.isBooked && 
      device.booking?.bookedBy === deviceStore.currentUserId &&
      device.booking?.accessPassword) {
    password = device.booking.accessPassword
    source = 'booking'
  }
  nextTick(() => {
    changeModeModal.value?.show(password, source)
  })
}

const handleMwsSave = async (deviceId, routerId, action, routerPassword = null) => {
  return new Promise((resolve, reject) => {
    const device = deviceStore.devices.find(d => d.id === deviceId)
    if (device && progressModal.value) {
      progressModal.value.show('mwsConnection', device, {
        action: action, 
        routerId: routerId
      })
    }
    
    const mwsData = {
      deviceId,
      routerId, 
      action,
      routerPassword
    }
    
    // console.log('🔗 Sending MWS operation:', mwsData);
    
    socket.emit('device:mwsConnected', mwsData, (response) => {
      if (!response) {
        reject(new Error('No response from server'))
        return
      }
      
      if (response?.status === 'ok') {
        // console.log('✅ MWS operation completed successfully');
        resolve()
      } else {
        // console.error('❌ MWS operation failed:', response.error);
        reject(new Error(response?.error || 'MWS operation failed'))
      }
    })
    
    const timeoutDuration = action === 'disconnect' ? 120000 : 60000;
    
    setTimeout(() => {
      reject(new Error(`Request timeout - device is slow to respond (${timeoutDuration/1000}s)`))
    }, timeoutDuration)
  })
}

const handleWanSave = async (deviceId, wanData) => {
  return new Promise((resolve, reject) => {
    // console.log(`🔧 Configuring WAN for device ${deviceId}:`, wanData);
    
    // Проверяем, является ли это Dual WAN
    const isDualWan = wanData && typeof wanData === 'object' && wanData.type === 'dual_wan'
    
    // Подготавливаем данные для отправки
    let payload = wanData
    
    if (isDualWan) {
      // Для Dual WAN отправляем объект с обоими VLAN
      payload = {
        type: 'dual_wan',
        wan1: wanData.wan1,
        wan2: wanData.wan2
      }
    } else {
      // Для обычного WAN отправляем строку с VLAN ID
      payload = wanData
    }
    
    socket.emit('device:wanTypes:save', deviceId, payload, (response) => {
      if (!response) return reject(new Error('No response from server'))
      
      if (response?.status === 'ok') {
        const device = deviceStore.devices.find(d => d.id === deviceId)
        const deviceName = device?.shortName || device?.hwId || 'Unknown device'
        
        let message = ''
        if (isDualWan) {
          const wan1Type = props.wanTypes.find(w => w.vlanId === wanData.wan1)?.type || wanData.wan1
          const wan2Type = props.wanTypes.find(w => w.vlanId === wanData.wan2)?.type || wanData.wan2
          message = `Dual WAN configured for ${deviceName}: ${wan1Type} + ${wan2Type}`
        } else {
          const wanType = props.wanTypes.find(w => w.vlanId === wanData)?.type || wanData
          const wanStatus = wanData === "4094" ? "WAN port is DOWN" : "WAN port is UP"
          message = `WAN type updated for ${deviceName}: ${wanType} - ${wanStatus}`
        }
        
        // console.log(`✅ WAN configuration completed for ${deviceName}`);
        resolve({ message })
      } else if (response?.status === 'partial') {
        // Один из WAN-свичей недоступен: часть портов применена, таблица
        // уже получила фактическое состояние через device:wanTypeUpdated
        resolve({ message: response.message, partial: true })
      } else {
        reject(new Error(response?.message || 'Save failed'))
      }
    })
    
    // Два WAN-порта (Dual WAN или гашение второго порта, возможно на другом
    // свиче) настраиваются дольше
    const hasSecondPort = isDualWan || !!deviceStore.devices.find(d => d.id === deviceId)?.switchPortWanSecondary
    const timeoutDuration = hasSecondPort ? 60000 : 30000
    setTimeout(() => reject(new Error(`Switch configuration timeout - device may be slow (${timeoutDuration/1000}s)`)), timeoutDuration)
  })
}

// ========== ОБНОВЛЕННЫЙ ОБРАБОТЧИК МОДАЛЬНОГО СОХРАНЕНИЯ ==========
const handleModalSave = (data) => {
  // console.log('💾 Handling modal save with data:', data);
  
  if (!data || typeof data.callback !== 'function') {
    // console.error('❌ Invalid modal save data or missing callback');
    return;
  }
  
  const { value, type, action, routerPassword, mode, callback } = data;
  
  if (type === 'wanTypes') {
    // value может быть строкой (обычный WAN) или объектом (Dual WAN)
    handleWanSave(selectedDevice.value?.id, value)
      .then(({ message, partial }) => {
        callback(true, message, partial ? 'warn' : 'success');
      })
      .catch(error => {
        callback(false, error.message);
      });
  } 
  else if (type === 'mwsApConnection') {
    if (!selectedDevice.value?.id) {
      callback(false, 'Device not selected');
      return;
    }
    
    const mwsData = {
      deviceId: selectedDevice.value.id,
      routerId: value,
      action: action,
      routerPassword: routerPassword
    };
    
    socket.emit('device:mwsConnected', mwsData, (response) => {
      if (response?.status === 'ok') {
        callback(true, `MWS ${action} completed`);
      } else {
        callback(false, response?.error || 'MWS operation failed');
      }
    });
  }
  else if (type === 'mwsConnection') {
    if (!selectedDevice.value?.id) {
      callback(false, 'Device not selected');
      return;
    }
    
    callback(true, `MWS ${action} started`);
  }
}

// ========== LIFECYCLE ==========
onMounted(async () => {
  window.addEventListener('keydown', onBulkKeydown)
  // Загружаем состояние свернутой секции
  deviceStore.loadCollapsedState()
  
  // ✅ ЗАГРУЖАЕМ ВСЕ WAN ТИПЫ ПРИ СТАРТЕ
  try {
    await deviceStore.loadAllWanTypes()
    // console.log('✅ All WAN types loaded successfully')
  } catch (error) {
    console.error('❌ Failed to load WAN types:', error)
  }
  
  // Добавляем слушатели событий
  window.addEventListener('firmware:batchUpdated', handleBatchFirmwareUpdated)
  
  // ✅ Слушатели ТОЛЬКО те, за которые отвечает компонент.
  // booking/batchBooking/wanType/mode/mws статусы обрабатывают Pinia-сторы
  // (useDeviceStore/useModeStore) — раньше здесь были дубли,
  // вызывавшие двойную обработку событий
  socket.on('device:firmwareUpdated', handleFirmwareUpdated)
  socket.on('device:batchFirmwareUpdated', handleBatchFirmwareUpdated)
  

  socket.on('device:operationProgress', (data) => {
    if (progressModal.value && progressModal.value.localDevice?.id === data.deviceId) {
      progressModal.value.updateProgress(data.progress, data.step, data.details);
    }
  });

  socket.on('device:modeChangeProgress', (data) => {
    if (progressModal.value) {
      if (!progressModal.value.visible) {
        setTimeout(() => {
          if (progressModal.value && 
              progressModal.value.visible && 
              progressModal.value.localDevice?.id === data.deviceId) {
            progressModal.value.updateProgress(data.progress, data.step, data.details);
          }
        }, 50);
        return;
      }
      
      if (progressModal.value.visible && 
          progressModal.value.localDevice?.id === data.deviceId) {
        progressModal.value.updateProgress(data.progress, data.step, data.details);
      }
    }
  });
});

onBeforeUnmount(() => {
  // ✅ ОЧИЩАЕМ ВСЕ СЛУШАТЕЛИ
  window.removeEventListener('keydown', onBulkKeydown)
  window.removeEventListener('firmware:batchUpdated', handleBatchFirmwareUpdated)
  socket.off('device:firmwareUpdated', handleFirmwareUpdated)
  socket.off('device:batchFirmwareUpdated', handleBatchFirmwareUpdated)
})


watch(() => deviceStore.availableDevices, (newDevices) => {
  if (newDevices.length > 0) {
    setTimeout(() => {
      sortField.value = 'statusCode'
      sortOrder.value = -1
    }, 500)
  }
}, { deep: true, immediate: true })
</script>

<style scoped>
/* Копирование пароля в таблице Rival Devices */
.copy-password-icon {
  margin-left: 0.35rem;
  cursor: pointer;
  color: var(--primary-color);
  font-size: 0.8rem;
}

/* Вкладка Logs */
.logs-view {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}

.logs-open-link {
  text-decoration: none;
}

.logs-frame {
  width: 100%;
  height: calc(100vh - 220px);
  min-height: 480px;
  border: 1px solid var(--surface-200);
  border-radius: 6px;
  background: var(--surface-0);
}

.devices-count {
  font-size: 0.9rem;
  color: var(--text-color-secondary);
  font-weight: 500;
  background: var(--surface-ground);
  padding: 0.25rem 0.5rem;
  border-radius: 6px;
  border: 1px solid var(--surface-200);
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  column-gap: 0.6rem;
  row-gap: 0.2rem;
  max-width: 100%;
  box-sizing: border-box;
}

.count-item {
  white-space: nowrap;
}
.online-icon {
  color: var(--green-500);
  font-size: 0.5rem;
}

.offline-icon {
  color: var(--red-500);
  font-size: 0.5rem;
}
.total-icon {
  color: var(--blue-500);
}
.devices-management {
  display: flex;
  flex-direction: column;
  gap: 1rem;
  width: 100%;
}
.show-booked-section {
  display: flex;
  justify-content: center;
  padding: 0.75rem;
  background: var(--surface-card);
  border-radius: 12px;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.1);
  margin-bottom: 1rem;
  width: 100%;
  border: 1px solid var(--surface-border);
  transition: all 0.3s ease;
}
.card {
  padding: 0;
  background: var(--surface-card);
  border-radius: 12px;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.1);
  width: 100%;
  overflow: hidden;
  margin-top: 0;
}
.table-header {
  width: 100%;
  padding: 0 !important;
  background: var(--surface-card);
  border-radius: 12px 12px 0 0;
}
.empty-state, .loading-state {
  display: flex;
  justify-content: center;
  padding: 2rem;
  width: 100%;
}
.empty-text {
  color: var(--text-color-secondary);
}
.loading-spinner {
  width: 40px;
  height: 40px;
}
.type-tag {
  font-size: 0.75rem;
  font-weight: 600;
}
@media (max-width: 1200px) {
  .card {
    overflow-x: auto;
  }
}

:deep(.p-datatable .p-datatable-header) {
    background: var(--surface-card) !important;
    padding: 0 !important;
    margin: 0 !important;
    border-bottom: 1px solid var(--surface-border) !important;
}
:deep(.p-column-header-content) {
    justify-content: center !important;
    text-align: center !important;
    width: 100% !important;
}
:deep(.status-column) {
  width: 100px;
  min-width: 100px;
  max-width: 100px;
}

:deep(.device-column) {
  width: 220px; 
  min-width: 220px;
  max-width: 220px;  
}

:deep(.firmware-column) {
  width: 200px;  
  min-width: 200px;
  max-width: 200px;
  text-align: center !important;
}

:deep(.type-column) {
  width: 120px;
  min-width: 120px;
  max-width: 120px;
  text-align: center !important;

}

:deep(.booking-column) {
  width: 160px;
  min-width: 160px;
  max-width: 160px;
  text-align: center !important;

}

:deep(.wan-column) {
  width: 140px;
  min-width: 140px;
  max-width: 140px;
}

:deep(.actions-column) {
  width: 200px;
  min-width: 200px;
  max-width: 200px;
}
:deep(.p-datatable-tbody > tr) {
  transition: background-color 0.2s ease;
  height: 90px;
}
:deep(.p-datatable .p-datatable-thead > tr > th) {
  background: var(--surface-card);
  font-weight: 600;
  color: var(--text-color);
  border-bottom: 1px solid var(--surface-border);
  padding: 0.75rem 1rem;
  font-size: 0.875rem;
  position: sticky;
  top: 0;
  z-index: 10;
}
:deep(.p-datatable) {
  border: none;
}

/* ========== Массовая бронь ========== */
:deep(.p-datatable-tbody > tr.bulk-selectable) {
  cursor: pointer;
}

:deep(.p-datatable-tbody > tr.bulk-selected > td) {
  background: var(--primary-50, #eef2ff) !important;
}

:deep(.p-datatable-tbody > tr.bulk-selected) {
  box-shadow: inset 3px 0 0 var(--primary-color);
}

/* Галочка только показывает состояние — переключает клик по строке */
.bulk-checkbox {
  pointer-events: none;
}

.bulk-booking-bar {
  position: fixed;
  left: 50%;
  bottom: 1.5rem;
  transform: translateX(-50%);
  z-index: 1000;
  display: flex;
  align-items: center;
  gap: 0.75rem;
  padding: 0.6rem 1rem;
  background: var(--surface-0, #fff);
  border: 1px solid var(--surface-300, #dee2e6);
  border-radius: 12px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.15);
  white-space: nowrap;
}

.bulk-booking-bar > .pi {
  color: var(--primary-color);
  font-size: 1.1rem;
}

.bulk-bar-enter-active,
.bulk-bar-leave-active {
  transition: opacity 0.2s, transform 0.2s;
}

.bulk-bar-enter-from,
.bulk-bar-leave-to {
  opacity: 0;
  transform: translate(-50%, 1rem);
}

.bulk-device-list {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
  max-height: 120px;
  overflow-y: auto;
  padding-bottom: 0.5rem;
  border-bottom: 1px solid var(--surface-200);
}
.hw-switch-line {
  line-height: 1;
  margin-top: 0.15rem;
}

.hw-switch-tag {
  font-size: 0.65rem;
  padding: 0.1rem 0.4rem;
  vertical-align: middle;
}
</style>