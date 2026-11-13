<template>
  <div class="chat-messages" ref="messagesContainer">
    <template v-for="(message, index) in messages" :key="index">
      <div v-if="dayLabels[index]" class="day-separator"><span>{{ dayLabels[index] }}</span></div>
      <MessageBubble
        :message="message"
        :current-user-id="currentUserId"
      />
    </template>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, watch, nextTick } from 'vue'
import MessageBubble from './MessageBubble.vue'

const props = defineProps({
  messages: Array,
  currentUserId: String
})

const messagesContainer = ref(null)

// Разделитель с датой перед первым сообщением каждого дня (системные — без даты)
const dayKey = (ts) => {
  const d = new Date(ts)
  return isNaN(d) ? null : d.toDateString()
}
const formatDay = (ts) => {
  const d = new Date(ts)
  const today = new Date()
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1)
  if (d.toDateString() === today.toDateString()) return 'Сегодня'
  if (d.toDateString() === yesterday.toDateString()) return 'Вчера'
  return d.toLocaleDateString('ru-RU', {
    day: 'numeric', month: 'long',
    ...(d.getFullYear() !== today.getFullYear() ? { year: 'numeric' } : {})
  })
}
const dayLabels = computed(() => {
  let prev = null
  return (props.messages || []).map(m => {
    if (!m || m.senderType === 'system' || !m.timestamp) return null
    const key = dayKey(m.timestamp)
    if (!key || key === prev) return null
    prev = key
    return formatDay(m.timestamp)
  })
})

const scrollToBottom = () => {
  if (messagesContainer.value) {
    nextTick(() => {
      messagesContainer.value.scrollTop = messagesContainer.value.scrollHeight
    })
  }
}

// Автоматическая прокрутка при новых сообщениях
watch(() => props.messages, scrollToBottom, { deep: true })

onMounted(() => {
  scrollToBottom()
})
</script>

<style scoped>
.chat-messages {
  flex: 1;
  overflow-y: auto;
  padding: 20px;
  display: flex;
  flex-direction: column;
  gap: 15px;
  background: #f8f9fa;
  -webkit-overflow-scrolling: touch; /* Плавный скролл на iOS */
  overscroll-behavior: contain; /* Предотвращает скролл body */
}

.day-separator {
  display: flex;
  align-items: center;
  gap: 10px;
  color: #718096;
  font-size: 0.75rem;
  font-weight: 600;
}
.day-separator::before,
.day-separator::after {
  content: '';
  flex: 1;
  border-top: 1px solid #e2e8f0;
}
.day-separator span {
  padding: 2px 10px;
  border-radius: 10px;
  background: #edf2f7;
}

/* Стили для скроллбара */
.chat-messages::-webkit-scrollbar {
  width: 6px;
}

.chat-messages::-webkit-scrollbar-track {
  background: #f1f1f1;
  border-radius: 3px;
}

.chat-messages::-webkit-scrollbar-thumb {
  background: #ffc107;
  border-radius: 3px;
}

.chat-messages::-webkit-scrollbar-thumb:hover {
  background: #ffd54f;
}

/* Для Firefox */
.chat-messages {
  scrollbar-width: thin;
  scrollbar-color: #ffc107 #f1f1f1;
}

@media (max-width: 768px) {
  .chat-messages {
    padding: 16px;
    gap: 12px;
  }
}
</style>