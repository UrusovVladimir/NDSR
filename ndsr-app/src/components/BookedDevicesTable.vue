<template>
    <div class="booked-devices-section" v-if="hasBookedDevices" :key="`booked-section-${deviceActionsStore.powerStatusVersion}`">
        <div class="common-section-header">
            <div class="header-left">
                <h3 class="common-section-title">
                    <i class="pi pi-bookmark mr-2"></i>
                    My Booked Devices
                    <Badge :value="deviceStore.bookedDevicesCount" class="ml-2" />
                </h3>
            </div>
            
            <div class="header-right">
                <!-- Массовые перезагрузка / сброс / снятие брони выбранных (чекбоксы в таблице) -->
                <template v-if="bulkSelectedDevices.length">
                    <span class="bulk-ops-count">Selected: <strong>{{ bulkSelectedDevices.length }}</strong></span>
                    <Button
                        v-if="bulkPowerDevices.length"
                        icon="pi pi-power-off"
                        :label="`Reboot (${bulkPowerDevices.length})`"
                        class="p-button-outlined p-button-warning p-button-sm"
                        @click="openBulkOp('reboot')"
                        v-tooltip.bottom="'Reboot the selected devices'"
                    />
                    <Button
                        v-if="bulkPowerDevices.length"
                        icon="pi pi-refresh"
                        :label="`Reset (${bulkPowerDevices.length})`"
                        class="p-button-outlined p-button-danger p-button-sm"
                        @click="openBulkOp('reset')"
                        v-tooltip.bottom="'Factory reset the selected devices'"
                    />
                    <Button
                        icon="pi pi-sign-out"
                        :label="`Release (${bulkSelectedDevices.length})`"
                        class="p-button-outlined p-button-secondary p-button-sm"
                        @click="openBulkOp('release')"
                        v-tooltip.bottom="'Release the bookings of the selected devices'"
                    />
                    <Button
                        icon="pi pi-times"
                        class="p-button-text p-button-sm"
                        @click="clearBulkOps"
                        v-tooltip.bottom="'Clear selection'"
                    />
                </template>
                <span class="common-devices-count">
                    {{ deviceStore.bookedDevicesCount }} device{{ deviceStore.bookedDevicesCount !== 1 ? 's' : '' }}
                </span>
                
                <!-- При выборе устройств — только действия над выбранными -->
                <Button 
                    v-if="deviceStore.bookedDevicesCount > 1 && !bulkSelectedDevices.length"
                    icon="pi pi-trash" 
                    label="Release All"
                    class="p-button-outlined p-button-danger p-button-sm release-all-btn"
                    @click="showReleaseAllConfirm"
                    v-tooltip.bottom="'Release all booked devices'"
                    :loading="releasingAllDevices"
                    :disabled="releasingAllDevices"
                />
                <Button 
                    v-if="deviceStore.bookedDevicesCount > 1 && !bulkSelectedDevices.length"
                    icon="pi pi-refresh" 
                    label="FW Check All"
                    class="p-button-outlined p-button-sm"
                    @click="manualCheckAllFirmwares"
                    v-tooltip.bottom="'Check firmware for all devices'"
                    :loading="isCheckingAllFirmwares"
                />
                <Button 
                    icon="pi pi-eye-slash" 
                    class="p-button-text p-button-sm close-btn"
                    @click="collapseSection"
                    v-tooltip.bottom="'Hide my booked devices'"
                />
            </div>
        </div>
        
        <!-- Схемы «LAN роутера как WAN» (кто чей WAN, подсети, разборка) -->
        <LanWanChains />

        <!-- Долгое нажатие на строку (телефон / планшет) — то же меню, что правый клик -->
        <div class="booked-table-touch"
            @touchstart.passive="onRowTouchStart"
            @touchmove.passive="cancelRowLongPress"
            @touchend="onRowTouchEnd"
            @touchcancel="cancelRowLongPress"
        >
        <DataTable
            :key="`booked-table-${tableKey}-${deviceActionsStore.powerStatusVersion}`"
            :value="deviceStore.bookedDevices"
            :loading="loading"
            data-key="id"
            :paginator="deviceStore.bookedDevicesCount > 6"
            :rows="5"
            paginator-template="FirstPageLink PrevPageLink PageLinks NextPageLink LastPageLink"
            removable-sort
            responsive-layout="scroll"
            class="booked-devices-table"
            :row-class="bookedRowClass"
            @row-click="onRowClick"
            @row-contextmenu="onRowContextMenu"
        >
            <Column style="width: 2.5rem; padding-right: 0;">
                <template #header>
                    <Checkbox
                        :model-value="allBulkSelected"
                        :binary="true"
                        :disabled="!bulkSelectableDevices.length"
                        v-tooltip.bottom="'Select all for bulk reboot / reset / release'"
                        @update:model-value="toggleAllBulkOps"
                    />
                </template>
                <template #body="{ data }">
                    <Checkbox
                        v-if="isBulkOpSelectable(data)"
                        :model-value="bulkOpSelected.has(String(data.id))"
                        :binary="true"
                        @update:model-value="toggleBulkOp(data)"
                    />
                </template>
            </Column>

            <Column field="statusCode" header="Status" style="min-width: 70px; max-width: 85px;">
                <template #body="{ data }">
                    <StatusIndicator :status="data.statusCode" :type="data.type" />
                </template>
            </Column>
            
            <Column field="hwId" header="Device" style="min-width: 180px;">
                <template #body="{ data }">
                    <div class="common-device-info-container" :class="{ 'quick-actions-trigger': isCompactScreen }" :data-device-id="data.id" @click="onDeviceCellClick($event, data)">
                        <div class="common-device-avatar" :class="getDeviceAvatarClass(data)">
                            <i :class="deviceIcon(data.type)" class="common-device-icon"></i>
                        </div>
                        <div class="common-device-info">
                            <div class="common-device-name">{{ data.shortName }}
                                <Tag v-if="isRival(data)" value="Rival" severity="warning" class="rival-tag"
                                    v-tooltip="'Rival device: only VNC and web interface are available'" />
                            </div>
                            <!-- Отдельной строкой: строка имени nowrap + overflow hidden обрезала тег -->
                            <div v-if="isApSwitchOn(data)" class="hw-switch-line">
                                <Tag :value="hwSwitchTag(data).value" icon="pi pi-lock" :severity="hwSwitchTag(data).severity" class="rival-tag"
                                    v-tooltip="hwSwitchTag(data).tooltip" />
                            </div>
                            <div class="common-device-hwid">{{ data.hwId }}
                                <i class="pi pi-info-circle details-inline" 
                                @click.stop="showDeviceDetails(data)"
                                v-tooltip="'View device details'"></i>
                            </div>
                            
                            <RelayTag v-if="isRelay(data)" :offline="data.statusCode !== 200" />
                            <div v-if="isRelay(data)" class="common-device-hwid">
                                Current Mode: <b>Relay</b>
                            </div>
                            <div v-else-if="!isRival(data)" class="common-device-hwid">
                                Current Mode: <b>{{ getDisplayMode(data.id) }}</b>
                                <i class="pi pi-refresh details-inline" 
                                @click.stop="refreshDeviceMode(data.id)"
                                v-tooltip="'Refresh mode info'"></i>
                            </div>
                            
                            <!-- Конкурент: пароль только из конфига, без редактирования -->
                            <div v-if="isRival(data)" class="common-device-hwid">
                                Device Password: <b>{{ data.devicePassword || '—' }}</b>
                                <i v-if="data.devicePassword"
                                class="pi pi-copy details-inline"
                                @click.stop="copyToClipboard(data.devicePassword, 'Device Password')"
                                v-tooltip="'Copy access password'"></i>
                            </div>
                            <div v-else class="common-device-hwid">
                                Device Password: <b>{{ getDeviceDisplayPassword(data) }}</b>
                                <i v-if="canCopyDevicePassword(data)" 
                                class="pi pi-copy details-inline" 
                                @click.stop="copyToClipboard(getDeviceDisplayPassword(data), 'Device Password')"
                                v-tooltip="'Copy access password'"></i>
                                <i v-else-if="data.booking?.passwordInvalidated"
                                class="pi pi-exclamation-triangle details-inline password-unknown-icon"
                                v-tooltip="'Password unknown (factory reset or forgotten) — set a new one via Skip Wizard, or enter the current one with the pencil'"></i>
                                <i v-if="isCurrentUserBooking(data)"
                                class="pi pi-pencil details-inline"
                                @click.stop="openChangePasswordDialog(data)"
                                v-tooltip="'Change saved password (if it was changed on the device)'"></i>
                            </div>
                            
                            <div v-if="data.routerLanIp && !isRival(data)" class="common-device-hwid">
                                Router LAN IP: <b>{{ data.routerLanIp }}</b>
                                <i class="pi pi-pencil details-inline" @click.stop="openRouterIpDialog(data)"
                                   v-tooltip="'Set in the portal (the container uses it instead of DHCP). Click to change or return to auto'"></i>
                            </div>
                            <div v-if="data.stpOff && !isRival(data)" class="common-device-hwid">
                                Switch port STP: <b>off</b>
                                <i class="pi pi-pencil details-inline" @click.stop="openStpDialog(data)"
                                   v-tooltip="'STP is disabled on the device LAN switch port. Click to turn it back on'"></i>
                            </div>

                            <div v-for="vm in vmStore.vmsForDevice(data.id)" :key="vm.id" class="common-device-hwid">
                                VM: <b>{{ vm.name }}</b>
                                <span v-if="vm.attachment.ipPending"> (getting IP…)</span>
                                <span v-else-if="vm.attachment.ip"> ({{ vm.attachment.ip }})</span>
                                <i class="pi pi-external-link details-inline" @click.stop="openVmDialog(data)"
                                    v-tooltip="'RDP access'"></i>
                            </div>

                            <div v-if="shouldShowConnectionInfo(data.id)" class="common-device-hwid">
                                Connected to: <b>{{ getConnectedRouterInfo(data.id) }}</b>
                            </div>
                            
                            <div v-if="data.rebootPort" class="common-device-hwid">
                                Power Port Status: 
                                <span :class="getPowerStatusClass(data.id)">
                                    <i :class="getPowerStatusIcon(data.id)" class="mr-1"></i>
                                    {{ getPowerStatusText(data.id) }}
                                </span>
                            </div>
                        </div>
                    </div>
                </template>
            </Column>

            <Column field="firmwareVersion" header="Firmware" bodyClass="firmware-column" style="min-width: 180px; max-width: 230px;">
                <template #body="{ data }">
                    <FirmwareVersion 
                        :device="data"
                        :current-user-id="deviceStore.currentUserId"
                        :today-password="todayPassword"
                        :key="`fw-${data.id}-${data.firmwareVersion || 'unknown'}-${data.statusCode}`"
                        @firmware-updated="handleFirmwareUpdated"
                    />
                </template>
            </Column>
            
            <Column header="WAN" style="min-width: 100px; max-width: 140px;">
                <template #body="{ data }">
                    <div v-if="isRival(data)" class="na-cell">
                        <Tag value="N/A" severity="secondary" />
                    </div>
                    <WanTypeDisplay 
                        v-else
                        :device="data" 
                        :wan-types="wanTypes"
                        :current-user-id="deviceStore.currentUserId"
                        @open-modal="handleOpenWanModal"
                    />
                </template>
            </Column>
            
            <Column header="Time Left" style="min-width: 130px; max-width: 180px;">
                <template #body="{ data }">
                    <div class="time-left-container">
                        <Chip 
                            v-if="isCurrentUserBooking(data)"
                            :label="formatTime(getRemainingTime(data))"
                            icon="pi pi-clock"
                            class="time-chip badge-style"
                            :class="getTimeSeverityClass(getRemainingTime(data))"
                        />
                        <div v-else class="text-color-secondary">
                            No time data
                        </div>
                        <Button 
                            icon="pi pi-plus-circle" 
                            class="p-button-sm p-button-outlined p-button-success p-button-rounded extend-btn"
                            @click="showExtendModal(data)"
                            v-tooltip.bottom="'Extend booking'"
                        />
                    </div>
                </template>
            </Column>
            
            <Column style="min-width: 250px;">
                <template #header>
                    <span v-tooltip.bottom="'Right-click a device row for power, VNC, mode, MWS, network and test VMs (Shift + right-click — browser menu)'">
                        Actions <i class="pi pi-info-circle actions-hint-icon"></i>
                    </span>
                </template>
                <template #body="{ data }">
                    <div class="actions-container">
                        <!-- В строке — частые: консоль, сброс, веб, Skip Wizard, снятие брони; остальное —
                             в «More ▾» (actionsMenuItems). Конкурент: веб, снятие брони, More (VNC, VM) -->
                        <Button
                            v-if="!isRival(data)"
                            v-tooltip.bottom="consoleStore.isConsoleOpen(data.id) ? 'Focus Console' : 'Open Console'"
                            :icon="consoleStore.isConsoleOpen(data.id) ? 'bi bi-terminal-fill' : 'bi bi-terminal'"
                            class="p-button-sm p-button-outlined p-button-secondary p-button-rounded action-btn"
                            @click="handleConsoleClick(data)"
                            :disabled="!canOpenConsole(data)"
                            :class="{ 'console-open': consoleStore.isConsoleOpen(data.id) }"
                        />

                        <!-- Сброс; у подключённого экстендера — Restore Switch & Reset (снять
                             с контроллера, вернуть порт свича, сбросить) -->
                        <Button
                            v-if="!isRival(data) && isExtenderConnected(data)"
                            v-tooltip.bottom="'Restore switch port & factory reset'"
                            icon="pi pi-undo"
                            class="p-button-sm p-button-outlined p-button-danger p-button-rounded action-btn"
                            :disabled="!canResetConfig(data) || isAnyOperationOnThisDevice(data)"
                            @click="openRestoreSwitch(data)"
                        />
                        <Button
                            v-else-if="!isRival(data)"
                            v-tooltip.bottom="isResetting(data) ? 'Resetting...' : 'Reset Configuration'"
                            :icon="isResetting(data) ? 'pi pi-spinner pi-spin' : 'pi pi-refresh'"
                            class="p-button-sm p-button-outlined p-button-danger p-button-rounded action-btn"
                            :disabled="!canResetConfig(data) || isAnyOperationOnThisDevice(data)" 
                            @click="showResetConfirm(data)"
                        />

                        <Button
                            v-if="data.URL"
                            v-tooltip.bottom="'Open Device Interface'"
                            icon="bi bi-layout-sidebar"
                            class="p-button-sm p-button-outlined p-button-primary p-button-rounded action-btn"
                            @click="openDeviceInterface(data)"
                        />

                        <!-- Подключённый экстендер: проверка проброса (поиск по MAC, правила,
                             доступность). Пульсирует, если устройство не отвечает дольше 90 с -->
                        <Button
                            v-if="!isRival(data) && isExtenderConnected(data)"
                            v-tooltip.bottom="isForwardAlert(data) ? 'Not reachable — check port forwarding / availability' : 'Check port forwarding'"
                            :icon="forwardChecking.has(String(data.id)) ? 'pi pi-spinner pi-spin' : 'pi pi-search'"
                            class="p-button-sm p-button-outlined p-button-help p-button-rounded action-btn"
                            :class="{ 'forward-alert': isForwardAlert(data) }"
                            :disabled="forwardChecking.has(String(data.id)) || isAnyOperationOnThisDevice(data)"
                            @click="runForwardCheck(data)"
                        />

                        <!-- Skip Wizard — частая операция, поэтому в строке, а не в More.
                             Relay тоже: команды общие (EULA, easyconfig, пароль admin) -->
                        <Button
                            v-if="(data.type === 'router' || isRelay(data)) && !isRival(data)"
                            v-tooltip.bottom="isInitializing(data) ? 'Initializing…' : 'Skip Wizard (set password)'"
                            :icon="isInitializing(data) ? 'pi pi-spinner pi-spin' : 'bi bi-magic'"
                            class="p-button-sm p-button-outlined p-button-warning p-button-rounded action-btn"
                            :disabled="!canInitialize(data) || isAnyOperationOnThisDevice(data)"
                            @click="handleInitialization(data)"
                        />

                        <Button 
                            :icon="releasingDeviceId === data.id ? 'pi pi-spinner pi-spin' : 'pi pi-trash'"
                            class="p-button-outlined p-button-danger p-button-sm p-button-rounded action-btn release-btn"
                            @click="showReleaseConfirm(data)"
                            v-tooltip.bottom="releasingDeviceId === data.id ? 'Releasing...' : 'Release device'"
                            :disabled="!isCurrentUserBooking(data) || releasingDeviceId === data.id"
                        />

                        <!-- Остальные действия — правой кнопкой по строке (rowContextMenu).
                             Без мыши (сенсорный экран) правого клика нет — там «⋯» -->
                        <Button
                            icon="pi pi-ellipsis-h"
                            class="p-button-sm p-button-outlined p-button-secondary p-button-rounded action-btn more-touch-btn"
                            v-tooltip.bottom="'More actions'"
                            aria-haspopup="true"
                            @click="openActionsMenu($event, data)"
                        />
                        <Button v-if="vmStore.vmsForDevice(data.id).length"
                            :label="String(vmStore.vmsForDevice(data.id).length)"
                            icon="bi bi-pc-display"
                            class="p-button-sm p-button-outlined p-button-rounded vm-count-btn"
                            v-tooltip.bottom="'Test VMs attached'"
                            @click="openVmDialog(data)" />
                    </div>    
                </template>
            </Column>
            
            <template #empty>
                <div class="empty-state">
                    <span class="empty-text">No booked devices</span>
                </div>
            </template>
        </DataTable>
        </div>

        <VmAttachDialog v-model:visible="showVmDialog" :device="vmDialogDevice" />

        <!-- Меню «⋯» в Actions: редкие действия по группам -->
        <Menu ref="actionsMenu" :model="actionsMenuItems" :popup="true" class="actions-more-menu" />
        <!-- Те же действия — правой кнопкой по строке устройства -->
        <ContextMenu ref="rowContextMenu" :model="contextMenuItems" class="actions-more-menu row-context-menu"
            @hide="contextMenuOpen = false" />

        <!-- Floating Quick Actions Menu -->
        <OverlayPanel ref="quickActionsPanel" :showCloseIcon="true" :dismissable="true" class="quick-actions-panel">
            <div class="quick-actions-container" v-if="quickActionDevice">
                <div class="quick-actions-header">
                    <div class="flex align-items-center gap-2">
                        <i :class="deviceIcon(quickActionDevice.type)" style="font-size: 1.2rem;"></i>
                        <div>
                            <div class="font-bold">{{ quickActionDevice.shortName }}</div>
                            <small class="text-color-secondary">{{ quickActionDevice.hwId }}</small>
                        </div>
                    </div>
                    <Tag 
                        :value="quickActionDevice.statusCode === 200 ? 'Online' : 'Offline'"
                        :severity="quickActionDevice.statusCode === 200 ? 'success' : 'danger'"
                    />
                </div>
                
                <div class="quick-actions-grid">
                    <Button
                        v-if="!isRival(quickActionDevice)"
                        :label="consoleStore.isConsoleOpen(quickActionDevice.id) ? 'Console' : 'Open Console'"
                        :icon="consoleStore.isConsoleOpen(quickActionDevice.id) ? 'bi bi-terminal-fill' : 'bi bi-terminal'"
                        class="p-button-sm p-button-outlined p-button-secondary quick-action-btn"
                        @click="executeQuickAction('console')"
                        :disabled="!canOpenConsole(quickActionDevice)"
                        :class="{ 'console-open': consoleStore.isConsoleOpen(quickActionDevice.id) }"
                    />
                    
                    <Button
                        v-if="quickActionDevice.rebootPort && !isRival(quickActionDevice)"
                        label="Power"
                        icon="pi pi-power-off"
                        class="p-button-sm p-button-outlined p-button-warning quick-action-btn"
                        @click="executeQuickAction('power')"
                        :disabled="!canPowerManage(quickActionDevice) || isAnyOperationOnThisDevice(quickActionDevice)"
                    />
                    
                    <Button
                        v-if="!isRival(quickActionDevice) && !isExtenderConnected(quickActionDevice)"
                        :label="isResetting(quickActionDevice) ? 'Resetting...' : 'Reset Config'"
                        :icon="isResetting(quickActionDevice) ? 'pi pi-spinner pi-spin' : 'pi pi-refresh'"
                        class="p-button-sm p-button-outlined p-button-danger quick-action-btn"
                        :disabled="!canResetConfig(quickActionDevice) || isAnyOperationOnThisDevice(quickActionDevice)" 
                        @click="executeQuickAction('reset')"
                    />
                    
                    <Button
                        v-if="!isRival(quickActionDevice) && (isExtenderConnected(quickActionDevice) || isInExtenderMode(quickActionDevice))"
                        label="Restore Switch & Reset"
                        icon="pi pi-undo"
                        class="p-button-sm p-button-outlined p-button-danger quick-action-btn"
                        :disabled="!canResetConfig(quickActionDevice) || isAnyOperationOnThisDevice(quickActionDevice)"
                        @click="executeQuickAction('restoreSwitch')"
                    />

                    <Button
                        v-if="canMwsConnectType(quickActionDevice) && !isRival(quickActionDevice)"
                        label="MWS Connect"
                        icon="pi pi-wifi"
                        class="p-button-sm p-button-outlined p-button-success quick-action-btn"
                        @click="executeQuickAction('mwsConnection')"
                        :disabled="!canMwsConnect(quickActionDevice)"
                    />
                    
                    <Button
                        v-if="!isRival(quickActionDevice) && quickActionDevice.type === 'router'"
                        label="WAN Settings"
                        icon="pi pi-globe"
                        class="p-button-sm p-button-outlined p-button-info quick-action-btn"
                        @click="executeQuickAction('wanSettings')"
                    />

                    <Button
                        v-if="!isRival(quickActionDevice) && isExtenderConnected(quickActionDevice)"
                        label="Check Forwarding"
                        :icon="forwardChecking.has(String(quickActionDevice.id)) ? 'pi pi-spinner pi-spin' : 'pi pi-search'"
                        class="p-button-sm p-button-outlined p-button-help quick-action-btn"
                        :disabled="forwardChecking.has(String(quickActionDevice.id)) || isAnyOperationOnThisDevice(quickActionDevice)"
                        @click="executeQuickAction('checkForward')"
                    />

                    <Button
                        v-if="!isRival(quickActionDevice) && !isRelay(quickActionDevice)"
                        label="Router LAN IP"
                        icon="pi pi-sitemap"
                        class="p-button-sm p-button-outlined p-button-secondary quick-action-btn"
                        :disabled="!isCurrentUserBooking(quickActionDevice)"
                        @click="executeQuickAction('routerLanIp')"
                    />
                    
                    <Button
                        v-if="quickActionDevice.type === 'router' && quickActionDevice.hwType !== 'HardwareAP' && !isApSwitchOn(quickActionDevice) && !isRival(quickActionDevice)"
                        label="Change Mode"
                        icon="pi pi-wrench"
                        class="p-button-sm p-button-outlined p-button-info quick-action-btn"
                        @click="executeQuickAction('changeMode')"
                        :disabled="!canChangeMode(quickActionDevice)"
                    />
                    
                    <Button
                        v-if="quickActionDevice.dslPort && !isRival(quickActionDevice)"
                        :label="isResettingDsl(quickActionDevice) ? 'DSL...' : 'Reset DSL'"
                        :icon="isResettingDsl(quickActionDevice) ? 'pi pi-spinner pi-spin' : 'pi pi-phone'"
                        class="p-button-sm p-button-outlined p-button-help quick-action-btn"
                        :disabled="!canResetDsl(quickActionDevice) || isAnyOperationOnThisDevice(quickActionDevice)"
                        @click="executeQuickAction('dslReset')"
                    />
                    
                    <Button
                        v-if="(quickActionDevice.type === 'router' || isRival(quickActionDevice)) && quickActionDevice.vncUrl"
                        label="LAN VNC"
                        icon="pi pi-desktop"
                        class="p-button-sm p-button-outlined p-button-secondary quick-action-btn"
                        @click="executeQuickAction('vnc')"
                        :disabled="!canOpenVnc(quickActionDevice)"
                    />
                    
                    <Button
                        v-if="quickActionDevice.URL"
                        label="Interface"
                        icon="bi bi-layout-sidebar"
                        class="p-button-sm p-button-outlined p-button-primary quick-action-btn"
                        :disabled="!canOpenInterface(quickActionDevice)"
                        @click="executeQuickAction('openInterface')"
                    />
                    
                    <Button
                        v-if="(quickActionDevice.type === 'router' || isRelay(quickActionDevice)) && !isRival(quickActionDevice)"
                        :label="isInitializing(quickActionDevice) ? 'Init...' : 'Skip Wizard'"
                        :icon="isInitializing(quickActionDevice) ? 'pi pi-spinner pi-spin' : 'bi bi-magic'"
                        class="p-button-sm p-button-outlined p-button-warning quick-action-btn"
                        :disabled="!canInitialize(quickActionDevice) || isAnyOperationOnThisDevice(quickActionDevice)" 
                        @click="executeQuickAction('initialize')"
                    />
                    
                    <!-- Тестовые VM — как бирюзовая кнопка в Actions (и у конкурентов) -->
                    <Button
                        v-if="vmStore.vms.length"
                        :label="vmStore.vmsForDevice(quickActionDevice.id).length ? `VMs (${vmStore.vmsForDevice(quickActionDevice.id).length})` : 'VMs'"
                        icon="bi bi-pc-display"
                        class="p-button-sm p-button-outlined quick-action-btn vm-action-btn"
                        @click="executeQuickAction('vms')"
                    />

                    <Button
                        label="Details"
                        icon="pi pi-info-circle"
                        class="p-button-sm p-button-outlined quick-action-btn"
                        @click="executeQuickAction('details')"
                    />
                    
                    <Button
                        label="Extend"
                        icon="pi pi-plus-circle"
                        class="p-button-sm p-button-outlined p-button-success quick-action-btn"
                        @click="executeQuickAction('extend')"
                        :disabled="!isCurrentUserBooking(quickActionDevice)"
                    />
                    
                    <Button
                        :label="releasingDeviceId === quickActionDevice.id ? 'Releasing...' : 'Release'"
                        :icon="releasingDeviceId === quickActionDevice.id ? 'pi pi-spinner pi-spin' : 'pi pi-trash'"
                        class="p-button-sm p-button-danger quick-action-btn release-quick-btn"
                        @click="executeQuickAction('release')"
                        :disabled="!isCurrentUserBooking(quickActionDevice) || releasingDeviceId === quickActionDevice.id"
                        :loading="releasingDeviceId === quickActionDevice.id"
                    />
                </div>
            </div>
        </OverlayPanel>

        <!-- Диалог подтверждения освобождения устройства -->
        <Dialog 
            v-model:visible="showReleaseConfirmDialog" 
            modal 
            :blockScroll="false"
            header="Release Device"
            :style="{ width: '400px', maxWidth: '90vw' }"
            class="responsive-dialog"
        >
            <div class="confirmation-content">
                <i class="pi pi-exclamation-triangle mr-3" style="font-size: 2rem; color: #e74c3c;" />
                <div>
                    <span>Are you sure you want to release this device?</span>
                    <p v-if="releaseChain.length" class="text-orange-600 mt-2 mb-0">
                        <i class="pi pi-sitemap mr-1"></i>
                        It is part of a WAN chain ({{ releaseChain.join(', ') }}) — the whole chain is
                        dismantled first: WAN ports off, changed LAN subnets restored.
                    </p>
                </div>
            </div>
            <template #footer>
                <div class="dialog-footer">
                    <Button 
                        label="No" 
                        icon="pi pi-times" 
                        class="p-button-text" 
                        @click="showReleaseConfirmDialog = false"
                    />
                    <Button 
                        label="Yes" 
                        icon="pi pi-check" 
                        class="p-button-danger" 
                        @click="confirmRelease"
                    />
                </div>
            </template>
        </Dialog>

        <!-- Диалог продления бронирования -->
        <Dialog 
            v-model:visible="showExtendDialog" 
            modal 
            :blockScroll="false"
            header="Extend Booking"
            :style="{ width: '400px', maxWidth: '90vw' }"
            class="responsive-dialog"
        >
            <div class="extend-content">
                <div class="current-time mb-3">
                    <strong>Current booking ends:</strong>
                    <div class="end-time">{{ formatEndTime(selectedDevice?.booking?.expiresAt) }}</div>
                </div>
                <div class="extend-options">
                    <h4 class="mb-2">Extend by:</h4>
                    <div class="option-buttons">
                        <Button 
                            v-for="option in extendOptions" 
                            :key="option.value"
                            :label="option.label" 
                            class="p-button-outlined mb-2"
                            @click="selectExtendDuration(option.value)"
                            :class="{ 'p-button-success': selectedDuration === option.value }"
                        />
                    </div>
                    <div class="custom-duration mt-3">
                        <label for="customDuration" class="block text-sm font-medium mb-2">
                            Or enter custom duration (1 day = 1440 minutes):
                        </label>
                        <InputNumber 
                            id="customDuration"
                            v-model="customDuration" 
                            :min="1" 
                            :max="10080"
                            placeholder="Enter minutes"
                            class="w-full"
                        />
                        <Button 
                            label="Apply Custom Duration" 
                            class="p-button-outlined p-button-secondary w-full mt-2"
                            @click="applyCustomDuration"
                            :disabled="!customDuration || customDuration < 1"
                        />
                    </div>
                </div>
            </div>
            <template #footer>
                <div class="dialog-footer">
                    <Button 
                        label="Cancel" 
                        icon="pi pi-times" 
                        class="p-button-text" 
                        @click="showExtendDialog = false"
                    />
                    <!-- Сразу +сутки, без выбора длительности -->
                    <Button 
                        label="24 hours" 
                        icon="pi pi-forward" 
                        class="p-button-outlined p-button-success" 
                        v-tooltip.top="'Extend by 24 hours right away'"
                        @click="extendBooking(selectedDevice.id, 86400)"
                        :disabled="!selectedDevice || isExtending"
                    />
                    <Button 
                        label="Extend Booking" 
                        icon="pi pi-plus" 
                        class="p-button-success" 
                        @click="confirmExtendBooking"
                        :disabled="!selectedDuration"
                        :loading="isExtending"
                    />
                </div>
            </template>
        </Dialog>

        <!-- Диалог подтверждения сброса конфигурации -->
        <Dialog 
            v-model:visible="showResetConfirmDialog" 
            modal 
            :blockScroll="false"
            header="Reset Configuration"
            :style="{ width: '450px', maxWidth: '90vw' }"
            class="responsive-dialog"
        >
            <div class="confirmation-content">
                <i class="pi pi-exclamation-triangle mr-3" style="font-size: 2rem; color: #e74c3c;" />
                <div>
                    <h4 class="mb-2">Reset device configuration?</h4>
                    <p class="text-color-secondary mb-0">
                        This will erase all settings and restore factory defaults for 
                        <strong>{{ selectedDevice?.hwId }}</strong>. This action cannot be undone.
                    </p>
                </div>
            </div>
            <template #footer>
                <div class="dialog-footer">
                    <Button 
                        label="Cancel" 
                        icon="pi pi-times" 
                        class="p-button-text" 
                        @click="showResetConfirmDialog = false"
                    />
                    <Button 
                        label="Reset Configuration" 
                        icon="pi pi-refresh" 
                        class="p-button-danger" 
                        @click="confirmReset"
                    />
                </div>
            </template>
        </Dialog>

        <!-- Откат порта свича к выбранному роутеру + заводской сброс -->
        <Dialog
            v-model:visible="showRestoreSwitchDialog"
            modal
            :blockScroll="false"
            header="Restore Switch & Factory Reset"
            :style="{ width: '500px', maxWidth: '92vw' }"
            class="responsive-dialog"
        >
            <div class="confirmation-content">
                <i class="pi pi-undo mr-3" style="font-size: 2rem; color: #e74c3c;" />
                <div class="restore-switch-body">
                    <p class="mb-2">
                        For <strong>{{ restoreDevice?.hwId }}</strong> converted to extender: the switch port
                        returns to the device's own VLAN and is removed from the router's VLAN, port forwarding
                        via the router is removed, then the device is <strong>factory reset</strong>.
                    </p>
                    <label class="block text-sm font-semibold mb-1" for="restore-router">Router it was connected to</label>
                    <Dropdown
                        inputId="restore-router"
                        v-model="restoreRouterId"
                        :options="restoreRouterOptions"
                        optionLabel="label"
                        optionValue="id"
                        placeholder="Select router"
                        filter
                        class="w-full mb-2"
                    />
                    <small v-if="restoreKnownRouterId" class="text-color-secondary">
                        The portal has this device linked to the selected router.
                    </small>
                    <small v-else class="text-color-secondary">
                        The portal has no link for this device — choose the router manually.
                    </small>
                </div>
            </div>
            <template #footer>
                <div class="dialog-footer">
                    <Button label="Cancel" icon="pi pi-times" class="p-button-text" @click="showRestoreSwitchDialog = false" />
                    <Button
                        label="Restore & Reset"
                        icon="pi pi-undo"
                        class="p-button-danger"
                        :disabled="!restoreRouterId"
                        @click="confirmRestoreSwitch"
                    />
                </div>
            </template>
        </Dialog>

        <!-- Адрес роутера в его LAN, заданный вручную -->
        <!-- Проверка проброса подключённого экстендера -->
        <Dialog
            v-model:visible="showForwardDialog"
            modal
            :blockScroll="false"
            :header="`Port forwarding — ${forwardDevice?.hwId || ''}`"
            :style="{ width: '560px', maxWidth: '95vw' }"
            class="responsive-dialog"
        >
            <div v-if="!forwardResult" class="flex align-items-center gap-2 py-3">
                <i class="pi pi-spin pi-spinner"></i>
                Searching the device by MAC on the controller and in the router LAN, checking the rules…
            </div>
            <template v-else>
                <Message v-if="forwardResult.reachable" severity="success" :closable="false" class="mb-3">
                    The device answers{{ forwardResult.ip ? ` (${forwardResult.ip})` : '' }} — open its web interface to check.
                </Message>
                <Message v-else-if="forwardResult.ok" severity="warn" :closable="false" class="mb-3">
                    Forwarding is set up for {{ forwardResult.ip }}, but the device does not answer yet — it may still be booting. Run the check again in a minute.
                </Message>
                <Message v-else severity="error" :closable="false" class="mb-3">
                    The device was not found or forwarding could not be set up — see the steps below.
                </Message>
                <!-- Резервирование адреса на роутере — решает пользователь: схеме
                     может быть нужно, чтобы точка получала новый адрес -->
                <div v-if="forwardResult.ok && forwardResult.ip" class="forward-reservation mb-3">
                    <span v-if="forwardResult.reservation === forwardResult.ip">
                        <i class="pi pi-lock mr-1"></i>{{ forwardResult.ip }} is reserved for this device on the router (DHCP).
                    </span>
                    <span v-else-if="forwardResult.reservation">
                        <i class="pi pi-lock mr-1"></i>The router reserves {{ forwardResult.reservation }} for this device, it now has {{ forwardResult.ip }}.
                    </span>
                    <span v-else>
                        <i class="pi pi-lock-open mr-1"></i>The address is not reserved — after a reboot the device may get another one.
                    </span>
                    <div class="mt-2 flex gap-2 flex-wrap">
                        <Button
                            v-if="forwardResult.reservation !== forwardResult.ip"
                            :label="`Reserve ${forwardResult.ip} on router`" icon="pi pi-lock"
                            class="p-button-sm p-button-outlined" :loading="forwardReserving"
                            @click="setForwardReservation('set')"
                        />
                        <Button
                            v-if="forwardResult.reservation"
                            label="Remove reservation" icon="pi pi-lock-open"
                            class="p-button-sm p-button-outlined p-button-secondary" :loading="forwardReserving"
                            @click="setForwardReservation('clear')"
                        />
                    </div>
                </div>
                <ul class="forward-steps">
                    <li v-for="(st, i) in forwardResult.steps" :key="i">
                        <i :class="st.ok ? 'pi pi-check-circle' : 'pi pi-times-circle'" :style="{ color: st.ok ? '#22c55e' : '#ef4444' }"></i>
                        <span>{{ st.detail }}</span>
                    </li>
                </ul>
            </template>
            <template #footer>
                <div class="dialog-footer">
                    <Button label="Close" icon="pi pi-times" class="p-button-text" @click="showForwardDialog = false" />
                    <Button
                        v-if="forwardResult?.reachable && forwardDevice?.URL"
                        label="Open web" icon="bi bi-layout-sidebar" class="p-button-outlined"
                        @click="openDeviceInterface(forwardDevice)"
                    />
                    <Button
                        label="Run again" icon="pi pi-refresh"
                        :disabled="!forwardResult || forwardChecking.has(String(forwardDevice?.id))"
                        @click="runForwardCheck(forwardDevice)"
                    />
                </div>
            </template>
        </Dialog>

        <Dialog
            v-model:visible="showRouterIpDialog"
            modal
            :blockScroll="false"
            header="Router LAN IP"
            :style="{ width: '460px', maxWidth: '92vw' }"
            class="responsive-dialog"
        >
            <p class="mt-0 mb-2">
                Address of <strong>{{ routerIpDevice?.hwId }}</strong> in its LAN (not .201–.254 — the portal container takes one of them). Normally the portal finds it
                via DHCP (default 192.168.1.1, access points 192.168.1.3). Set it if the router LAN address was
                changed and DHCP is off — otherwise its web interface is unreachable from the portal.
            </p>
            <div class="flex align-items-center gap-2">
                <InputText v-model="routerIpInput" placeholder="192.168.5.1" class="p-inputtext-sm" style="width: 12rem"
                    :disabled="routerIpSaving" @keydown.enter="saveRouterIp(routerIpInput)" />
                <span class="text-color-secondary">/24</span>
            </div>
            <small v-if="routerIpInput && !routerIpValid" class="text-red-500 block mt-1">Enter an IPv4 address</small>
            <small class="text-color-secondary block mt-2">
                Current: <b>{{ routerIpDevice?.routerLanIp || 'auto (DHCP)' }}</b>. Needs the device container image with
                router-ip support (ndsr-deploy/device-image).
            </small>
            <template #footer>
                <div class="dialog-footer">
                    <Button label="Auto (DHCP)" icon="pi pi-refresh" class="p-button-text"
                        :disabled="routerIpSaving || !routerIpDevice?.routerLanIp" @click="saveRouterIp(null)" />
                    <Button label="Save" icon="pi pi-check" :loading="routerIpSaving"
                        :disabled="!routerIpValid" @click="saveRouterIp(routerIpInput)" />
                </div>
            </template>
        </Dialog>

        <Dialog
            v-model:visible="showStpDialog"
            modal
            :blockScroll="false"
            header="Switch port STP"
            :style="{ width: '480px', maxWidth: '92vw' }"
            class="responsive-dialog"
        >
            <p class="mt-0 mb-2">
                Spanning Tree on the LAN switch port of <strong>{{ stpDevice?.hwId }}</strong>
                (port {{ stpDevice?.switchPortLan }}). Turn it off when routers are joined into one L2 domain
                (e.g. EoIP/GRE interfaces added to the bridge): the switch receives its own BPDU back through
                another router and blocks the port — the device becomes unreachable.
            </p>
            <small class="text-color-secondary block">
                Current: <b>{{ stpDevice?.stpOff ? 'off' : 'on (switch default)' }}</b>. Without STP a real loop
                between the switch ports is not stopped — do not bridge router ports in the same VLAN.
                Factory reset of the device turns STP back on.
            </small>
            <template #footer>
                <div class="dialog-footer">
                    <Button v-if="stpDevice?.stpOff" label="Turn STP on" icon="pi pi-check" :loading="stpSaving"
                        @click="saveStp(true)" />
                    <Button v-else label="Turn STP off" icon="pi pi-power-off" severity="warning" :loading="stpSaving"
                        @click="saveStp(false)" />
                </div>
            </template>
        </Dialog>

        <!-- Подтверждение массовой перезагрузки / сброса -->
        <Dialog
            v-model:visible="showBulkOpDialog"
            modal
            :blockScroll="false"
            :header="bulkOpText.header"
            :style="{ width: '480px', maxWidth: '90vw' }"
            class="responsive-dialog"
        >
            <div class="confirmation-content">
                <i class="pi pi-exclamation-triangle mr-3"
                   :style="{ fontSize: '2rem', color: bulkOpText.color }" />
                <div>
                    <h4 class="mb-2">
                        {{ bulkOpText.question }}
                        {{ bulkOpTargets.length }} device{{ bulkOpTargets.length === 1 ? '' : 's' }}?
                    </h4>
                    <p class="text-color-secondary mb-2">{{ bulkOpText.note }}</p>
                    <p v-if="bulkOp !== 'release'" class="text-color-secondary mb-2">
                        Devices are started one by one, every {{ bulkOpStepSec }} s.
                    </p>
                    <p v-if="bulkOp !== 'release' && bulkPowerSkipped" class="text-color-secondary mb-2">
                        Rival devices ({{ bulkPowerSkipped }}) are not rebooted or reset — only released.
                    </p>
                    <div class="bulk-ops-list">
                        <Tag
                            v-for="d in bulkOpTargets"
                            :key="d.id"
                            :value="d.shortName ? `${d.hwId} · ${d.shortName}` : d.hwId"
                            :severity="isAnyOperationOnThisDevice(d) ? 'secondary' : 'info'"
                            v-tooltip="isAnyOperationOnThisDevice(d) ? 'Operation in progress — will be skipped' : null"
                        />
                    </div>
                </div>
            </div>
            <template #footer>
                <div class="dialog-footer">
                    <Button label="Cancel" icon="pi pi-times" class="p-button-text" @click="showBulkOpDialog = false" />
                    <Button
                        :label="`${bulkOpText.action} ${bulkOpTargets.length}`"
                        :icon="bulkOpText.icon"
                        :class="bulkOpText.button"
                        :disabled="!bulkOpTargets.length"
                        @click="confirmBulkOp"
                    />
                </div>
            </template>
        </Dialog>

        <!-- Диалог подтверждения перезагрузки -->
        <Dialog 
            v-model:visible="showRebootConfirmDialog" 
            modal 
            :blockScroll="false"
            header="Reboot Device"
            :style="{ width: '450px', maxWidth: '90vw' }"
            class="responsive-dialog"
        >
            <div class="confirmation-content">
                <i class="pi pi-exclamation-triangle mr-3" style="font-size: 2rem; color: #f39c12;" />
                <div>
                    <h4 class="mb-2">Reboot device?</h4>
                    <p class="text-color-secondary mb-0">
                        Device <strong>{{ selectedDevice?.hwId }}</strong> will be restarted. 
                        This may take 1-2 minutes. All connections will be temporarily interrupted.
                    </p>
                </div>
            </div>
            <template #footer>
                <div class="dialog-footer">
                    <Button 
                        label="Cancel" 
                        icon="pi pi-times" 
                        class="p-button-text" 
                        @click="showRebootConfirmDialog = false"
                    />
                    <Button 
                        label="Reboot Device" 
                        icon="pi pi-power-off" 
                        class="p-button-warning" 
                        @click="confirmReboot"
                    />
                </div>
            </template>
        </Dialog>

        <!-- Диалог подтверждения сброса DSL -->
        <Dialog 
            v-model:visible="showDslResetConfirmDialog" 
            modal 
            :blockScroll="false"
            header="Reset DSL Line"
            :style="{ width: '450px', maxWidth: '90vw' }"
            class="responsive-dialog"
        >
            <div class="confirmation-content">
                <i class="pi pi-exclamation-triangle mr-3" style="font-size: 2rem; color: #3498db;" />
                <div>
                    <h4 class="mb-2">Reset DSL line?</h4>
                    <p class="text-color-secondary mb-0">
                        DSL connection for <strong>{{ selectedDevice?.hwId }}</strong> will be reset. 
                        This may temporarily interrupt internet connectivity.
                    </p>
                </div>
            </div>
            <template #footer>
                <div class="dialog-footer">
                    <Button 
                        label="Cancel" 
                        icon="pi pi-times" 
                        class="p-button-text" 
                        @click="showDslResetConfirmDialog = false"
                    />
                    <Button 
                        label="Reset DSL Line" 
                        icon="pi pi-phone" 
                        class="p-button-secondary" 
                        @click="confirmDslReset"
                    />
                </div>
            </template>
        </Dialog>

        <!-- Диалог подтверждения освобождения всех устройств -->
        <Dialog 
            v-model:visible="showReleaseAllConfirmDialog" 
            modal 
            :blockScroll="false"
            header="Release All Devices"
            :style="{ width: '450px', maxWidth: '90vw' }"
            class="responsive-dialog"
        >
            <div class="confirmation-content">
                <i class="pi pi-exclamation-triangle mr-3" style="font-size: 2rem; color: #e74c3c;" />
                <div>
                    <h4 class="mb-2">Release all booked devices?</h4>
                    <p class="text-color-secondary mb-0">
                        This will release <strong>{{ deviceStore.bookedDevicesCount }} devices</strong>:
                    </p>
                    <ul class="device-list mt-2">
                        <li v-for="device in deviceStore.bookedDevices" :key="device.id" class="text-sm">
                            {{ device.hwId }} - {{ device.shortName }}
                        </li>
                    </ul>
                    <p v-if="releaseAllHasChains" class="text-orange-600 mt-2 mb-0">
                        <i class="pi pi-sitemap mr-1"></i>
                        WAN chains (router LAN as WAN) are dismantled first: WAN ports off, changed LAN subnets restored.
                    </p>
                    <p class="text-color-secondary mt-2 mb-0">
                        This action cannot be undone.
                    </p>
                </div>
            </div>
            <template #footer>
                <div class="dialog-footer">
                    <Button 
                        label="Cancel" 
                        icon="pi pi-times" 
                        class="p-button-text" 
                        @click="showReleaseAllConfirmDialog = false"
                        :disabled="releasingAllDevices"
                    />
                    <Button 
                        label="Release All" 
                        icon="pi pi-trash" 
                        class="p-button-danger" 
                        @click="confirmReleaseAll"
                        :loading="releasingAllDevices"
                    />
                </div>
            </template>
        </Dialog>

        <!-- Диалог меню питания -->
        <Dialog 
            :blockScroll="false"
            v-model:visible="showPowerMenuDialog" 
            modal 
            header="Power Management"
            :style="{ width: '400px', maxWidth: '90vw' }"
            :closable="true"
            class="responsive-dialog"
        >
            <div class="power-menu-content">
                <p class="mb-3">Select action for <strong>{{ powerActionDevice?.hwId }}</strong>:</p>
                
                <div class="power-options">
                    <div 
                        class="power-option p-3 border-round surface-ground mb-2"
                        @click="selectPowerAction('reboot')"
                    >
                        <div class="flex align-items-center">
                            <i class="pi pi-refresh text-warning mr-3" style="font-size: 1.5rem"></i>
                            <div>
                                <div class="font-bold">Reboot Device</div>
                                <small class="text-color-secondary">Restart the device (takes 1-2 minutes)</small>
                            </div>
                        </div>
                    </div>
                    
                    <div 
                        v-if="powerActionDevice && deviceActionsStore.isPoweredOff(powerActionDevice.id)"
                        class="power-option p-3 border-round surface-ground mb-2"
                        @click="selectPowerAction('on')"
                    >
                        <div class="flex align-items-center">
                            <i class="pi pi-power-off text-success mr-3" style="font-size: 1.5rem"></i>
                            <div>
                                <div class="font-bold">Power On</div>
                                <small class="text-color-secondary">Turn on the device</small>
                            </div>
                        </div>
                    </div>
                    
                    <div 
                        v-if="powerActionDevice && deviceActionsStore.isPoweredOn(powerActionDevice.id)"
                        class="power-option p-3 border-round surface-ground mb-2"
                        @click="selectPowerAction('off')"
                    >
                        <div class="flex align-items-center">
                            <i class="pi pi-power-off text-danger mr-3" style="font-size: 1.5rem"></i>
                            <div>
                                <div class="font-bold">Power Off</div>
                                <small class="text-color-secondary">Turn off the device</small>
                            </div>
                        </div>
                    </div>
                    
                    <div 
                        v-if="powerActionDevice && !deviceActionsStore.hasPowerStatus(powerActionDevice.id)"
                        class="power-option p-3 border-round surface-ground mb-2"
                    >
                        <div class="flex align-items-center">
                            <i class="pi pi-spinner pi-spin text-secondary mr-3" style="font-size: 1.5rem"></i>
                            <div>
                                <div class="font-bold">Loading Power Status...</div>
                                <small class="text-color-secondary">Please wait</small>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
            
            <template #footer>
                <div class="dialog-footer">
                    <Button 
                        label="Cancel" 
                        icon="pi pi-times" 
                        class="p-button-text" 
                        @click="showPowerMenuDialog = false"
                    />
                </div>
            </template>
        </Dialog>

        <!-- Диалог подтверждения действия питания -->
        <Dialog 
            :blockScroll="false"
            v-model:visible="showPowerActionConfirmDialog" 
            modal 
            :header="`Confirm ${getPowerActionLabel(selectedPowerAction)}`"
            :style="{ width: '450px', maxWidth: '90vw' }"
            class="responsive-dialog"
        >
            <div class="confirmation-content">
                <i 
                    :class="getPowerActionIcon(selectedPowerAction)" 
                    class="mr-3" 
                    :style="{ 
                        fontSize: '2rem', 
                        color: selectedPowerAction === 'reboot' ? '#f39c12' : 
                               selectedPowerAction === 'on' ? '#28a745' : '#dc3545' 
                    }"
                ></i>
                <div>
                    <h4 class="mb-2">{{ getPowerActionLabel(selectedPowerAction) }}?</h4>
                    <p class="text-color-secondary mb-0">
                        <span v-if="selectedPowerAction === 'reboot'">
                            Device <strong>{{ powerActionDevice?.hwId }}</strong> will be restarted. 
                            This may take 1-2 minutes. All connections will be temporarily interrupted.
                        </span>
                        <span v-else-if="selectedPowerAction === 'on'">
                            Device <strong>{{ powerActionDevice?.hwId }}</strong> will be powered on.
                            This may take a few seconds.
                        </span>
                        <span v-else-if="selectedPowerAction === 'off'">
                            Device <strong>{{ powerActionDevice?.hwId }}</strong> will be powered off.
                            This will disconnect it completely.
                        </span>
                    </p>
                </div>
            </div>
            
            <template #footer>
                <div class="dialog-footer">
                    <Button 
                        label="Cancel" 
                        icon="pi pi-times" 
                        class="p-button-text" 
                        @click="cancelPowerAction"
                    />
                    <Button 
                        :label="getPowerActionLabel(selectedPowerAction)"
                        :icon="getPowerActionIcon(selectedPowerAction)"
                        :class="`p-button-${getPowerActionSeverity(selectedPowerAction)}`"
                        @click="confirmPowerAction"
                    />
                </div>
            </template>
        </Dialog>

        <!-- Диалог детальной информации об устройстве -->
        <Dialog 
            v-model:visible="showDetailsDialog" 
            header="Device Details" 
            :modal="true"
            :blockScroll="false"
            :style="{ width: '700px', maxWidth: '95vw' }"
            :contentStyle="{ maxHeight: '70vh' }"
            class="responsive-dialog"
        >
            <div v-if="selectedDevice" class="device-details-horizontal">
                <div class="detail-section">
                    <h4>Basic Information</h4>
                    <div class="horizontal-grid">
                        <div class="field-group">
                            <label class="field-label">Name</label>
                            <div class="field-value-group">
                                <span class="field-value">{{ selectedDevice.shortName }}</span>
                            </div>
                        </div>
                        <div class="field-group">
                            <label class="field-label">HW ID</label>
                            <div class="field-value-group">
                                <span class="field-value">{{ selectedDevice.hwId }}</span>
                            </div>
                        </div>
                        <div class="field-group">
                            <label class="field-label">Type</label>
                            <div class="field-value-group">
                                <span class="field-value">{{ selectedDevice.type }}</span>
                            </div>
                        </div>
                        <div class="field-group">
                            <label class="field-label">Country</label>
                            <div class="field-value-group">
                                <span class="field-value">{{ selectedDevice.country || 'N/A' }}</span>
                            </div>
                        </div>
                    </div>
                </div>

                <div class="detail-section">
                    <h4>Technical Information</h4>
                    <div class="horizontal-grid">
                        <div class="field-group">
                            <label class="field-label">MAC Address</label>
                            <div class="field-value-group">
                                <span class="field-value">{{ selectedDevice.macAddress || 'N/A' }}</span>
                                <Button 
                                    v-if="selectedDevice.macAddress"
                                    icon="pi pi-copy" 
                                    class="p-button-text p-button-sm copy-btn"
                                    @click="copyToClipboard(selectedDevice.macAddress, 'MAC Address')"
                                />
                            </div>
                        </div>
                        <div class="field-group">
                            <label class="field-label">Servicetag</label>
                            <div class="field-value-group">
                                <span class="field-value">{{ selectedDevice.servicetag || 'N/A' }}</span>
                                <Button 
                                    v-if="selectedDevice.servicetag"
                                    icon="pi pi-copy" 
                                    class="p-button-text p-button-sm copy-btn"
                                    @click="copyToClipboard(selectedDevice.servicetag, 'Servicetag')"
                                />
                            </div>
                        </div>
                        <div class="field-group">
                            <label class="field-label">Serial Number</label>
                            <div class="field-value-group">
                                <span class="field-value">{{ selectedDevice.serialNumber || 'N/A' }}</span>
                                <Button 
                                    v-if="selectedDevice.serialNumber"
                                    icon="pi pi-copy" 
                                    class="p-button-text p-button-sm copy-btn"
                                    @click="copyToClipboard(selectedDevice.serialNumber, 'Serial Number')"
                                />
                            </div>
                        </div>
                    </div>
                </div>

                <div class="detail-section">
                    <h4>Network Information</h4>
                    <div class="horizontal-grid">
                        <div class="field-group">
                            <label class="field-label">IP Address Container</label>
                            <div class="field-value-group">
                                <span class="field-value">{{ selectedDevice.ip || 'N/A' }}</span>
                                <Button 
                                    v-if="selectedDevice.ip"
                                    icon="pi pi-copy" 
                                    class="p-button-text p-button-sm copy-btn"
                                    @click="copyToClipboard(selectedDevice.ip, 'IP Address')"
                                />
                            </div>
                        </div>
                        <div class="field-group">
                            <label class="field-label">Check URL</label>
                            <div class="field-value-group">
                                <span class="field-value url-text">{{ selectedDevice.checkUrl || 'N/A' }}</span>
                                <Button 
                                    v-if="selectedDevice.checkUrl"
                                    icon="pi pi-copy" 
                                    class="p-button-text p-button-sm copy-btn"
                                    @click="copyToClipboard(selectedDevice.checkUrl, 'Check URL')"
                                />
                            </div>
                        </div>
                        <div class="field-group">
                            <label class="field-label">VNC URL</label>
                            <div class="field-value-group">
                                <span class="field-value url-text">{{ vncUrlOf(selectedDevice) || 'N/A' }}</span>
                                <Button 
                                    v-if="selectedDevice.vncUrl"
                                    icon="pi pi-copy" 
                                    class="p-button-text p-button-sm copy-btn"
                                    @click="copyToClipboard(vncUrlOf(selectedDevice), 'VNC URL')"
                                />
                            </div>
                        </div>
                        <div class="field-group">
                            <label class="field-label">SSH Container</label>
                            <div class="field-value-group">
                                <span class="field-value">{{ selectedDevice.sshContainer || 'N/A' }}</span>
                                <Button 
                                    v-if="selectedDevice.sshContainer"
                                    icon="pi pi-copy" 
                                    class="p-button-text p-button-sm copy-btn"
                                    @click="copyToClipboard(selectedDevice.sshContainer, 'SSH Container')"
                                />
                            </div>
                        </div>
                    </div>
                </div>

                <div class="detail-section">
                    <h4>Ports & Configuration</h4>
                    <div class="horizontal-grid compact-grid">
                        <div class="field-group" v-if="selectedDevice.consolePort">
                            <label class="field-label">Console Port</label>
                            <div class="field-value-group">
                                <span class="field-value">{{ selectedDevice.consolePort }}</span>
                            </div>
                        </div>
                        <div class="field-group" v-if="selectedDevice.resetPort">
                            <label class="field-label">Reset Port</label>
                            <div class="field-value-group">
                                <span class="field-value">{{ selectedDevice.resetPort }}</span>
                            </div>
                        </div>
                        <div class="field-group" v-if="selectedDevice.rebootPort">
                            <label class="field-label">Reboot Port</label>
                            <div class="field-value-group">
                                <span class="field-value">{{ selectedDevice.rebootPort }}</span>
                            </div>
                        </div>
                        <div class="field-group" v-if="selectedDevice.vlanLocal">
                            <label class="field-label">VLAN Local</label>
                            <div class="field-value-group">
                                <span class="field-value">{{ selectedDevice.vlanLocal }}</span>
                            </div>
                        </div>
                        <div class="field-group" v-if="selectedDevice.switchID">
                            <label class="field-label">Switch ID</label>
                            <div class="field-value-group">
                                <span class="field-value">{{ selectedDevice.switchID }}</span>
                            </div>
                        </div>
                        <div class="field-group" v-if="selectedDevice.switchPortWan">
                            <label class="field-label">WAN Port</label>
                            <div class="field-value-group">
                                <span class="field-value">
                                    {{ selectedDevice.switchPortWan }}<template v-if="selectedDevice.switchIDWan"> (switch {{ selectedDevice.switchIDWan }})</template>
                                </span>
                            </div>
                        </div>
                        <!-- Второй WAN-порт (Dual WAN); свич пуст — тот же, что у первого -->
                        <div class="field-group" v-if="selectedDevice.switchPortWanSecondary">
                            <label class="field-label">WAN Port 2</label>
                            <div class="field-value-group">
                                <span class="field-value">
                                    {{ selectedDevice.switchPortWanSecondary }}<template v-if="selectedDevice.switchIDWanSecondary || selectedDevice.switchIDWan"> (switch {{ selectedDevice.switchIDWanSecondary || selectedDevice.switchIDWan }})</template>
                                </span>
                            </div>
                        </div>
                        <div class="field-group" v-if="selectedDevice.switchPortLan">
                            <label class="field-label">LAN Port</label>
                            <div class="field-value-group">
                                <span class="field-value">{{ selectedDevice.switchPortLan }}</span>
                            </div>
                        </div>
                        <div class="field-group" v-if="selectedDevice.jeromeID">
                            <label class="field-label">Jerome ID</label>
                            <div class="field-value-group">
                                <span class="field-value">{{ selectedDevice.jeromeID }}</span>
                            </div>
                        </div>
                        <div class="field-group" v-if="selectedDevice.consoleID">
                            <label class="field-label">Console ID</label>
                            <div class="field-value-group">
                                <span class="field-value">{{ selectedDevice.consoleID }}</span>
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            <template #footer>
                <div class="dialog-footer">
                    <Button 
                        label="Close" 
                        icon="pi pi-times" 
                        @click="showDetailsDialog = false" 
                        class="p-button-text"
                    />
                    <Button 
                        label="Copy All" 
                        icon="pi pi-copy" 
                        @click="copyAllDetails(selectedDevice)" 
                        class="p-button-secondary"
                    />
                </div>
            </template>
        </Dialog>

        <!-- Диалог ввода пароля -->
        <Dialog 
            v-model:visible="showPasswordDialog" 
            modal 
            :blockScroll="false"
            :header="isChangePasswordMode ? 'Change Device Password' : 'Enter Device Password'"
            :style="{ width: '520px', maxWidth: '95vw' }"
            :closable="!isSavingPassword"
            class="responsive-dialog"
        >
            <div class="password-dialog-content">
                <div class="flex align-items-center gap-2 mb-3">
                    <i class="pi pi-lock text-primary" style="font-size: 1.5rem"></i>
                    <div>
                        <div class="font-bold">Device: {{ passwordDialogDevice?.hwId }}</div>
                        <small class="text-color-secondary">{{ isChangePasswordMode
                            ? 'Enter the password currently set on the device'
                            : 'Enter a password to access the device interface' }}</small>
                    </div>
                </div>
                
                <div class="field mb-3">
                    <label for="newPassword" class="font-semibold block mb-2">
                        New Password <span class="text-red-500">*</span>
                    </label>
                    <div class="password-input-wrapper">
                        <Password 
                            id="newPassword"
                            v-model="newPassword" 
                            :feedback="false"
                            :placeholder="isChangePasswordMode ? 'Password set on the device' : 'Enter new password (min 8 chars)'"
                            class="custom-password-input"
                            toggleMask
                            :disabled="isSavingPassword"
                            :class="{ 'p-invalid': passwordError }"
                            :inputStyle="{ width: '100%', paddingRight: '2.5rem' }"
                        />
                    </div>
                    <small class="text-color-secondary block mt-1">
                        <i class="pi pi-info-circle mr-1"></i>
                        {{ isChangePasswordMode
                            ? 'The portal will use this password for all device operations'
                            : 'Password must be at least 8 characters and not be common' }}
                    </small>
                    <small v-if="passwordError" class="text-red-500 block mt-1">
                        {{ passwordError }}
                    </small>
                </div>
                
                <div class="field">
                    <label class="font-semibold block mb-2">
                        Use booking password
                    </label>
                    <div class="booking-password-container">
                        <div class="flex align-items-center gap-2 p-2 surface-ground border-round"
                             :class="{ 'booking-password-invalid': passwordDialogDevice?.booking?.passwordInvalidated }">
                            <i :class="passwordDialogDevice?.booking?.passwordInvalidated ? 'pi pi-exclamation-triangle text-yellow-500' : 'pi pi-key text-warning'"></i>
                            <span class="font-mono text-sm">{{ suggestedBookingPassword || 'No password available' }}</span>
                            <small v-if="isSuggestingTodayPassword" class="text-color-secondary">(Today)</small>
                            <Button 
                                icon="pi pi-copy" 
                                class="p-button-sm p-button-text p-button-rounded copy-btn-small"
                                :disabled="!suggestedBookingPassword"
                                @click="copyToClipboard(suggestedBookingPassword, 'Booking Password')"
                            />
                        </div>
                    </div>
                    <small class="text-color-secondary block mt-1">
                        <i class="pi pi-info-circle mr-1"></i>
                        {{ isSuggestingTodayPassword
                            ? 'Password was reset — use today\'s password or set your own'
                            : 'You can use the booking password or set your own' }}
                    </small>
                </div>
            </div>
            
            <template #footer>
                <div class="dialog-footer dialog-footer-three">
                    <Button 
                        label="Cancel" 
                        icon="pi pi-times" 
                        class="p-button-text" 
                        @click="closePasswordDialog"
                        :disabled="isSavingPassword"
                    />
                    <Button 
                        label="Use Booking Password" 
                        icon="pi pi-key" 
                        class="p-button-secondary" 
                        @click="useBookingPassword"
                        :disabled="isSavingPassword || !suggestedBookingPassword"
                    />
                    <!-- Без пароля: открыть веб, ничего не сохраняя (у учётной записи
                         роутера пароль снят — проверить вход без него) -->
                    <Button
                        v-if="!isChangePasswordMode"
                        label="Open Without Password"
                        icon="pi pi-external-link"
                        class="p-button-secondary p-button-outlined"
                        v-tooltip.top="'Open the web interface without setting a password — e.g. the password was removed from the router account. Nothing is saved in the portal; you will be asked again next time.'"
                        @click="openWithoutPassword"
                        :disabled="isSavingPassword"
                    />
                    <!-- Забыть пароль: из конфига и брони → статус Unknown -->
                    <Button
                        v-if="isChangePasswordMode && hasKnownPassword(passwordDialogDevice)"
                        label="Forget Password"
                        icon="pi pi-trash"
                        class="p-button-danger p-button-outlined"
                        v-tooltip.top="'Remove the saved password from the portal (device config and booking) — the password becomes Unknown. The device itself is not changed.'"
                        @click="forgetDevicePassword"
                        :loading="isForgettingPassword"
                        :disabled="isSavingPassword"
                    />
                    <Button 
                        :label="isChangePasswordMode ? 'Save' : 'Save & Open'" 
                        icon="pi pi-check" 
                        class="p-button-primary" 
                        @click="saveAndOpenInterface"
                        :loading="isSavingPassword"
                        :disabled="!newPassword || newPassword.length < minPasswordLength || isSavingPassword"
                    />
                </div>
            </template>
        </Dialog>
    </div>
