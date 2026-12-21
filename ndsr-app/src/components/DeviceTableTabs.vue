<template>
  <div class="table-switch" role="tablist">
    <button
      type="button"
      role="tab"
      class="table-switch-btn common-section-title"
      :class="{ active: modelValue === 'our' }"
      :aria-selected="modelValue === 'our'"
      @click="emit('update:modelValue', 'our')"
    >
      <i class="pi pi-list-check mr-2"></i>
      Our Devices
      <Badge :value="ourTotal" class="ml-2" />
    </button>
    <button
      type="button"
      role="tab"
      class="table-switch-btn common-section-title"
      :class="{ active: modelValue === 'rival' }"
      :aria-selected="modelValue === 'rival'"
      @click="emit('update:modelValue', 'rival')"
    >
      <i class="pi pi-flag mr-2"></i>
      Rival Devices
      <Badge :value="rivalTotal" class="ml-2" />
    </button>
    <button
      v-if="showLogs"
      type="button"
      role="tab"
      class="table-switch-btn common-section-title"
      :class="{ active: modelValue === 'logs' }"
      :aria-selected="modelValue === 'logs'"
      @click="emit('update:modelValue', 'logs')"
    >
      <i class="pi pi-file mr-2"></i>
      Logs
    </button>
  </div>
</template>

<script setup>
// Вкладки над таблицей устройств: Our Devices / Rival Devices / Logs.
// Logs — только если задан VITE_LOGS_URL (сейчас только на 196).
import Badge from 'primevue/badge'

defineProps({
  modelValue: { type: String, required: true },
  ourTotal: { type: Number, default: 0 },
  rivalTotal: { type: Number, default: 0 },
  showLogs: { type: Boolean, default: false }
})
const emit = defineEmits(['update:modelValue'])
</script>

<style scoped>
.table-switch {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
}

.table-switch-btn {
  background: none;
  border: none;
  border-bottom: 2px solid transparent;
  padding: 0.25rem 0.5rem;
  cursor: pointer;
  font-family: inherit;
  opacity: 0.55;
  transition: opacity 0.15s, border-color 0.15s;
}

.table-switch-btn:hover {
  opacity: 0.85;
}

.table-switch-btn.active {
  opacity: 1;
  border-bottom-color: var(--primary-color);
}

.table-switch-btn:focus-visible {
  outline: 2px solid var(--primary-color);
  outline-offset: 2px;
}
</style>
