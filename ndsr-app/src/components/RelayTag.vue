<template>
  <!-- Relay (LTE-мост): тег режима; офлайн — пояснение, что веб через портал
       в этом режиме недоступен (контейнер остановлен, пока relay — WAN роутера) -->
  <div class="relay-tag-line">
    <Tag value="Relay · LTE bridge" icon="bi bi-reception-4" severity="info" class="relay-tag"
      v-tooltip="RELAY_HINT" />
  </div>
  <!-- Строкой по центру, как остальные строки ячейки; тултип — на иконке -->
  <div v-if="offline" class="relay-offline">
    <i class="pi pi-info-circle" v-tooltip.top="RELAY_OFFLINE_HINT"></i>
    Web UI via portal is not available in relay mode
  </div>
</template>

<script setup>
import Tag from 'primevue/tag'
import { RELAY_HINT, RELAY_OFFLINE_HINT } from '@/utils/deviceFlags'

defineProps({ offline: { type: Boolean, default: false } })
</script>

<style scoped>
.relay-tag-line {
  margin: 2px 0;
}

.relay-tag {
  font-size: 0.7rem;
  padding: 0.1rem 0.45rem;
}

.relay-offline {
  margin: 2px auto;
  padding: 0 0.5rem;
  font-size: 0.75rem;
  line-height: 1.3;
  color: var(--text-color-secondary);
  text-align: center;
  white-space: normal;
}

.relay-offline .pi {
  font-size: 0.75rem;
  margin-right: 0.25rem;
  vertical-align: -1px;
  cursor: help;
}
</style>