</template>

<script setup>
import { ref, reactive, computed, inject, onMounted, onUnmounted, watch, nextTick } from 'vue'
import { isRival, isApSwitchOn, canMwsConnectType, hwSwitchTag, isSwitchInRouterPosition, SWITCH_A_HINT, isRelay } from '@/utils/deviceFlags'
import RelayTag from './RelayTag.vue'
import { useToast } from 'primevue/usetoast'
import { socket } from '@/socket'
import { useDeviceStore } from '@/stores/useDeviceStore'
import { useDeviceActionsStore } from '@/stores/useDeviceActionsStore'
import { useModeStore } from '@/stores/useModeStore'
import { useFirmwareStore } from '@/stores/useFirmwareStore'
import { useConsoleStore } from '@/stores/useConsoleStore'
import { useVmStore } from '@/stores/useVmStore'
import VmAttachDialog from './VmAttachDialog.vue'
import StatusIndicator from './StatusIndicator.vue'
import FirmwareVersion from '@/components/FirmwareVersion.vue'
import WanTypeDisplay from './WanTypeDisplay.vue'
import Dialog from 'primevue/dialog'
import Button from 'primevue/button'
import Password from 'primevue/password'
import InputNumber from 'primevue/inputnumber'
import Chip from 'primevue/chip'
import Tag from 'primevue/tag'
import Badge from 'primevue/badge'
import Checkbox from 'primevue/checkbox'
import Menu from 'primevue/menu'
import ContextMenu from 'primevue/contextmenu'
import InputText from 'primevue/inputtext'
import Dropdown from 'primevue/dropdown'
import Message from 'primevue/message'
import LanWanChains from './LanWanChains.vue'
import { useLanWanStore } from '@/stores/useLanWanStore'
import DataTable from 'primevue/datatable'
import Column from 'primevue/column'
import OverlayPanel from 'primevue/overlaypanel'
import { useAuthStore } from '@/stores/useAuthStore'
import { deviceWebUrl, deviceVncUrl, openDeviceWindow } from '@/utils/publicUrls'

const isCheckingAllFirmwares = ref(false)
const modeStore = useModeStore()
const toast = useToast()
const deviceStore = useDeviceStore()
const lanWanStore = useLanWanStore()
const deviceActionsStore = useDeviceActionsStore()
const todayPassword = inject('todayPassword')
const firmwareStore = useFirmwareStore()
const consoleStore = useConsoleStore()
const vmStore = useVmStore()
const showVmDialog = ref(false)
const vmDialogDevice = ref(null)
const openVmDialog = (device) => {
    vmDialogDevice.value = device
    showVmDialog.value = true
}

const tableKey = ref(0)
const isMounted = ref(false)
const currentTime = ref(Math.floor(Date.now() / 1000))
const showResetConfirmDialog = ref(false)
const showRebootConfirmDialog = ref(false)
const showDslResetConfirmDialog = ref(false)
const showExtendDialog = ref(false)
const showReleaseConfirmDialog = ref(false)
const selectedDevice = ref(null)
const selectedDuration = ref(3600)
const customDuration = ref(null)
const isExtending = ref(false)
const releasingDeviceId = ref(null)
let unsubscribeModeUpdates = null
let timerInterval = null
const modeDisplayCache = ref(new Map())
const showReleaseAllConfirmDialog = ref(false)
const releasingAllDevices = ref(false)
const showDetailsDialog = ref(false)

const showPowerMenuDialog = ref(false)
const showPowerActionConfirmDialog = ref(false)
const selectedPowerAction = ref(null)
const powerActionDevice = ref(null)

const showPasswordDialog = ref(false)
const passwordDialogDevice = ref(null)
const newPassword = ref('')
const passwordError = ref('')
const isSavingPassword = ref(false)
const pendingDeviceUrl = ref(null)
// 'open' — нет пароля, сохранить и открыть интерфейс;
// 'change' — пароль сменили на самом устройстве, только обновить его в портале
const passwordDialogMode = ref('open')
const isChangePasswordMode = computed(() => passwordDialogMode.value === 'change')
// Пароль, уже стоящий на устройстве, может быть любым — проверяем только
// минимум бэкенда (setPassword: 4); новый пароль портала — 8 и не слабый
const minPasswordLength = computed(() => isChangePasswordMode.value ? 4 : 8)

// Состояние для floating меню
const quickActionsPanel = ref(null)
const quickActionDevice = ref(null)

const props = defineProps({
    loading: Boolean,
    wanTypes: Array
})

const emit = defineEmits([
    'open-modal',
    'open-change-mode',
    'open-console'
])

const extendOptions = [
    { label: '30 minutes', value: 1800 },
    { label: '1 hour', value: 3600 },
    { label: '2 hours', value: 7200 },
    { label: '4 hours', value: 14400 },
    { label: '8 hours', value: 28800 },
    { label: '12 hours', value: 43200 }
]

// Переключение floating меню
// Панель — только на небольших экранах (там тесно в строке и нет мыши);
// на широких все действия — в строке и по правому клику (rowContextMenu)
const COMPACT_SCREEN_QUERY = '(max-width: 1024px), (hover: none)'
const compactMql = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(COMPACT_SCREEN_QUERY) : null
const isCompactScreen = ref(!!compactMql?.matches)
const onCompactChange = (e) => {
    isCompactScreen.value = e.matches
    if (!e.matches) quickActionsPanel.value?.hide()
}
compactMql?.addEventListener?.('change', onCompactChange)
onUnmounted(() => compactMql?.removeEventListener?.('change', onCompactChange))

const toggleQuickActions = (event, device) => {
    if (!isCompactScreen.value) return
    quickActionDevice.value = device
    quickActionsPanel.value.toggle(event)
}

// Выполнение действия из floating меню
const executeQuickAction = (action) => {
    const device = quickActionDevice.value
    if (!device) return
    
    quickActionsPanel.value.hide()
    
    switch (action) {
        case 'console':
            handleConsoleClick(device)
            break
        case 'power':
            showPowerMenu(device)
            break
        case 'reset':
            showResetConfirm(device)
            break
        case 'release':
            showReleaseConfirm(device)
            break
        case 'mwsConnection':
            openMwsConnection(device)
            break
        case 'restoreSwitch':
            openRestoreSwitch(device)
            break
        case 'changeMode':
            emit('open-change-mode', device)
            break
        case 'dslReset':
            showDslResetConfirm(device)
            break
        case 'vnc':
            openVnc(device)
            break
        case 'openInterface':
            openDeviceInterface(device)
            break
        case 'initialize':
            handleInitialization(device)
            break
        case 'details':
            showDeviceDetails(device)
            break
        case 'extend':
            showExtendModal(device)
            break
        case 'wanSettings':
            handleOpenWanModal(device)
            break
        case 'vms':
            openVmDialog(device)
            break
        case 'checkForward':
            runForwardCheck(device)
            break
        case 'routerLanIp':
            openRouterIpDialog(device)
            break
    }
}

watch(
    () => deviceActionsStore.powerStatusVersion,
    (newVersion, oldVersion) => {
        if (newVersion !== oldVersion && isMounted.value) {
            safeUpdateTable()
        }
    }
)

const showPowerMenu = (device) => {
    powerActionDevice.value = device
    showPowerMenuDialog.value = true
}

const selectPowerAction = (action) => {
    selectedPowerAction.value = action
    showPowerMenuDialog.value = false
    
    setTimeout(() => {
        showPowerActionConfirmDialog.value = true
    }, 100)
}

const manualCheckAllFirmwares = async () => {
    isCheckingAllFirmwares.value = true
    
    const onlineBookedDevices = deviceStore.bookedDevices.filter(d => d.statusCode === 200 && !isRival(d))
    if (onlineBookedDevices.length === 0) {
        toast.add({
            severity: 'info',
            summary: 'No Devices',
            detail: 'No online devices to check',
            life: 3000
        })
        isCheckingAllFirmwares.value = false
        return
    }
    
    try {
        const passwords = {}
        onlineBookedDevices.forEach(device => {
            // ✅ Правильный приоритет:
            let password = device.devicePassword  // 1. Сохраненный пароль
            if (!password && device.booking?.isBooked && 
                device.booking?.bookedBy === deviceStore.currentUserId && 
                device.booking?.accessPassword) {
                password = device.booking.accessPassword  // 2. Пароль из бронирования
            }
            if (!password) {
                password = todayPassword.value  // 3. Daily password
            }
            passwords[device.id] = password
        })
        
        const deviceIds = onlineBookedDevices.map(d => d.id)
        
        // 🔧 Ручной вызов идёт мимо debounce — пользователь ждёт результат сейчас
        const response = await firmwareStore.checkMultipleFirmwares(deviceIds, passwords, true)
        
        if (response && response.details && response.details.failed && response.details.failed.length > 0) {
            toast.add({
                severity: 'warn',
                summary: 'Some checks failed',
                detail: `${response.details.failed.length} device(s) could not be checked`,
                life: 5000
            })
        } else {
            toast.add({
                severity: 'success',
                summary: 'Firmware Check',
                detail: `Checked ${onlineBookedDevices.length} devices`,
                life: 4000
            })
        }
        
    } catch (error) {
        console.error('❌ Manual firmware check failed:', error)
        toast.add({
            severity: 'error', 
            summary: 'Firmware Check Failed',
            detail: error.message,
            life: 5000
        })
    } finally {
        isCheckingAllFirmwares.value = false
    }
}

const confirmPowerAction = () => {
    if (!powerActionDevice.value || !selectedPowerAction.value) return
    
    const device = powerActionDevice.value
    const action = selectedPowerAction.value
    
    switch (action) {
        case 'reboot':
            deviceActionsStore.rebootDevice(device)
            break
        case 'on':
            deviceActionsStore.powerDevice(device, 'on')
            break
        case 'off':
            deviceActionsStore.powerDevice(device, 'off')
            break
    }
    
    showPowerActionConfirmDialog.value = false
    setTimeout(() => {
        powerActionDevice.value = null
        selectedPowerAction.value = null
    }, 300)
}

const cancelPowerAction = () => {
    showPowerActionConfirmDialog.value = false
    powerActionDevice.value = null
    selectedPowerAction.value = null
}

const getPowerActionLabel = (action) => {
    const labels = {
        reboot: 'Reboot Device',
        on: 'Power On',
        off: 'Power Off'
    }
    return labels[action] || action
}

const getPowerActionIcon = (action) => {
    const icons = {
        reboot: 'pi pi-refresh',
        on: 'pi pi-power-off',
        off: 'pi pi-power-off'
    }
    return icons[action] || 'pi pi-question'
}

const getPowerActionSeverity = (action) => {
    const severities = {
        reboot: 'warning',
        on: 'success',
        off: 'danger'
    }
    return severities[action] || 'secondary'
}

const getPowerStatusText = (deviceId) => {
  const _ = deviceActionsStore.powerStatusVersion
  
  if (deviceActionsStore.isLoadingPowerStatus(deviceId)) {
    return 'Checking...'
  }
  
  return deviceActionsStore.isPoweredOn(deviceId) ? 'On' : 'Off'
}

const getPowerStatusIcon = (deviceId) => {
  const _ = deviceActionsStore.powerStatusVersion
  
  if (deviceActionsStore.isLoadingPowerStatus(deviceId)) {
    return 'pi pi-spinner pi-spin'
  }
  
  return deviceActionsStore.isPoweredOn(deviceId) 
    ? 'pi pi-circle-fill power-on' 
    : 'pi pi-circle-fill power-off'
}

const getPowerStatusClass = (deviceId) => {
  const _ = deviceActionsStore.powerStatusVersion
  
  if (deviceActionsStore.isLoadingPowerStatus(deviceId)) {
    return 'text-warning'
  }
  
  return deviceActionsStore.isPoweredOn(deviceId) 
    ? 'text-green-600' 
    : 'text-gray-500'
}

// Устройства конкурентов (rivals: true): доступны только VNC и веб-интерфейс,
// бронь (продление/снятие) — как обычно. Сервер запрещает остальное сам.
const canPowerManage = (device) => {
    return !isRival(device) && isCurrentUserBooking(device) && 
           !isAnyOperationOnThisDevice(device) &&
           device.rebootPort
}

const getDeviceDisplayPassword = (device) => {
    // 🔑 Пароль из конфига — истина (поддерживается setPassword/clearPassword)
    if (device.devicePassword) {
        return device.devicePassword
    }
    // После reset или Forget Password пароль неизвестен — НЕ показываем
    // мёртвый пароль из брони
    if (device.booking?.passwordInvalidated) {
        return 'Unknown'
    }
    return device.booking?.accessPassword || 'Not available'
}

// Копировать можно только реально существующий пароль
const canCopyDevicePassword = (device) => {
    return !!(device.devicePassword || 
              (!device.booking?.passwordInvalidated && device.booking?.accessPassword))
}

const handleConsoleClick = (device) => {
    if (!canOpenConsole(device)) return
    if (consoleStore.isConsoleOpen(device.id)) {
        consoleStore.focusConsole(device.id)
    } else {
        consoleStore.handleOpenConsole(device)
    }
}

const hasBookedDevices = computed(() => {
    return !deviceStore.isBookedSectionCollapsed && deviceStore.bookedDevicesCount > 0
})

const isAnyOperationInProgress = computed(() => deviceActionsStore.isAnyOperationActive)

const isInitializing = (device) => deviceActionsStore.getDeviceOperation(device.id) === 'initializing'
const isResetting = (device) => deviceActionsStore.getDeviceOperation(device.id) === 'resetting'
const isRebooting = (device) => deviceActionsStore.getDeviceOperation(device.id) === 'rebooting'
const isResettingDsl = (device) => deviceActionsStore.getDeviceOperation(device.id) === 'resettingDsl'
// MWS Connect: переключатель в A (Router) — подключать нельзя, объясняем,
// что сначала переключить в B. Положение неизвестно — сервер проверит сам.
const openMwsConnection = (device) => {
    if (isSwitchInRouterPosition(device)) {
        toast.add({
            severity: 'warn',
            summary: `${device.hwId}: switch in position A`,
            detail: SWITCH_A_HINT,
            life: 10000
        })
        return
    }
    emit('open-modal', device, 'mwsConnection')
}

const canRefreshMode = (device) => !isRival(device) && !isRelay(device) && isCurrentUserBooking(device) && !isOffline(device) && 
    (device.booking?.accessPassword || device.booking?.passwordInvalidated)

const getConnectedRouterInfo = (deviceId) => {
    if (!isMounted.value) return 'Loading...'
    const modeInfo = modeStore.getDeviceModeInfo(deviceId)
    if (modeInfo && modeInfo.routerId) {
        const routerIdToFind = String(modeInfo.routerId)
        let router = deviceStore.devices?.find(d => String(d.id) === routerIdToFind) || 
                    deviceStore.allDevices?.find(d => String(d.id) === routerIdToFind)
        const name = router ? `${router.hwId} (${router.shortName})` : `Router ${routerIdToFind}`
        const ip = modeStore.getExtenderIp(deviceId)
        return ip ? `${name} · ${ip}` : name
    }
    return 'Not connected'
}

const getDisplayMode = (deviceId) => {
    if (!isMounted.value) return 'Loading...'
    const modeInfo = modeStore.getDeviceModeInfo(deviceId)
    const cacheKey = `${deviceId}_${modeInfo?.mode}_${modeInfo?.routerId}`
    const cached = modeDisplayCache.value.get(cacheKey)
    if (cached) return cached
    if (!modeInfo || !modeInfo.mode) {
        modeDisplayCache.value.set(cacheKey, 'Unknown')
        return 'Unknown'
    }
    const modeMap = {
        'router': 'Router',
        'extender': 'Extender', 
        'extender_connect': 'Extender (Connected)',
        'extender_disconnect': 'AP'
    }
    const result = modeMap[modeInfo.mode] || modeInfo.mode
    modeDisplayCache.value.set(cacheKey, result)
    return result
}

const shouldShowConnectionInfo = (deviceId) => {
    if (!isMounted.value) return false
    const modeInfo = modeStore.getDeviceModeInfo(deviceId)
    return (modeInfo?.mode === 'extender_connect') && modeInfo?.routerId
}

const getTimeSeverityClass = (seconds) => {
    if (seconds > 86400) return 'time-plenty'
    if (seconds > 3600) return 'time-warning'
    return 'time-critical'
}

const isCurrentUserBooking = (device) => {
    return device.booking?.isBooked && device.booking?.bookedBy === deviceStore.currentUserId
}

const getRemainingTime = (device) => {
    if (!device.booking?.expiresAt) return 0
    return Math.max(0, device.booking.expiresAt - currentTime.value)
}

const formatTime = (seconds) => {
    const d = Math.floor(seconds / 86400)
    const h = String(Math.floor((seconds % 86400) / 3600)).padStart(2, '0')
    const m = String(Math.floor((seconds % 3600) / 60)).padStart(2, '0')
    const s = String(seconds % 60).padStart(2, '0')
    if (d > 0) {
        const dayText = d === 1 ? 'day' : 'days'
        return `${d} ${dayText} ${h}:${m}:${s}`
    }
    return `${h}:${m}:${s}`
}

const startTimer = () => {
    if (timerInterval) clearInterval(timerInterval)
    timerInterval = setInterval(() => {
        currentTime.value = Math.floor(Date.now() / 1000)
        deviceStore.bookedDevices.forEach(device => {
            if (isCurrentUserBooking(device) && getRemainingTime(device) <= 0) {
                releaseBooking(device.id)
            }
        })
    }, 1000)
}

const isOffline = (device) => device.statusCode !== 200

const canInitialize = (device) => {
    // 🔑 Требование accessPassword убрано: после reset пароля НЕТ,
    // и init — это ровно та операция, которая его УСТАНАВЛИВАЕТ
    // (handleInitialization имеет фолбэк на daily и шлёт RCI без auth
    // на свежесброшенном устройстве)
    return !isRival(device) &&
           isCurrentUserBooking(device) && 
           !isOffline(device) && 
           !isAnyOperationOnThisDevice(device)
}

const canOpenInterface = (device) => isCurrentUserBooking(device) && !isOffline(device) && device.URL
const canMwsConnect = (device) => !isRival(device) && isCurrentUserBooking(device)
const canChangeMode = (device) => !isRival(device) && !isRelay(device) && isCurrentUserBooking(device) && !isOffline(device)
const canOpenVnc = (device) => isCurrentUserBooking(device) && !isOffline(device) && device.vncUrl
const canReboot = (device) => !isRival(device) && isCurrentUserBooking(device) && !isAnyOperationOnThisDevice(device)
const canResetConfig = (device) => !isRival(device) && isCurrentUserBooking(device) && !isAnyOperationOnThisDevice(device)
const canResetDsl = (device) => !isRival(device) && isCurrentUserBooking(device) && device.dslPort
const canOpenConsole = (device) => !isRival(device) && isCurrentUserBooking(device)

const extendBooking = async (deviceId, additionalDuration = 3600) => {
    isExtending.value = true
    try {
        await deviceStore.extendBooking(deviceId, additionalDuration)
        toast.add({
            severity: 'success',
            summary: 'Booking Extended',
            detail: `Booking extended by ${formatDuration(additionalDuration)}`,
            life: 3000
        })
        showExtendDialog.value = false
    } catch (error) {
        toast.add({
            severity: 'error',
            summary: 'Extension Failed',
            detail: error.message || 'Failed to extend booking',
            life: 4000
        })
    } finally {
        isExtending.value = false
    }
}

const releaseBooking = async (deviceId) => {
    releasingDeviceId.value = deviceId
    try {
        if (consoleStore.isConsoleOpen(deviceId)) {
            consoleStore.closeConsole(deviceId)
        }
        await deviceStore.releaseDevice(deviceId)
        toast.add({
            severity: 'success',
            summary: 'Device Released',
            detail: 'Device has been released',
            life: 3000
        })
        showReleaseConfirmDialog.value = false
        // Режим не стираем: устройство физически осталось в нём, сервер его помнит
        // (раньше после новой брони было «Unknown» до перезагрузки страницы)
    } catch (error) {
        toast.add({
            severity: 'error',
            summary: 'Release Failed',
            detail: error.message || 'Failed to release device',
            life: 4000
        })
    } finally {
        releasingDeviceId.value = null
    }
}

// Снятие брони со списка устройств одним запросом (device:releaseMultiple):
// «Release All» и массовое снятие выбранных
const releaseDevicesBatch = async (deviceIds) => {
    releasingAllDevices.value = true
    try {
        deviceIds.forEach(deviceId => {
            if (consoleStore.isConsoleOpen(deviceId)) {
                consoleStore.closeConsole(deviceId)
            }
        })
        // Режим не стираем: устройство физически осталось в нём, сервер его помнит
        const result = await deviceStore.releaseMultipleDevices(deviceIds)
        safeUpdateTable()
        if (result.failed && result.failed > 0) {
            const reasons = (result.details?.failed || []).map(f => {
                const hwId = deviceStore.devices.find(d => String(d.id) === String(f.deviceId))?.hwId || f.deviceId
                return `${hwId}: ${f.error}`
            })
            toast.add({
                severity: 'warn',
                summary: 'Partial Release',
                detail: `Released ${result.released} devices, ${result.failed} failed` +
                    (reasons.length ? ` — ${reasons.join('; ')}` : ''),
                life: 8000
            })
        } else {
            toast.add({
                severity: 'success',
                summary: 'Devices Released',
                detail: `Successfully released ${result.released} device${result.released !== 1 ? 's' : ''}`,
                life: 5000
            })
        }
    } catch (error) {
        console.error('❌ Batch release failed:', error)
        toast.add({
            severity: 'error',
            summary: 'Release Failed',
            detail: error.message || 'Failed to release devices',
            life: 5000
        })
    } finally {
        releasingAllDevices.value = false
        showReleaseAllConfirmDialog.value = false
    }
}

const releaseAllBookedDevices = () =>
    releaseDevicesBatch(deviceStore.bookedDevices.map(device => device.id))

const showReleaseAllConfirm = () => {
    showReleaseAllConfirmDialog.value = true
}

const confirmReleaseAll = () => {
    releaseAllBookedDevices()
}

// Снятие брони звена схемы «LAN как WAN» — сервер разбирает всю схему
const releaseChain = computed(() => {
    if (!selectedDevice.value) return []
    return lanWanStore.componentOf(selectedDevice.value.id)
        .map(id => deviceStore.devices.find(d => String(d.id) === String(id))?.hwId || id)
})
const releaseAllHasChains = computed(() => deviceStore.bookedDevices.some(d => lanWanStore.isInChain(d.id)))

const showReleaseConfirm = (device) => {
    selectedDevice.value = device
    showReleaseConfirmDialog.value = true
}

const confirmRelease = () => {
    if (selectedDevice.value) releaseBooking(selectedDevice.value.id)
}

const showExtendModal = (device) => {
    selectedDevice.value = device
    selectedDuration.value = 3600
    customDuration.value = null
    showExtendDialog.value = true
}

const selectExtendDuration = (duration) => {
    selectedDuration.value = duration
    customDuration.value = null
}

const applyCustomDuration = () => {
    if (customDuration.value && customDuration.value > 0) {
        selectedDuration.value = customDuration.value * 60
    }
}

const confirmExtendBooking = () => {
    if (selectedDevice.value && selectedDuration.value) {
        extendBooking(selectedDevice.value.id, selectedDuration.value)
    }
}

const showResetConfirm = (device) => {
    selectedDevice.value = device
    showResetConfirmDialog.value = true
}

const showRebootConfirm = (device) => {
    selectedDevice.value = device
    showRebootConfirmDialog.value = true
}

const showDslResetConfirm = (device) => {
    selectedDevice.value = device
    showDslResetConfirmDialog.value = true
}

const confirmReset = () => {
    if (selectedDevice.value) {
        deviceActionsStore.resetConfig(selectedDevice.value)
    }
    showResetConfirmDialog.value = false
    selectedDevice.value = null
}

const confirmReboot = () => {
    if (selectedDevice.value) {
        deviceActionsStore.rebootDevice(selectedDevice.value)
    }
    showRebootConfirmDialog.value = false
    selectedDevice.value = null
}

// ========== Меню «⋯» в Actions ==========
// В строке — частые (консоль, сброс / Restore, веб, Skip Wizard, снятие брони); остальное —
// здесь («More ▾»), с теми же условиями, что были у кнопок.
const actionsMenu = ref(null)
const actionsMenuDevice = ref(null)
const openActionsMenu = (event, device) => {
    actionsMenuDevice.value = device
    actionsMenu.value.toggle(event)
}

// Правый клик по строке — то же меню, что «⋯». Shift + правый клик —
// обычное меню браузера (копировать и т.п.)
const rowContextMenu = ref(null)
const contextMenuOpen = ref(false)
const onRowContextMenu = (event) => {
    const e = event.originalEvent
    if (e.shiftKey) return
    // Android: contextmenu по долгому нажатию — меню уже открыто нашим таймером
    if (touchMenuOpened) { e.preventDefault(); return }
    if (longPressTimer) { cancelRowLongPress(); touchMenuOpened = true }
    openRowMenu(event.data, e)
}
const openRowMenu = (device, e) => {
    quickActionsPanel.value?.hide()
    actionsMenuDevice.value = device
    contextMenuOpen.value = true
    rowContextMenu.value.show(e)
}
// ContextMenu группы превращает в подменю — раскладываем в плоский список:
// имя устройства, затем группы с заголовками и разделителями
const contextMenuItems = computed(() => {
    const d = actionsMenuDevice.value
    if (!d || !contextMenuOpen.value) return []
    const items = [{ label: d.shortName ? `${d.hwId} · ${d.shortName}` : d.hwId, disabled: true, class: 'cm-device-header' }]
    for (const group of actionsMenuItems.value) {
        items.push({ separator: true })
        items.push({ label: group.label, disabled: true, class: 'cm-group-header' })
        items.push(...group.items)
    }
    if (items.length === 1) items.push({ separator: true }, { label: 'No more actions', disabled: true })
    return items
})

const actionsMenuItems = computed(() => {
    const d = actionsMenuDevice.value
    if (!d) return []
    const busy = isAnyOperationOnThisDevice(d)
    const groups = []

    const access = []
    if (d.rebootPort && !isRival(d)) {
        access.push({ label: 'Power (on / off / reboot)', icon: 'pi pi-power-off', disabled: !canPowerManage(d) || busy, command: () => showPowerMenu(d) })
    }
    if ((d.type === 'router' || isRival(d)) && d.vncUrl) {
        access.push({ label: 'LAN VNC', icon: 'pi pi-desktop', disabled: !canOpenVnc(d), command: () => openVnc(d) })
    }
    if (vmStore.vms.length) {
        const n = vmStore.vmsForDevice(d.id).length
        access.push({ label: n ? `Test VMs (${n} attached)` : 'Test VMs', icon: 'bi bi-pc-display', command: () => openVmDialog(d) })
    }
    if (access.length) groups.push({ label: 'Access', items: access })

    if (!isRival(d)) {
        const config = []
        // Подключённый экстендер: Restore — кнопкой в строке; extender без связки — здесь
        if (isInExtenderMode(d) && !isExtenderConnected(d)) {
            config.push({ label: 'Restore switch & reset', icon: 'pi pi-undo', disabled: !canResetConfig(d) || busy, command: () => openRestoreSwitch(d) })
        }
        if (d.type === 'router' && d.hwType !== 'HardwareAP' && !isApSwitchOn(d)) {
            config.push({ label: 'Change mode', icon: 'pi pi-wrench', disabled: !canChangeMode(d), command: () => emit('open-change-mode', d) })
        }
        if (config.length) groups.push({ label: 'Configuration', items: config })

        const network = []
        if (canMwsConnectType(d)) {
            network.push({
                label: isSwitchInRouterPosition(d) ? 'MWS connect (switch in A)' : 'MWS connect',
                icon: 'pi pi-wifi',
                disabled: !canMwsConnect(d),
                command: () => openMwsConnection(d)
            })
        }
        if (isExtenderConnected(d)) {
            network.push({
                label: 'Check port forwarding',
                icon: 'pi pi-search',
                disabled: forwardChecking.value.has(String(d.id)) || busy,
                command: () => runForwardCheck(d)
            })
        }
        network.push({
            label: d.routerLanIp ? `Router LAN IP (${d.routerLanIp})` : 'Router LAN IP…',
            icon: 'pi pi-sitemap',
            disabled: !isCurrentUserBooking(d),
            command: () => openRouterIpDialog(d)
        })
        if (d.switchPortLan && !isRival(d)) {
            network.push({
                label: d.stpOff ? 'Switch port STP: off…' : 'Switch port STP…',
                icon: 'pi pi-share-alt',
                disabled: !isCurrentUserBooking(d),
                command: () => openStpDialog(d)
            })
        }
        if (d.dslPort) {
            network.push({
                label: isResettingDsl(d) ? 'Resetting DSL…' : 'Reset DSL line',
                icon: isResettingDsl(d) ? 'pi pi-spin pi-spinner' : 'pi pi-phone',
                disabled: !canResetDsl(d) || busy,
                command: () => showDslResetConfirm(d)
            })
        }
        if (network.length) groups.push({ label: 'Network', items: network })
    }
    return groups
})

// ========== Проверка проброса подключённого экстендера ==========
// Сервер (mws:checkForward → services/mwsForwardService.checkMwsForward):
// ищет экстендер по MAC (участники MWS, DHCP/ARP роутера, ARP из CFK
// роутера), сохраняет адрес, ставит недостающие правила (хост, CFK роутера),
// проверяет веб в LAN роутера и через порт портала. Здесь — кнопка, отчёт,
// подсветка: экстендер extender_connect не отвечает дольше FORWARD_ALERT_MS —
// кнопка пульсирует, один тост на эпизод.
const FORWARD_ALERT_MS = 90 * 1000
const forwardChecking = ref(new Set())
const showForwardDialog = ref(false)
const forwardDevice = ref(null)
const forwardResult = ref(null)
const offlineSince = reactive(new Map()) // deviceId → с какого момента не отвечает (reactive — подсветка в ячейке)
const forwardToasted = new Set()       // deviceId — тост в этом эпизоде уже был
const forwardNow = ref(Date.now())
let forwardTimer = null

const isForwardAlert = (device) => {
    const since = offlineSince.get(String(device.id))
    return !!since && forwardNow.value - since >= FORWARD_ALERT_MS && !isAnyOperationOnThisDevice(device)
}

const trackForwardAlerts = () => {
    forwardNow.value = Date.now()
    for (const d of deviceStore.bookedDevices) {
        const id = String(d.id)
        if (isRival(d) || !isCurrentUserBooking(d) || !isExtenderConnected(d) || d.statusCode === 200) {
            offlineSince.delete(id)
            forwardToasted.delete(id)
            continue
        }
        if (!offlineSince.has(id)) offlineSince.set(id, Date.now())
        if (isForwardAlert(d) && !forwardToasted.has(id)) {
            forwardToasted.add(id)
            toast.add({
                severity: 'warn',
                summary: `${d.hwId} is not reachable`,
                detail: 'Check port forwarding or device availability: press the highlighted 🔍 button in its row (or More → Network → Check port forwarding).',
                life: 15000
            })
        }
    }
}
onMounted(() => { forwardTimer = setInterval(trackForwardAlerts, 10000) })
onUnmounted(() => { if (forwardTimer) clearInterval(forwardTimer) })

const forwardReserving = ref(false)
const setForwardReservation = (action) => {
    const device = forwardDevice.value
    if (!device || forwardReserving.value) return
    forwardReserving.value = true
    socket.emit('mws:dhcpReservation', { deviceId: String(device.id), action }, (res) => {
        forwardReserving.value = false
        if (res?.success) {
            if (forwardResult.value) forwardResult.value = { ...forwardResult.value, reservation: res.reservation || null }
            toast.add({ severity: 'success', summary: 'DHCP reservation',
                detail: res.reservation ? `${device.hwId}: ${res.reservation} reserved on the router` : `${device.hwId}: reservation removed`, life: 4000 })
        } else {
            toast.add({ severity: 'error', summary: 'DHCP reservation failed', detail: res?.error || 'Failed', life: 6000 })
        }
    })
}

// Сервер сам починил проброс (автопроверка: не отвечал > 1 мин) — тост владельцу
const onForwardAutoFixed = ({ deviceId, ip, owner, steps } = {}) => {
    if (owner && owner !== deviceStore.currentUserId) return
    const d = deviceStore.devices.find(x => String(x.id) === String(deviceId))
    if (!d || !isCurrentUserBooking(d)) return
    offlineSince.delete(String(deviceId))
    forwardToasted.delete(String(deviceId))
    toast.add({
        severity: 'success',
        summary: `${d.hwId}: port forwarding restored`,
        detail: `Found at ${ip}${steps?.length ? ` — ${steps.join('; ')}` : ''}. The device answers again.`,
        life: 10000
    })
}
onMounted(() => socket.on('mws:forwardAutoFixed', onForwardAutoFixed))
onUnmounted(() => socket.off('mws:forwardAutoFixed', onForwardAutoFixed))

const runForwardCheck = (device) => {
    const id = String(device.id)
    if (forwardChecking.value.has(id)) return
    forwardChecking.value = new Set([...forwardChecking.value, id])
    forwardDevice.value = device
    forwardResult.value = null
    showForwardDialog.value = true
    let done = false
    const finish = (res) => {
        if (done) return
        done = true
        const next = new Set(forwardChecking.value); next.delete(id); forwardChecking.value = next
        forwardResult.value = res
        if (res?.reachable) {
            offlineSince.delete(id)
            forwardToasted.delete(id)
        }
    }
    // Поиск по ARP с пингом подсети и подбор пароля роутера — до ~1 мин
    const timer = setTimeout(() => finish({ ok: false, steps: [{ step: 'timeout', ok: false, detail: 'No answer from the server in 90 s' }] }), 90000)
    socket.emit('mws:checkForward', { deviceId: id }, (res) => {
        clearTimeout(timer)
        finish(res?.success ? res : { ok: false, steps: [{ step: 'error', ok: false, detail: res?.error || 'Check failed' }] })
    })
}

// ========== Router LAN IP ==========
// Адрес роутера в его LAN, заданный вручную (сервер: routerIpService —
// /etc/ndsr/router-ip в контейнере устройства)
const showRouterIpDialog = ref(false)
const routerIpDevice = ref(null)
const routerIpInput = ref('')
const routerIpSaving = ref(false)
const routerIpValid = computed(() => /^(\d{1,3})(\.\d{1,3}){3}$/.test(routerIpInput.value.trim()) &&
    routerIpInput.value.trim().split('.').every(o => Number(o) <= 255))

const openRouterIpDialog = (device) => {
    routerIpDevice.value = device
    routerIpInput.value = device.routerLanIp || ''
    showRouterIpDialog.value = true
}

const saveRouterIp = (ip) => {
    const device = routerIpDevice.value
    if (!device || (ip && !routerIpValid.value)) return
    routerIpSaving.value = true
    socket.emit('device:setRouterLanIp', { deviceId: device.id, ip: ip ? ip.trim() : null }, (res) => {
        routerIpSaving.value = false
        if (res?.success) {
            showRouterIpDialog.value = false
            toast.add({ severity: 'success', summary: 'Router LAN IP', detail: `${device.hwId}: ${res.ip || 'auto (DHCP)'}`, life: 4000 })
        } else {
            toast.add({ severity: 'error', summary: 'Router LAN IP failed', detail: res?.error || 'Failed', life: 6000 })
        }
    })
}

// ========== Switch port STP ==========
// STP на порту LAN-коммутатора устройства (сервер: portStpService)
const showStpDialog = ref(false)
const stpDevice = ref(null)
const stpSaving = ref(false)

const openStpDialog = (device) => {
    stpDevice.value = device
    showStpDialog.value = true
}

const saveStp = (enabled) => {
    const device = stpDevice.value
    if (!device) return
    stpSaving.value = true
    socket.emit('device:setPortStp', { deviceId: device.id, enabled }, (res) => {
        stpSaving.value = false
        if (res?.success) {
            showStpDialog.value = false
            toast.add({ severity: 'success', summary: 'Switch port STP', detail: `${device.hwId}: STP ${res.stpOff ? 'off' : 'on'}`, life: 4000 })
        } else {
            toast.add({ severity: 'error', summary: 'Switch port STP failed', detail: res?.error || 'Failed', life: 6000 })
        }
    })
}

// ========== Restore Switch & Reset ==========
// Устройство переводили в extender, связка в портале не записалась (или
// подключение упало посреди) — порт свича остался в VLAN роутера. Бэкенд
// (device:restoreSwitchAndReset) откатывает свич/NAT к выбранному роутеру
// и делает обычный заводской сброс.
const showRestoreSwitchDialog = ref(false)
const restoreDevice = ref(null)
const restoreRouterId = ref(null)
const restoreKnownRouterId = ref(null)

const isExtenderConnected = (device) =>
    modeStore.getDeviceModeInfo(device.id)?.mode === 'extender_connect'

const isInExtenderMode = (device) =>
    ['extender', 'extender_connect'].includes(modeStore.getDeviceModeInfo(device.id)?.mode)

const restoreRouterOptions = computed(() => deviceStore.devices
    .filter(d => d.type === 'router' && !isRival(d) && String(d.id) !== String(restoreDevice.value?.id))
    .map(d => ({ id: String(d.id), label: d.shortName ? `${d.hwId} · ${d.shortName}` : d.hwId }))
    .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true })))

const openRestoreSwitch = (device) => {
    restoreDevice.value = device
    const known = modeStore.getDeviceModeInfo(device.id)?.routerId
    restoreKnownRouterId.value = known ? String(known) : null
    restoreRouterId.value = restoreKnownRouterId.value
    showRestoreSwitchDialog.value = true
}

const confirmRestoreSwitch = () => {
    const device = restoreDevice.value
    const routerId = restoreRouterId.value
    showRestoreSwitchDialog.value = false
    if (!device || !routerId) return
    // Ошибку показывает store (тост)
    deviceActionsStore.restoreSwitchAndReset(device, routerId).catch(() => {})
}

// ========== Массовые перезагрузка / сброс ==========
// Выбор чекбоксами среди своих броней; каждое устройство — обычная одиночная
// операция (rebootDevice / resetConfig: своя строка в окне прогресса, вывод
// консоли, тосты). Запуск с шагом: у Jerome/PowerHub одна telnet-сессия на
// операцию (сброс держит кнопку ~10 с) — одновременные сессии не запускаем;
// ночной сброс тоже идёт по одному.
const BULK_OP_STEP_MS = { reboot: 6000, reset: 13000 }
const bulkOpSelected = ref(new Set())
const bulkOp = ref(null)
const showBulkOpDialog = ref(false)
const bulkOpStepSec = computed(() => (BULK_OP_STEP_MS[bulkOp.value] || 0) / 1000)

// Выбрать можно любую свою бронь (снять бронь можно и с устройства
// конкурента); перезагрузка и сброс — только не конкуренты
const isBulkOpSelectable = (device) => isCurrentUserBooking(device)
const bulkSelectableDevices = computed(() => deviceStore.bookedDevices.filter(isBulkOpSelectable))
const bulkSelectedDevices = computed(() =>
    bulkSelectableDevices.value.filter(d => bulkOpSelected.value.has(String(d.id))))
const bulkPowerDevices = computed(() => bulkSelectedDevices.value.filter(d => !isRival(d)))
const bulkPowerSkipped = computed(() => bulkSelectedDevices.value.length - bulkPowerDevices.value.length)
// На кого действует открытая операция
const bulkOpTargets = computed(() =>
    bulkOp.value === 'release' ? bulkSelectedDevices.value : bulkPowerDevices.value)
const BULK_OP_TEXT = {
    reboot: {
        header: 'Reboot Devices', question: 'Reboot', action: 'Reboot',
        note: 'Devices will be restarted (1-2 minutes each). All connections will be temporarily interrupted.',
        icon: 'pi pi-power-off', button: 'p-button-warning', color: '#f39c12'
    },
    reset: {
        header: 'Reset Configuration', question: 'Reset configuration of', action: 'Reset',
        note: 'All settings will be erased and factory defaults restored. This action cannot be undone.',
        icon: 'pi pi-refresh', button: 'p-button-danger', color: '#e74c3c'
    },
    release: {
        header: 'Release Devices', question: 'Release', action: 'Release',
        note: 'The bookings end now and the devices become available to others. "Router LAN as WAN" schemes of these devices are dismantled first.',
        icon: 'pi pi-sign-out', button: 'p-button-secondary', color: '#6c757d'
    }
}
const bulkOpText = computed(() => BULK_OP_TEXT[bulkOp.value] || BULK_OP_TEXT.reboot)
const allBulkSelected = computed(() =>
    bulkSelectableDevices.value.length > 0 &&
    bulkSelectedDevices.value.length === bulkSelectableDevices.value.length)

// Бронь снята / устройство ушло — убираем из выбора
watch(bulkSelectedDevices, (list) => {
    if (list.length !== bulkOpSelected.value.size) {
        bulkOpSelected.value = new Set(list.map(d => String(d.id)))
    }
})

const toggleBulkOp = (device) => {
    const id = String(device.id)
    const next = new Set(bulkOpSelected.value)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    bulkOpSelected.value = next
}

const toggleAllBulkOps = (checked) => {
    bulkOpSelected.value = checked
        ? new Set(bulkSelectableDevices.value.map(d => String(d.id)))
        : new Set()
}

const clearBulkOps = () => {
    bulkOpSelected.value = new Set()
}

// Выбор и по клику на строку (не только чекбоксом). Кнопки, чекбокс, ссылки
// и значки с @click.stop DataTable сам не передаёт; выделение текста мышью —
// не клик для выбора
const onRowClick = ({ originalEvent, data }) => {
    if (!isBulkOpSelectable(data)) return
    if (String(window.getSelection?.() || '').length) return
    if (originalEvent?.target?.closest?.('.p-tag, .details-inline')) return
    toggleBulkOp(data)
}
const bookedRowClass = (data) => ({
    'row-selectable': isBulkOpSelectable(data),
    'row-bulk-selected': bulkOpSelected.value.has(String(data.id))
})
// Ячейка устройства: на небольших экранах — быстрая панель (строку не
// выбирает), на широких — обычный клик по строке
const onDeviceCellClick = (event, device) => {
    if (!isCompactScreen.value) return
    event.stopPropagation()
    toggleQuickActions(event, device)
}

// Долгое нажатие на строку = правый клик (на телефонах contextmenu нет —
// iOS — или он приходит не всегда). Сработало — отменяем последующий клик,
// чтобы строка не выбралась и меню не закрылось сразу
const LONG_PRESS_MS = 550
let longPressTimer = null
let longPressStart = null
let touchMenuOpened = false
const cancelRowLongPress = (e) => {
    if (e?.type === 'touchmove' && longPressStart) {
        const t = e.touches?.[0]
        if (t && Math.hypot(t.clientX - longPressStart.x, t.clientY - longPressStart.y) < 10) return
    }
    clearTimeout(longPressTimer)
    longPressTimer = null
    longPressStart = null
}
const onRowTouchStart = (e) => {
    touchMenuOpened = false
    cancelRowLongPress()
    if (e.touches?.length !== 1) return
    const target = e.target
    const tr = target?.closest?.('tbody tr')
    if (!tr || target.closest('button, a, input, .p-button, .p-checkbox')) return
    const id = tr.querySelector('[data-device-id]')?.getAttribute('data-device-id')
    const device = id && deviceStore.bookedDevices.find(d => String(d.id) === id)
    if (!device) return
    const t = e.touches[0]
    longPressStart = { x: t.clientX, y: t.clientY }
    const pos = { pageX: t.pageX, pageY: t.pageY }
    longPressTimer = setTimeout(() => {
        longPressTimer = null
        longPressStart = null
        if (touchMenuOpened) return
        openRowMenu(device, { ...pos, stopPropagation() {}, preventDefault() {} })
        touchMenuOpened = true
        navigator.vibrate?.(15)
    }, LONG_PRESS_MS)
}
const onRowTouchEnd = (e) => {
    cancelRowLongPress()
    if (touchMenuOpened && e.cancelable) e.preventDefault()
    // Android шлёт contextmenu ещё во время удержания — после отпускания
    // флаг больше не нужен (иначе мышь на гибридном устройстве не откроет меню)
    setTimeout(() => { touchMenuOpened = false }, 400)
}

const openBulkOp = (op) => {
    bulkOp.value = op
    showBulkOpDialog.value = true
}

const confirmBulkOp = () => {
    const op = bulkOp.value
    if (op === 'release') {
        const ids = bulkOpTargets.value.map(d => d.id)
        showBulkOpDialog.value = false
        clearBulkOps()
        releaseDevicesBatch(ids)
        return
    }
    const step = BULK_OP_STEP_MS[op]
    const list = bulkOpTargets.value.filter(d => !isAnyOperationOnThisDevice(d))
    const skipped = bulkOpTargets.value.length - list.length
    showBulkOpDialog.value = false
    clearBulkOps()
    if (!list.length) {
        toast.add({ severity: 'warn', summary: 'Nothing to do', detail: 'All selected devices are busy with another operation', life: 4000 })
        return
    }

    const run = op === 'reset' ? deviceActionsStore.resetConfig : deviceActionsStore.rebootDevice
    list.forEach((device, i) => {
        setTimeout(() => {
            // Ошибки показывает сам store (тост по устройству)
            run(device).catch(() => {})
        }, i * step)
    })

    toast.add({
        severity: 'info',
        summary: op === 'reset' ? 'Bulk reset started' : 'Bulk reboot started',
        detail: `${list.length} device${list.length === 1 ? '' : 's'}, one every ${step / 1000} s` +
            (skipped ? `; ${skipped} busy — skipped` : ''),
        life: 5000
    })
}

const confirmDslReset = () => {
    if (selectedDevice.value) {
        deviceActionsStore.resetDslLine(selectedDevice.value)
    }
    showDslResetConfirmDialog.value = false
    selectedDevice.value = null
}

const isAnyOperationOnThisDevice = (device) => {
    return deviceActionsStore.getDeviceOperation(device.id) !== null
}

const refreshingModes = ref(new Set())

const refreshDeviceMode = async (deviceId) => {
    try {
        const device = deviceStore.devices.find(d => d.id === deviceId)
        // 🔑 После reset пароля нет, но детекция работает (дефолтное устройство
        // открыто) — серверная цепочка кандидатов разрулит
        if (!device || (!device.booking?.accessPassword && !device.booking?.passwordInvalidated)) {
            toast.add({
                severity: 'warn',
                summary: 'Cannot Refresh Mode',
                detail: 'No password available for this device',
                life: 3000
            })
            return null
        }
        
        refreshingModes.value.add(deviceId)
        
        const mode = await modeStore.getCurrentMode(deviceId, device.booking.accessPassword)
        
        if (mode) {
            // extender_connect — роутер не терять (сервер вернул его вместе с режимом)
            const prev = modeStore.getDeviceModeInfo(deviceId)
            modeStore.currentMode[deviceId] = {
                mode: mode,
                routerId: mode === 'extender_connect' ? (prev?.routerId || null) : null,
                updatedAt: Date.now()
            }
            
            if (modeStore.saveToLocalStorage) {
                modeStore.saveToLocalStorage()
            }
        }
        
        modeDisplayCache.value.forEach((value, key) => {
            if (key.startsWith(`${deviceId}_`)) {
                modeDisplayCache.value.delete(key)
            }
        })
        
        await nextTick()
        safeUpdateTable()
        
        toast.add({
            severity: 'success',
            summary: 'Mode Refreshed',
            detail: `Device mode: ${mode}`,
            life: 3000
        })
        
        return mode
    } catch (error) {
        toast.add({
            severity: 'error',
            summary: 'Refresh Failed',
            detail: error.message,
            life: 4000
        })
        return null
    } finally {
        refreshingModes.value.delete(deviceId)
    }
}

const isRefreshingMode = (deviceId) => refreshingModes.value.has(deviceId)

// Адреса для браузера: при входе через Authentik — через NPM (поддомены)
const authStore = useAuthStore()
const webUrlOf = (device) => deviceWebUrl(device, authStore.info)
const vncUrlOf = (device) => deviceVncUrl(device, authStore.info)

const openVnc = (device) => {
    const params = `scrollbars=no,resizable=no,status=no,location=no,toolbar=no,menubar=no,width=900,height=600,left=200,top=100`
    openDeviceWindow(vncUrlOf(device), device.hwId, params)
    const debianPassword = 'password'
    toast.add({
        severity: 'info',
        summary: 'VNC Connection',
        detail: `VNC connection established. Password: ${debianPassword}`,
        life: 5000
    })
    if (navigator.clipboard) {
        navigator.clipboard.writeText(debianPassword)
    }
}

const openDeviceInterface = (device) => {
    if (!device.URL) {
        toast.add({
            severity: 'warn',
            summary: 'Not Available',
            detail: 'Device interface URL is not available',
            life: 3000
        })
        return
    }
    
    if (device.devicePassword) {
        openDeviceWindow(webUrlOf(device), '_blank')
        toast.add({
            severity: 'info',
            summary: 'Device Interface',
            detail: `Opening ${device.hwId} interface`,
            life: 2000
        })
        return
    }
    
    passwordDialogDevice.value = device
    pendingDeviceUrl.value = webUrlOf(device)
    passwordDialogMode.value = 'open'
    newPassword.value = ''
    passwordError.value = ''
    showPasswordDialog.value = true
}

const openChangePasswordDialog = (device) => {
    passwordDialogDevice.value = device
    pendingDeviceUrl.value = null
    passwordDialogMode.value = 'change'
    newPassword.value = ''
    passwordError.value = ''
    showPasswordDialog.value = true
}

// ========== Forget Password ==========
// device:clearPassword: пароль удаляется из devices.json, пароль брони
// помечается недействительным (passwordInvalidated) — статус «Unknown».
// На самом устройстве пароль не меняется.
const isForgettingPassword = ref(false)

const hasKnownPassword = (device) => !!(device?.devicePassword ||
    (device?.booking?.accessPassword && !device.booking.passwordInvalidated))

const forgetDevicePassword = async () => {
    const device = passwordDialogDevice.value
    if (!device) return
    if (!window.confirm(`Forget the saved password of ${device.hwId}?\n\n` +
        'It is removed from the device config and the booking; the password becomes Unknown. ' +
        'The password on the device itself is not changed.')) return
    isForgettingPassword.value = true
    try {
        await new Promise((resolve, reject) => {
            socket.emit('device:clearPassword', device.id, (response) => {
                if (response?.success) resolve(response)
                else reject(new Error(response?.error || 'Failed to forget password'))
            })
        })
        toast.add({ severity: 'success', summary: 'Password Forgotten', detail: `${device.hwId}: password is now Unknown`, life: 4000 })
        closePasswordDialog()
    } catch (error) {
        toast.add({ severity: 'error', summary: 'Forget Password Failed', detail: error.message, life: 5000 })
    } finally {
        isForgettingPassword.value = false
    }
}

// Открыть веб без пароля: пароль в портале не задаётся и не меняется
const openWithoutPassword = () => {
    const device = passwordDialogDevice.value
    const url = pendingDeviceUrl.value || (device && webUrlOf(device))
    closePasswordDialog()
    if (!url || url === 'null' || url === 'undefined') {
        toast.add({ severity: 'error', summary: 'Error', detail: 'Invalid device URL', life: 3000 })
        return
    }
    openDeviceWindow(url, '_blank')
    toast.add({
        severity: 'info',
        summary: 'Device Interface',
        detail: `Opening ${device?.hwId || 'device'} interface without a password`,
        life: 3000
    })
}

const closePasswordDialog = () => {
    showPasswordDialog.value = false
    passwordDialogDevice.value = null
    pendingDeviceUrl.value = null
    passwordDialogMode.value = 'open'
    newPassword.value = ''
    passwordError.value = ''
    isSavingPassword.value = false
}

const validatePassword = (password) => {
    if (password.length < 8) {
        return 'Password must be at least 8 characters'
    }
    
    const weakPasswords = [
        '12345678', '123456789', 'password', 'admin', 'admin123',
        'qwerty123', '11111111', '00000000', 'abcdefgh', 'letmein'
    ]
    
    if (weakPasswords.includes(password.toLowerCase())) {
        return 'Password is too weak. Please choose a stronger password'
    }
    
    return null
}

// 🔑 Пароль для «Use Booking Password»: пароль брони, а после reset
// (passwordInvalidated — пароль брони мёртв) — Today-пароль дня
const isSuggestingTodayPassword = computed(() => {
    const booking = passwordDialogDevice.value?.booking
    return !!booking?.passwordInvalidated || !booking?.accessPassword
})

const suggestedBookingPassword = computed(() => {
    return isSuggestingTodayPassword.value
        ? todayPassword?.value || ''
        : passwordDialogDevice.value.booking.accessPassword
})

const useBookingPassword = () => {
    let password = suggestedBookingPassword.value
    if (password) {
        if (typeof password === 'string') {
            password = password.replace(/^["']|["']$/g, '').trim()
        }
        copyToClipboard(password, 'Booking Password')
        savePasswordAndOpen(password)
    }
}

const savePasswordAndOpen = async (password) => {
    isSavingPassword.value = true
    
    try {
        let cleanPassword = password
        if (typeof cleanPassword === 'string') {
            cleanPassword = cleanPassword.replace(/^["']|["']$/g, '').trim()
        }
        
        await new Promise((resolve, reject) => {
            socket.emit('device:setPassword', {
                deviceId: passwordDialogDevice.value.id,
                password: cleanPassword
            }, (response) => {
                if (response?.success) {
                    resolve(response)
                } else {
                    reject(new Error(response?.error || 'Failed to save password'))
                }
            })
        })
        
        passwordDialogDevice.value.devicePassword = cleanPassword
        
        const changeOnly = isChangePasswordMode.value
        const deviceName = passwordDialogDevice.value.hwId || 'device'
        const urlToOpen = pendingDeviceUrl.value || webUrlOf(passwordDialogDevice.value)
        
        closePasswordDialog()
        
        if (changeOnly) {
            toast.add({
                severity: 'success',
                summary: 'Password Updated',
                detail: `Password for ${deviceName} updated in the portal`,
                life: 3000
            })
            safeUpdateTable()
            return
        }
        
        if (urlToOpen && urlToOpen !== 'null' && urlToOpen !== 'undefined') {
            openDeviceWindow(urlToOpen, '_blank')
        } else {
            toast.add({
                severity: 'error',
                summary: 'Error',
                detail: 'Invalid device URL',
                life: 3000
            })
            return
        }
        
        await copyToClipboard(cleanPassword, 'Device Password')
        
        toast.add({
            severity: 'success',
            summary: 'Password Saved',
            detail: `Password for ${deviceName} saved and copied to clipboard`,
            life: 3000
        })
        
        safeUpdateTable()
        
    } catch (error) {
        console.error('❌ Failed to save password:', error)
        toast.add({
            severity: 'error',
            summary: 'Error',
            detail: error.message || 'Failed to save password',
            life: 3000
        })
    } finally {
        isSavingPassword.value = false
    }
}

const saveAndOpenInterface = () => {
    const validationError = isChangePasswordMode.value
        ? (newPassword.value.length < minPasswordLength.value ? `Password must be at least ${minPasswordLength.value} characters` : null)
        : validatePassword(newPassword.value)
    if (validationError) {
        passwordError.value = validationError
        return
    }
    
    passwordError.value = ''
    savePasswordAndOpen(newPassword.value)
}

const handleInitialization = async (device) => {
    if (!device) {
        toast.add({ severity: 'warn', summary: 'No Device', detail: 'No device selected', life: 3000 })
        return
    }
    
    // ✅ ПРАВИЛЬНЫЙ ПРИОРИТЕТ ПАРОЛЕЙ:
    // 1. Сохраненный пароль из конфига (devicePassword)
    // 2. Пароль из бронирования (booking.accessPassword)
    // 3. Daily password (todayPassword)
    const password = device.devicePassword || device.booking?.accessPassword || todayPassword.value
    
    if (!password) {
        toast.add({ severity: 'error', summary: 'No Password', detail: 'Device password is not available', life: 3000 })
        return
    }
    
    // Устанавливаем операцию
    deviceActionsStore.startOperation(device.id, 'initializing')
    
    // Один toast в начале
    toast.add({ severity: 'info', summary: 'Initialization Started', detail: `Initializing ${device.hwId}...`, life: 3000 })
    
    try {
        // Сохраняем пароль в конфиг (если он изменился)
        await new Promise((resolve, reject) => {
            socket.emit('device:setPassword', {
                deviceId: device.id,
                password: password
            }, (response) => {
                if (response?.success) resolve(response)
                else reject(new Error(response?.error || 'Failed to save password'))
            })
        })
        
        // Сохраняем пароль локально
        device.devicePassword = password
        
        // Копируем в буфер обмена без toast
        try {
            if (navigator && navigator.clipboard && navigator.clipboard.writeText) {
                await navigator.clipboard.writeText(password)
            }
        } catch (e) {}
        
        // Данные для инициализации
        const requestData = {
            deviceId: device.id,
            url: `${device.checkUrl}/rci/`,
            body: [
                { "eula": { "accept": {} }},
                {"dpn": {"accept": {}}},
                {"easyconfig": {"disable": true}},
                {"user":{"password":{"plain":{"name":"admin","password": password}}}},
                {"user":{"password":{"name":"admin","password": password}}},
                {"system": {"configuration": {"save": true}}}
            ]
        }
        
        socket.emit('device:init', requestData, (response) => {
            deviceActionsStore.finishOperation(device.id)
            
            if (response?.success || response?.status === 'ok') {
                toast.add({ 
                    severity: 'success', 
                    summary: 'Initialization Complete', 
                    detail: `${device.hwId} initialized. Password copied to clipboard.`, 
                    life: 4000 
                })
            } else {
                toast.add({ 
                    severity: 'error', 
                    summary: 'Initialization Failed', 
                    detail: response?.error || 'Unknown error', 
                    life: 5000 
                })
            }
        })
        
        safeUpdateTable()
        
    } catch (error) {
        console.error('❌ Initialization error:', error)
        deviceActionsStore.finishOperation(device.id)
        
        toast.add({ 
            severity: 'error', 
            summary: 'Initialization Failed', 
            detail: error.message || 'Failed to initialize device', 
            life: 5000 
        })
    }
}

const handleOpenWanModal = (device) => {
    emit('open-modal', device, 'wanTypes')
}

const handleFirmwareUpdated = (data) => {
    const device = deviceStore.bookedDevices.find(d => d.id === data.deviceId)
    if (device) {
        device.firmwareVersion = data.version
    }
}

const collapseSection = () => {
    deviceStore.collapseBookedSection()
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

const formatEndTime = (expiresAt) => {
    if (!expiresAt) return 'Unknown'
    return new Date(expiresAt * 1000).toLocaleString()
}

const formatDuration = (seconds) => {
    const hours = Math.floor(seconds / 3600)
    const minutes = Math.floor((seconds % 3600) / 60)
    if (hours > 0 && minutes > 0) return `${hours}h ${minutes}m`
    else if (hours > 0) return `${hours}h`
    else return `${minutes}m`
}

const checkAllFirmwares = async (showToast = false) => {
    const onlineBookedDevices = deviceStore.bookedDevices.filter(d => d.statusCode === 200 && !isRival(d))
    if (onlineBookedDevices.length === 0) return
    
    try {
        const passwords = {}
        onlineBookedDevices.forEach(device => {
            let password = device.devicePassword
            if (!password && device.booking?.isBooked && 
                device.booking?.bookedBy === deviceStore.currentUserId && 
                device.booking?.accessPassword) {
                password = device.booking.accessPassword
            }
            if (!password) {
                password = todayPassword.value
            }
            passwords[device.id] = password
        })
        
        const deviceIds = onlineBookedDevices.map(d => d.id)
        
        await firmwareStore.checkMultipleFirmwares(deviceIds, passwords, false)
        
    } catch (error) {
        console.error('❌ Batch firmware check failed:', error)
    }
}

// 🔧 Debounce batch firmware: 4+ триггера ((mount, booking-цикл, came online,
// ручная кнопка) раньше могли запустить до 3-4 серий подряд. Теперь любое
// число триггеров в окне BATCH_DEBOUNCE_MS = один batch с последним снапшотом
const BATCH_DEBOUNCE_MS = 5000
let batchCheckTimeout = null
let batchCheckManual = false

const scheduleBatchFirmwareCheck = (manual = false) => {
    batchCheckManual = batchCheckManual || manual   // ручной вызов — приоритет
    if (batchCheckTimeout) clearTimeout(batchCheckTimeout)
    batchCheckTimeout = setTimeout(() => {
        const wasManual = batchCheckManual
        batchCheckTimeout = null
        batchCheckManual = false
        checkAllFirmwares(wasManual)
    }, BATCH_DEBOUNCE_MS)
}

let updateTimeout = null
let lastTableUpdate = 0

const safeUpdateTable = () => {
    if (!isMounted.value) return
    
    if (updateTimeout) clearTimeout(updateTimeout)
    updateTimeout = setTimeout(() => {
        tableKey.value += 1
    }, 30)
}

let isProcessingChanges = false

const copyAllDetails = (device) => {
    const sections = [
        '=== BASIC INFORMATION ===',
        `Name: ${device.shortName}`,
        `HW ID: ${device.hwId}`,
        `Type: ${device.type}`,
        `Country: ${device.country || 'N/A'}`,
        '',
        '=== TECHNICAL INFORMATION ===',
        `MAC Address: ${device.macAddress || 'N/A'}`,
        `Servicetag: ${device.servicetag || 'N/A'}`,
        `Serial Number: ${device.serialNumber || 'N/A'}`,
        '',
        '=== NETWORK INFORMATION ===',
        `IP Address: ${device.ip || 'N/A'}`,
        `Check URL: ${device.checkUrl || 'N/A'}`,
        `VNC URL: ${vncUrlOf(device) || 'N/A'}`,
        `SSH Container: ${device.sshContainer || 'N/A'}`,
        '',
        '=== PORTS & CONFIGURATION ==='
    ]

    const portFields = [
        { label: 'Console Port', value: device.consolePort },
        { label: 'Reset Port', value: device.resetPort },
        { label: 'Reboot Port', value: device.rebootPort },
        { label: 'VLAN Local', value: device.vlanLocal },
        { label: 'Switch ID', value: device.switchID },
        { label: 'WAN Port', value: device.switchPortWan },
        { label: 'WAN Port 2', value: device.switchPortWanSecondary },
        { label: 'WAN 2 Switch ID', value: device.switchIDWanSecondary },
        { label: 'LAN Port', value: device.switchPortLan },
        { label: 'Jerome ID', value: device.jeromeID },
        { label: 'Console ID', value: device.consoleID }
    ]

    portFields.forEach(field => {
        if (field.value) {
            sections.push(`${field.label}: ${field.value}`)
        }
    })

    const details = sections.join('\n')
    copyToClipboard(details, 'All Device Details')
}

watch(
    () => deviceActionsStore.operationChanges,
    (newChanges, oldChanges) => {
        if (isProcessingChanges) return
        const hasRealChanges = newChanges.started.length > 0 || newChanges.finished.length > 0
        if (hasRealChanges) {
            isProcessingChanges = true
            nextTick(() => {
                deviceActionsStore.processOperationChanges()
                isProcessingChanges = false
            })
        }
    },
    { deep: true, flush: 'post' }
)

const showDeviceDetails = (device) => {
    selectedDevice.value = device
    showDetailsDialog.value = true
}

const copyToClipboard = async (text, fieldName = 'Text') => {
    if (!text) return
    
    let valueToCopy = text
    if (typeof text === 'object' && text !== null) {
        valueToCopy = text.password || text.value || JSON.stringify(text)
    }
    
    if (typeof valueToCopy === 'string') {
        valueToCopy = valueToCopy.replace(/^["']|["']$/g, '')
    }
    
    let copied = false  // ✅ Добавляем переменную
    
    try {
        if (navigator && navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(String(valueToCopy))
            copied = true  // ✅ Устанавливаем в true
        } else {
            const textArea = document.createElement('textarea')
            textArea.value = String(valueToCopy)
            textArea.style.position = 'fixed'
            textArea.style.opacity = '0'
            document.body.appendChild(textArea)
            textArea.select()
            document.execCommand('copy')
            document.body.removeChild(textArea)
            copied = true  // ✅ Устанавливаем в true
        }
    } catch (err) {
        try {
            const textArea = document.createElement('textarea')
            textArea.value = String(valueToCopy)
            textArea.style.position = 'fixed'
            textArea.style.opacity = '0'
            document.body.appendChild(textArea)
            textArea.select()
            document.execCommand('copy')
            document.body.removeChild(textArea)
            copied = true  // ✅ Устанавливаем в true
        } catch (fallbackErr) {
            console.error('❌ Failed to copy:', fallbackErr)
        }
    }
    
    // ✅ Теперь переменная copied существует
    if (copied) {
        toast.add({
            severity: 'success',
            summary: 'Copied!',
            detail: `${fieldName} copied to clipboard`,
            life: 2000
        })
    }
}
watch(
    () => modeStore.currentMode,
    (newModes) => {
        if (!isMounted.value) return
        
        const deviceCount = Object.keys(newModes).length
        if (deviceCount === 0) return
        
        modeDisplayCache.value.clear()
        
        if (updateTimeout) clearTimeout(updateTimeout)
        updateTimeout = setTimeout(() => {
            if (isMounted.value) {
                tableKey.value += 1
            }
        }, 50)
    },
    { deep: true, flush: 'post' }
)
let prevBookedIds = new Set()
watch(() => deviceStore.bookedDevices.length, (newLength, oldLength) => {
  if (!isMounted.value) return
  const currentIds = new Set(deviceStore.bookedDevices.map(d => String(d.id)))
  if (newLength > oldLength && newLength > 0) {
    // 🔧 Л4б: запрашиваем только РЕАЛЬНО новые брони. Снапшот обновляется на
    // КАЖДОМ изменении длины (включая release) — иначе повторное бронирование
    // того же устройства пропустилось бы
    deviceStore.bookedDevices.forEach(device => {
      if (device.rebootPort && !prevBookedIds.has(String(device.id))) {
        deviceActionsStore.requestPowerStatus(device.id).catch(() => {})
      }
    })
    scheduleBatchFirmwareCheck()
    safeUpdateTable()
  }
  prevBookedIds = currentIds
})

onMounted(() => {
    prevBookedIds = new Set(deviceStore.bookedDevices.map(d => String(d.id)))
    startTimer()
    isMounted.value = true
    consoleStore.restoreConsoleState()
    unsubscribeModeUpdates = modeStore.listenForModeUpdates((data) => {
        if (isMounted.value) {
            setTimeout(() => {
                if (isMounted.value) safeUpdateTable()
            }, 0)
        }
    })
    
    if (deviceStore.bookedDevices.length > 0) {
        scheduleBatchFirmwareCheck()
    }
})

watch(
    () => deviceStore.bookedDevices.map(d => ({ id: d.id, status: d.statusCode })),
    (newStatuses, oldStatuses) => {
        if (!isMounted.value || !oldStatuses) return
        
        const becameOnline = []
        for (let i = 0; i < newStatuses.length; i++) {
            const oldStatus = oldStatuses.find(s => s.id === newStatuses[i].id)
            if (oldStatus && oldStatus.status !== 200 && newStatuses[i].status === 200) {
                becameOnline.push(newStatuses[i].id)
            }
        }
        
        if (becameOnline.length > 0) {
            scheduleBatchFirmwareCheck()
        }
    },
    { deep: true }
)

onUnmounted(() => {
    if (timerInterval) {
        clearInterval(timerInterval)
        timerInterval = null
    }
    if (updateTimeout) {
        clearTimeout(updateTimeout)
        updateTimeout = null
    }
    if (unsubscribeModeUpdates) {
        unsubscribeModeUpdates()
        unsubscribeModeUpdates = null
    }
    isMounted.value = false
})
</script>

<style scoped>
.vm-btn-wrap {
    position: relative;
    display: inline-flex;
}

:deep(.vm-action-btn.p-button.p-button-outlined) {
    color: #0d9488;
    border-color: #0d9488;
}

:deep(.vm-action-btn.p-button.p-button-outlined:enabled:hover) {
    background: rgba(13, 148, 136, 0.08);
    color: #0f766e;
    border-color: #0f766e;
}

.vm-btn-badge {
    position: absolute;
    top: -4px;
    right: -4px;
    min-width: 1.1rem;
    height: 1.1rem;
    line-height: 1.1rem;
    font-size: 0.65rem;
    pointer-events: none;
}

.na-cell {
    display: flex;
    justify-content: center;
    align-items: center;
}

.rival-tag {
    margin-left: 0.4rem;
    font-size: 0.65rem;
    padding: 0.1rem 0.4rem;
    vertical-align: middle;
}

/* Основные стили */
.common-section-header {
    display: grid;
    grid-template-columns: 1fr auto; 
    align-items: center;
    padding: 1rem 1.5rem;
    background: var(--surface-card);
    border-bottom: 1px solid var(--surface-border);
    gap: 1rem;
}

.header-left {
    display: flex;
    align-items: center;
    min-width: 0; 
}

.header-right {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    justify-content: flex-end;
    flex-wrap: wrap;
    /* высота p-button-sm с рамкой (42px): шапка не прыгает, когда появляются
       кнопки выбранных устройств или Release All (иначе — только иконка, 38px) */
    min-height: 2.625rem;
}

@media (max-width: 768px) {
    .common-section-header {
        /* правая часть (кнопки, в т.ч. массовые Reboot/Reset) — в оставшуюся
           ширину с переносом, а не шире экрана */
        grid-template-columns: minmax(0, max-content) minmax(0, 1fr);
        gap: 0.5rem;
        padding: 0.75rem 1rem;
    }
    
    .header-right {
        gap: 0.5rem;
    }
    
    .header-right .p-button {
        font-size: 0.75rem;
        padding: 0.4rem 0.6rem;
    }
}

@media (max-width: 480px) {
    .common-section-header {
        grid-template-columns: 1fr;
        gap: 0.5rem;
        justify-items: center;
        text-align: center;
        padding: 0.5rem 0.75rem;
    }
    
    .header-right {
        justify-content: center;
        width: 100%;
        gap: 0.4rem;
    }
    
    .header-right .p-button {
        font-size: 0.7rem;
        padding: 0.3rem 0.5rem;
    }
    
    .header-right .p-button .p-button-label {
        display: none;
    }
    
    .header-right .p-button .p-button-icon {
        font-size: 0.9rem;
    }
}

.booked-devices-section {
    background: var(--surface-card);
    border-radius: 12px;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.1);
    margin-bottom: 1rem;
    border: 1px solid var(--surface-border);
    overflow: hidden;
}

.booked-devices-section:hover {
    box-shadow: 0 10px 15px -3px rgba(0, 0, 0, 0.1), 0 4px 6px -2px rgba(0, 0, 0, 0.05);
}

.time-left-container {
    display: flex;
    align-items: center;
    gap: 0.25rem;
    flex-wrap: wrap;
    justify-content: center;
}

.time-chip {
    font-size: 0.7rem;
    min-width: 100px;
    height: 1.8rem;
    justify-content: center;
    padding: 0.2rem 0.5rem !important;
}

.time-chip.badge-style {
    border: none !important;
    font-weight: 600 !important;
    font-size: 0.7rem !important;
    padding: 0.25rem 0.6rem !important;
    border-radius: 20px !important;
    box-shadow: 0 2px 4px rgba(0, 0, 0, 0.1) !important;
}

.time-chip.badge-style.time-plenty {
    background: linear-gradient(135deg, #10b981, #059669) !important;
    color: white !important;
}

.time-chip.badge-style.time-warning {
    background: linear-gradient(135deg, #f59e0b, #d97706) !important;
    color: white !important;
}

.time-chip.badge-style.time-critical {
    background: linear-gradient(135deg, #ef4444, #dc2626) !important;
    color: white !important;
}

.extend-btn {
    width: 1.8rem !important;
    height: 1.8rem !important;
    border-width: 2px !important;
    min-width: auto !important;
    padding: 0 !important;
}

/* Стили для actions */
.actions-container {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem;
    justify-content: center;
    align-items: center;
    width: 100%;
    max-width: 100%;
}

.action-btn {
    width: 2rem !important;
    height: 2rem !important;
    min-width: auto !important;
    padding: 0 !important;
    font-size: 0.8rem !important;
    flex-shrink: 0;
}

.action-btn .p-button-icon {
    font-size: 0.8rem !important;
}

.release-btn {
    width: 2rem !important;
    height: 2rem !important;
    min-width: auto !important;
    padding: 0 !important;
    font-size: 0.8rem !important;
    flex-shrink: 0;
    border-width: 2px !important;
}

/* Floating Quick Actions Panel */
.quick-actions-panel {
    min-width: 320px;
    max-width: 400px;
}

.quick-actions-panel :deep(.p-overlaypanel-content) {
    padding: 0.75rem;
}

.quick-actions-container {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
}

.quick-actions-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding-bottom: 0.5rem;
    border-bottom: 1px solid var(--surface-border);
}

.quick-actions-grid {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 0.5rem;
}

.quick-action-btn {
    width: 100% !important;
    font-size: 0.8rem !important;
    padding: 0.4rem 0.6rem !important;
    justify-content: flex-start !important;
    gap: 0.5rem !important;
}

.release-quick-btn {
    grid-column: span 2;
    font-weight: 600 !important;
}

.common-device-info-container {
    cursor: default;
    transition: background-color 0.2s;
}
.common-device-info-container.quick-actions-trigger {
    cursor: pointer;
}

.common-device-info-container.quick-actions-trigger:hover {
    background-color: var(--surface-hover);
    border-radius: 6px;
}

@media (max-width: 768px) {
    .actions-container {
        gap: 0.2rem;
    }
    
    .action-btn {
        width: 1.8rem !important;
        height: 1.8rem !important;
        font-size: 0.7rem !important;
    }
    
    .release-btn {
        width: 1.8rem !important;
        height: 1.8rem !important;
        font-size: 0.7rem !important;
    }
    
    .quick-actions-panel {
        min-width: 280px;
        max-width: 90vw;
    }
    
    .quick-actions-grid {
        gap: 0.35rem;
    }
    
    .quick-action-btn {
        font-size: 0.75rem !important;
        padding: 0.35rem 0.5rem !important;
    }
}

@media (max-width: 480px) {
    .actions-container {
        gap: 0.15rem;
    }
    
    .action-btn {
        width: 1.6rem !important;
        height: 1.6rem !important;
        font-size: 0.65rem !important;
    }
    
    .release-btn {
        width: 1.6rem !important;
        height: 1.6rem !important;
        font-size: 0.65rem !important;
    }
    
    .quick-actions-panel {
        min-width: 260px;
    }
    
    .quick-actions-grid {
        gap: 0.3rem;
    }
    
    .quick-action-btn {
        font-size: 0.7rem !important;
        padding: 0.3rem 0.4rem !important;
    }
}
.booking-password-invalid {
    border: 1px solid var(--yellow-500);
    background: var(--yellow-50) !important;
}

/* Стили для диалогов */
.responsive-dialog :deep(.p-dialog) {
    max-width: 95vw !important;
}

.responsive-dialog :deep(.p-dialog-content) {
    padding: 0.75rem 1rem !important;
}

.responsive-dialog :deep(.p-dialog-footer) {
    padding: 0.75rem 1rem !important;
}

.dialog-footer {
    display: flex;
    justify-content: flex-end;
    gap: 0.5rem;
    flex-wrap: wrap;
    width: 100%;
}

.dialog-footer .p-button {
    min-width: 80px;
    flex: 0 1 auto;
}

.dialog-footer-three .p-button {
    min-width: 90px;
}

@media (max-width: 768px) {
    .responsive-dialog :deep(.p-dialog) {
        max-width: 95vw !important;
        margin: 0.5rem !important;
    }
    
    .responsive-dialog :deep(.p-dialog-content) {
        padding: 0.75rem !important;
    }
    
    .dialog-footer {
        flex-direction: column;
        width: 100%;
        gap: 0.4rem;
    }
    
    .dialog-footer .p-button {
        width: 100%;
        min-width: unset;
        justify-content: center;
    }
    
    .dialog-footer-three .p-button {
        width: 100%;
        min-width: unset;
    }
    
    .confirmation-content {
        flex-direction: column;
        text-align: center;
        padding: 0.5rem;
    }
    
    .confirmation-content i {
        margin-right: 0;
        margin-bottom: 0.75rem;
    }
}

@media (max-width: 480px) {
    .responsive-dialog :deep(.p-dialog) {
        max-width: 98vw !important;
        margin: 0.25rem !important;
    }
    
    .responsive-dialog :deep(.p-dialog-content) {
        padding: 0.5rem !important;
    }
    
    .responsive-dialog :deep(.p-dialog-header) {
        padding: 0.5rem 0.75rem !important;
    }
    
    .responsive-dialog :deep(.p-dialog-title) {
        font-size: 1rem !important;
    }
    
    .dialog-footer .p-button {
        font-size: 0.8rem !important;
        padding: 0.4rem 0.6rem !important;
    }
}

/* Стили для поля пароля */
.password-input-wrapper {
    width: 100%;
    position: relative;
}

.custom-password-input {
    width: 100% !important;
    display: block !important;
}

.custom-password-input :deep(.p-password) {
    width: 100% !important;
    display: block !important;
}

.custom-password-input :deep(.p-password-input) {
    width: 100% !important;
    padding-right: 3rem !important;
    box-sizing: border-box !important;
}

.custom-password-input :deep(.p-password-panel) {
    width: 100% !important;
}

.custom-password-input :deep(.p-input-icon-right),
.custom-password-input :deep(.p-password-toggle-icon) {
    position: absolute !important;
    right: 10px !important;
    top: 50% !important;
    transform: translateY(-50%) !important;
    z-index: 10 !important;
    cursor: pointer !important;
    color: #6c757d !important;
    font-size: 1.1rem !important;
}

.booking-password-container {
    width: 100%;
}

.booking-password-container .flex {
    flex-wrap: wrap;
}

.booking-password-container .font-mono {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.password-dialog-content .field {
    margin-bottom: 1rem;
}

/* Остальные стили */
.confirmation-content {
    display: flex;
    align-items: center;
    padding: 1rem;
}

.confirmation-content i {
    margin-right: 1rem;
}

.extend-content {
    padding: 0.5rem 0;
}

.current-time {
    padding: 1rem;
    background: var(--surface-50);
    border-radius: 6px;
    border-left: 4px solid var(--primary-color);
}

.end-time {
    font-size: 1.1rem;
    color: var(--primary-color);
    font-weight: 600;
    margin-top: 0.25rem;
}

.option-buttons {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
}

.custom-duration {
    padding-top: 1rem;
    border-top: 1px solid var(--surface-200);
}

.empty-state {
    display: flex;
    justify-content: center;
    padding: 2rem;
}

.power-option {
    cursor: pointer;
    transition: all 0.2s ease;
    border: 1px solid transparent;
}

.power-option:hover {
    background: var(--surface-hover) !important;
    border-color: var(--primary-300);
    transform: translateX(5px);
}

.device-list {
    max-height: 120px;
    overflow-y: auto;
    background: var(--surface-50);
    border-radius: 4px;
    padding: 0.5rem;
    border: 1px solid var(--surface-200);
}

.device-details-horizontal {
    max-height: 60vh;
    overflow-y: auto;
    padding: 0.5rem;
}

.detail-section {
    background: #f8f9fa;
    border-radius: 8px;
    padding: 1.25rem;
    margin-bottom: 1rem;
    border: 1px solid #e9ecef;
}

.detail-section h4 {
    margin: 0 0 1rem 0;
    color: #2c3e50;
    font-size: 1.1rem;
    font-weight: 600;
    border-bottom: 2px solid #3498db;
    padding-bottom: 0.5rem;
}

.horizontal-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(250px, 1fr));
    gap: 1rem;
}

.compact-grid {
    grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
    gap: 0.75rem;
}

.field-group {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
}

.field-label {
    font-weight: 600;
    color: #495057;
    font-size: 0.85rem;
    text-transform: uppercase;
    letter-spacing: 0.5px;
}

.field-value-group {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    background: white;
    padding: 0.5rem 0.75rem;
    border-radius: 6px;
    border: 1px solid #e9ecef;
    min-height: 2.5rem;
}

.field-value {
    flex: 1;
    font-family: 'Courier New', monospace;
    font-size: 0.9rem;
    color: #2c3e50;
    word-break: break-all;
}

.url-text {
    color: #0066cc;
    font-size: 0.85rem;
}

.copy-btn {
    color: #6c757d;
    padding: 0.25rem;
    min-width: auto;
    width: 2rem;
    height: 2rem;
}

.copy-btn-small {
    width: 1.6rem !important;
    height: 1.6rem !important;
    min-width: auto !important;
    padding: 0 !important;
}

.text-green-600 { color: #10b981; }
.text-gray-500 { color: #6b7280; }

:deep(.firmware-column) {
    text-align: center !important;
}

:deep(.console-open) {
    background-color: var(--primary-color) !important;
    color: white !important;
    border-color: var(--primary-color) !important;
}

:deep(.extend-btn.p-button) {
    border-radius: 50% !important;
    transition: all 0.3s ease !important;
    border: 2px solid var(--green-300) !important;
    color: var(--green-600) !important;
    background: transparent !important;
}

:deep(.extend-btn.p-button:hover) {
    background: var(--green-50) !important;
    border-color: var(--green-500) !important;
    color: var(--green-700) !important;
    transform: translateY(-2px) !important;
    box-shadow: 0 4px 8px rgba(34, 197, 94, 0.2) !important;
}

:deep(.pi-circle-fill.power-on) {
    background: linear-gradient(135deg, #10b981, #059669) !important;
    -webkit-background-clip: text !important;
    -webkit-text-fill-color: transparent !important;
    background-clip: text !important;
    font-size: 0.75rem;
}

:deep(.pi-circle-fill.power-off) {
    color: #9ca3af !important;
    font-size: 0.75rem;
}

@media (max-width: 768px) {
    :deep(.p-tooltip) {
        font-size: 0.75rem;
        max-width: 200px;
    }
    
    .horizontal-grid {
        grid-template-columns: 1fr;
        gap: 0.75rem;
    }
    
    .compact-grid {
        grid-template-columns: repeat(2, 1fr);
    }
    
    .detail-section {
        padding: 0.75rem;
    }
}

@media (max-width: 480px) {
    .compact-grid {
        grid-template-columns: 1fr;
    }
    
    .field-value-group {
        padding: 0.5rem;
    }
    
    .detail-section {
        padding: 0.5rem;
    }
    
    .detail-section h4 {
        font-size: 0.95rem;
    }
    
    .device-list {
        max-height: 80px;
    }
    
    .confirmation-content {
        flex-direction: column;
        text-align: center;
    }
    
    .confirmation-content i {
        margin-bottom: 1rem;
        margin-right: 0;
    }
}
.bulk-ops-count {
    font-size: 0.85rem;
    color: var(--text-color-secondary);
    margin-right: 0.25rem;
}

.bulk-ops-list {
    display: flex;
    flex-wrap: wrap;
    gap: 0.35rem;
    max-height: 140px;
    overflow-y: auto;
}
.hw-switch-line {
    line-height: 1;
    margin-top: 0.15rem;
}

.hw-switch-line .rival-tag {
    margin-left: 0;
}
/* «⋯» — только без мыши (сенсорный экран): с мышью меню по правому клику */
.more-touch-btn {
    display: none !important;
}
@media (hover: none) {
    .more-touch-btn {
        display: inline-flex !important;
    }
}
/* Обёртка для долгого нажатия — в раскладке не участвует */
.booked-table-touch {
    display: contents;
}
/* Выбор строки кликом */
.booked-devices-table :deep(tbody > tr.row-selectable) {
    cursor: pointer;
}
.booked-devices-table :deep(tbody > tr.row-bulk-selected > td) {
    background: color-mix(in srgb, var(--primary-color, #3b82f6) 9%, transparent) !important;
}
.booked-devices-table :deep(tbody > tr.row-bulk-selected > td:first-child) {
    box-shadow: inset 3px 0 0 var(--primary-color, #3b82f6);
}
/* Сенсорные: долгое нажатие открывает меню, а не выделение текста / выноску iOS */
@media (hover: none) {
    .booked-devices-table :deep(tbody > tr) {
        -webkit-touch-callout: none;
        -webkit-user-select: none;
        user-select: none;
    }
}
.vm-count-btn {
    height: 2rem !important;
    padding: 0 0.6rem !important;
    font-size: 0.75rem !important;
    gap: 0.3rem;
    color: #0f766e !important;
    border-color: #0f766e !important;
}
.actions-hint-icon {
    font-size: 0.75rem;
    opacity: 0.6;
    margin-left: 0.2rem;
}
:global(.row-context-menu .cm-device-header .p-menuitem-text) {
    font-weight: 700;
}
:global(.row-context-menu .cm-group-header .p-menuitem-text) {
    font-size: 0.7rem;
    text-transform: uppercase;
    letter-spacing: 0.04em;
}
/* заголовки — неактивные пункты, но не бледные (обычные неактивные — бледные) */
:global(.row-context-menu .cm-device-header.p-disabled),
:global(.row-context-menu .cm-group-header.p-disabled) {
    opacity: 1;
}
:global(.row-context-menu .cm-group-header .p-menuitem-icon),
:global(.row-context-menu .cm-device-header) {
    cursor: default;
}

/* Проверка проброса: экстендер не отвечает — кнопка пульсирует */
.forward-alert {
    animation: forward-pulse 1.4s ease-in-out infinite;
    border-color: #f59e0b !important;
    color: #d97706 !important;
}
@keyframes forward-pulse {
    0%, 100% { box-shadow: 0 0 0 0 rgba(245, 158, 11, 0.55); }
    50% { box-shadow: 0 0 0 8px rgba(245, 158, 11, 0); }
}
.forward-reservation {
    padding: 0.6rem 0.75rem;
    border: 1px solid var(--surface-300, #dee2e6);
    border-radius: 8px;
    background: var(--surface-50, #f8f9fa);
}
.forward-steps {
    list-style: none;
    padding: 0;
    margin: 0;
}
.forward-steps li {
    display: flex;
    gap: 0.5rem;
    align-items: flex-start;
    padding: 0.3rem 0;
    line-height: 1.35;
}
.forward-steps li i {
    margin-top: 0.15rem;
}

/* «More ▾» — той же высоты и обводки, что круглые action-btn */
.more-btn {
    height: 2rem !important;
    padding: 0 0.7rem !important;
    border-radius: 1rem !important;
    font-size: 0.8rem !important;
    font-weight: 600;
    gap: 0.35rem;
    flex-shrink: 0;
}

.more-btn .p-button-icon {
    font-size: 0.7rem !important;
}

/* Выпадающее меню «More» в стиле таблицы */
:global(.actions-more-menu.p-menu) {
    min-width: 15rem;
    padding: 0.35rem 0;
    border: 1px solid var(--surface-200);
    border-radius: 10px;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.12);
}

:global(.actions-more-menu .p-submenu-header) {
    padding: 0.45rem 1rem 0.2rem;
    font-size: 0.7rem;
    font-weight: 700;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: var(--text-color-secondary);
    background: transparent;
}

:global(.actions-more-menu .p-menuitem-link) {
    padding: 0.5rem 1rem;
    font-size: 0.875rem;
}

:global(.actions-more-menu .p-menuitem-icon) {
    color: var(--primary-color);
    width: 1.1rem;
}

</style>