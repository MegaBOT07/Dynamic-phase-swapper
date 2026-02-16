/**
 * Multi-Phase Control Board (MCB) System
 * Complete JavaScript implementation with state machine for inverter switching logic
 *
 * Modified: Phase selection supports modes:
 *  - HIGHEST_POWER_THEN_LOWEST_VOLTAGE (default)
 *  - HIGHEST_POWER
 *  - LOWEST_VOLTAGE
 *
 * Behavior "highest consumption to lowest voltage switching" implemented as:
 *  pick phase with highest power; if multiple candidates or near-equal, choose the one
 *  among them with lowest voltage.
 */

class MCBSystem {
    constructor() {
        // System Configuration Variables (easily editable)
        this.config = {
            BOOT_TIME_MS: 60000,        // 1 minute boot time
            SWITCH_DELAY_MS: 60000,     // 1 minute safety delay
            HYSTERESIS_THRESHOLD_W: 10, // 10W hysteresis threshold
            VOLTAGE_MIN_V: 218,         // Minimum allowed voltage (inclusive)
            VOLTAGE_MAX_V: 250,         // Maximum allowed voltage (inclusive)
            WS_URL: 'ws://192.168.1.80:5000',
            // SWITCH_MODE: controls how target phase is selected
            // Options: 'HIGHEST_POWER_THEN_LOWEST_VOLTAGE', 'HIGHEST_POWER', 'LOWEST_VOLTAGE'
            SWITCH_MODE: 'HIGHEST_POWER_THEN_LOWEST_VOLTAGE'
        };

        // WebSocket integration
        this.wsConnection = {
            connected: false,
            socket: null,
            url: null
        };

        // Sidebar state
        this.sidebarCollapsed = false;

        // System States
        this.STATES = {
            BOOT: 'BOOT',
            WAIT_BOOT: 'WAIT_BOOT',
            CONNECT: 'CONNECT',
            MONITOR: 'MONITOR',
            DISCONNECT: 'DISCONNECT',
            WAIT_SWITCH: 'WAIT_SWITCH',
            EMERGENCY_STOP: 'EMERGENCY_STOP'
        };

        // Current system state
        this.currentState = this.STATES.BOOT;
        this.currentPhase = null;
        this.nextPhase = null;
        
        // Timers
        this.bootTimer = null;
        this.switchTimer = null;
        this.uiUpdateTimer = null;
        this.simulationTimer = null;
        
        // Data storage
        this.phaseData = {
            R: { voltage: 0, current: 0, power: 0, energy: 0, frequency: 0, powerFactor: 0 },
            Y: { voltage: 0, current: 0, power: 0, energy: 0, frequency: 0, powerFactor: 0 },
            B: { voltage: 0, current: 0, power: 0, energy: 0, frequency: 0, powerFactor: 0 }
        };
        
        // System statistics
        this.stats = {
            startTime: null,
            switchCount: 0,
            lastSwitchTime: null,
            totalUptime: 0
        };
        
        // Simulation state
        this.isSimulating = false;
        
        this.init();
    }

    /**
     * Initialize the system
     */
    init() {
        this.loadConfigFromUI();
        this.setupEventListeners();
        this.updateTimestamp();
        this.startUIUpdates();
        this.logMessage('System initialized and ready to start', 'info');
        this.updateSystemStatus('System Ready - Click Start to begin');
    }

    /**
     * Load configuration from UI inputs (convert seconds to milliseconds)
     */
    loadConfigFromUI() {
        // Convert seconds to milliseconds
        const bootVal = parseInt(document.getElementById('boot-time')?.value);
        const switchVal = parseInt(document.getElementById('switch-delay')?.value);
        const hystVal = parseFloat(document.getElementById('hysteresis')?.value);
        const vmin = parseFloat(document.getElementById('voltage-min')?.value);
        const vmax = parseFloat(document.getElementById('voltage-max')?.value);
        const switchModeEl = document.getElementById('switch-mode');
        const wsUrlEl = document.getElementById('ws-url');

        if (!isNaN(bootVal)) this.config.BOOT_TIME_MS = bootVal * 1000;
        if (!isNaN(switchVal)) this.config.SWITCH_DELAY_MS = switchVal * 1000;
        if (!isNaN(hystVal)) this.config.HYSTERESIS_THRESHOLD_W = hystVal;
        if (!isNaN(vmin)) this.config.VOLTAGE_MIN_V = vmin;
        if (!isNaN(vmax)) this.config.VOLTAGE_MAX_V = vmax;
        if (wsUrlEl && typeof wsUrlEl.value === 'string' && wsUrlEl.value.trim()) {
            this.config.WS_URL = wsUrlEl.value.trim();
        }
        if (switchModeEl && typeof switchModeEl.value === 'string') {
            const m = switchModeEl.value.trim();
            if (['HIGHEST_POWER_THEN_LOWEST_VOLTAGE', 'HIGHEST_POWER', 'LOWEST_VOLTAGE'].includes(m)) {
                this.config.SWITCH_MODE = m;
            } else {
                this.logMessage(`Invalid switch mode in UI: ${m} — using ${this.config.SWITCH_MODE}`, 'warning');
            }
        }

        this.logMessage(`Configuration updated: Boot=${this.config.BOOT_TIME_MS/1000}s, Switch=${this.config.SWITCH_DELAY_MS/1000}s, Hysteresis=${this.config.HYSTERESIS_THRESHOLD_W}W, Vmin=${this.config.VOLTAGE_MIN_V}V, Vmax=${this.config.VOLTAGE_MAX_V}V, Mode=${this.config.SWITCH_MODE}`, 'info');
    }

    /**
     * Setup event listeners for UI inputs
     */
    setupEventListeners() {
        // Configuration change listeners
        const bootEl = document.getElementById('boot-time');
        const switchEl = document.getElementById('switch-delay');
        const hysterEl = document.getElementById('hysteresis');
        const vminEl = document.getElementById('voltage-min');
        const vmaxEl = document.getElementById('voltage-max');
        const switchModeEl = document.getElementById('switch-mode');
        const wsUrlEl = document.getElementById('ws-url');

        if (bootEl) bootEl.addEventListener('change', () => this.loadConfigFromUI());
        if (switchEl) switchEl.addEventListener('change', () => this.loadConfigFromUI());
        if (hysterEl) hysterEl.addEventListener('change', () => this.loadConfigFromUI());
        if (vminEl) vminEl.addEventListener('change', () => this.loadConfigFromUI());
        if (vmaxEl) vmaxEl.addEventListener('change', () => this.loadConfigFromUI());
        if (switchModeEl) switchModeEl.addEventListener('change', () => this.loadConfigFromUI());
        if (wsUrlEl) wsUrlEl.addEventListener('change', () => this.loadConfigFromUI());
        
        // Modal functionality
        const modal = document.getElementById('info-modal');
        const closeBtn = document.querySelector('.close');
        
        if (closeBtn) {
            closeBtn.onclick = () => { if (modal) modal.style.display = 'none'; };
        }
        window.onclick = (event) => {
            if (event.target === modal) modal.style.display = 'none';
        };
        
        // Show system info on header click
        const headerH1 = document.querySelector('.header h1');
        if (headerH1) {
            headerH1.addEventListener('click', () => {
                this.showSystemInfo();
            });
        }
        
        // Initialize sidebar state
        this.initializeSidebar();
    }

    /**
     * Initialize sidebar functionality
     */
    initializeSidebar() {
        const toggle = document.querySelector('.sidebar-toggle');
        const panel = document.getElementById('control-panel');
        const container = document.querySelector('.container');
        
        if (toggle && panel && container) {
            // Check if sidebar should start collapsed on mobile
            if (window.innerWidth <= 1200) {
                this.toggleSidebar(true);
            }
        }
    }

    /**
     * Toggle sidebar visibility
     */
    toggleSidebar(forceCollapse = false) {
        const toggle = document.querySelector('.sidebar-toggle');
        const panel = document.getElementById('control-panel');
        const container = document.querySelector('.container');
        
        if (!toggle || !panel || !container) return;
        
        if (forceCollapse || !this.sidebarCollapsed) {
            // Collapse sidebar
            this.sidebarCollapsed = true;
            toggle.classList.add('active');
            panel.classList.add('collapsed');
            container.classList.add('sidebar-collapsed');
        } else {
            // Expand sidebar
            this.sidebarCollapsed = false;
            toggle.classList.remove('active');
            panel.classList.remove('collapsed');
            container.classList.remove('sidebar-collapsed');
        }
    }

    /**
     * Start the MCB system
     */
    startSystem() {
        if (this.currentState !== this.STATES.BOOT && this.currentState !== this.STATES.EMERGENCY_STOP) {
            this.logMessage('System is already running', 'warning');
            return;
        }
        
        this.stats.startTime = Date.now();
        this.stats.switchCount = 0;
        this.stats.lastSwitchTime = null;
        
        this.currentState = this.STATES.WAIT_BOOT;
        this.logMessage('System starting...', 'info');
        this.updateSystemStatus('System Booting...');
        
        this.startBootSequence();
    }

    /**
     * Reset the system to initial state
     */
    resetSystem() {
        this.clearAllTimers();
        this.currentState = this.STATES.BOOT;
        this.currentPhase = null;
        this.nextPhase = null;
        this.isSimulating = false;
        
        // Reset all LEDs (UI + physical)
        this.updateLEDs(null);
        this.updateCurrentPhaseDisplay('None');
        
        this.logMessage('System reset to initial state', 'info');
        this.updateSystemStatus('System Reset - Ready to start');
        
        // Reset statistics
        this.stats = {
            startTime: null,
            switchCount: 0,
            lastSwitchTime: null,
            totalUptime: 0
        };
    }

    /**
     * Emergency stop - immediately halt all operations
     */
    emergencyStop() {
        this.clearAllTimers();
        this.currentState = this.STATES.EMERGENCY_STOP;
        this.currentPhase = null;
        this.isSimulating = false;
        
        // Turn off all LEDs
        this.updateLEDs(null);
        this.updateCurrentPhaseDisplay('EMERGENCY STOP');
        
        this.logMessage('EMERGENCY STOP ACTIVATED - All operations halted', 'error');
        this.updateSystemStatus('EMERGENCY STOP');
    }

    /**
     * Emergency TRIP - used for over/under-voltage condition
     * This turns off LEDs, clears timers, sets EMERGENCY_STOP state and updates UI.
     */
    emergencyTrip(reason) {
        // Clear timers and prevent further automatic switches
        this.clearAllTimers();
        this.currentState = this.STATES.EMERGENCY_STOP;
        this.currentPhase = null;
        this.nextPhase = null;
        this.isSimulating = false;

        // Turn off LEDs (both UI and physical ESP)
        this.updateLEDs(null);
        this.updateCurrentPhaseDisplay('EMERGENCY TRIP');

        const msg = `EMERGENCY TRIP: ${reason} - Disconnected for safety`;
        this.logMessage(msg, 'error');
        this.updateSystemStatus(msg);
    }

    /**
     * Start the boot sequence
     */
    startBootSequence() {
        const startTime = Date.now();
        
        const updateBootProgress = () => {
            const elapsed = Date.now() - startTime;
            const remaining = Math.max(0, this.config.BOOT_TIME_MS - elapsed);
            
            if (remaining > 0) {
                this.logMessage(`Waiting for stabilization: ${remaining} ms remaining`, 'info');
                this.updateSystemStatus(`Booting... ${Math.round(remaining/1000)}s remaining`);
            } else {
                // Boot complete - find the phase with maximum power (per mode)
                clearInterval(this.bootTimer);
                this.bootTimer = null;
                const target = this.selectTargetPhase();
                if (target) {
                    this.logMessage(`Boot complete. Selected Phase ${target} by mode ${this.config.SWITCH_MODE}`, 'success');
                    this.connectToPhase(target);
                } else {
                    this.logMessage('Boot complete. No power detected on any phase. Staying disconnected.', 'warning');
                    this.currentState = this.STATES.MONITOR;
                    this.updateSystemStatus('Monitoring - No power detected');
                }
            }
        };
        
        // Update every second during boot
        this.bootTimer = setInterval(updateBootProgress, 1000);
        updateBootProgress(); // Initial call
    }

    /**
     * Select target phase based on the configured SWITCH_MODE.
     * Returns 'R' | 'Y' | 'B' or null if none valid.
     */
    selectTargetPhase() {
        // Helper to retrieve metric for each phase
        const phases = ['R', 'Y', 'B'];

        // Build array of phase objects with metrics
        const items = phases.map(p => {
            const d = this.phaseData[p] || {};
            return {
                phase: p,
                power: (typeof d.power === 'number') ? d.power : NaN,
                voltage: (typeof d.voltage === 'number') ? d.voltage : NaN
            };
        });

        // Filter out phases without valid numeric power/voltage
        const valid = items.filter(i => isFinite(i.power) && isFinite(i.voltage));

        if (valid.length === 0) return null;

        const mode = this.config.SWITCH_MODE;

        if (mode === 'LOWEST_VOLTAGE') {
            // Choose the phase with the smallest voltage
            valid.sort((a, b) => a.voltage - b.voltage);
            return valid[0].phase;
        }

        if (mode === 'HIGHEST_POWER') {
            // Choose the phase with the largest power
            valid.sort((a, b) => b.power - a.power);
            return valid[0].phase;
        }

        // Default: HIGHEST_POWER_THEN_LOWEST_VOLTAGE
        // 1) Find highest power value
        const maxPower = Math.max(...valid.map(i => i.power));
        // 2) consider phases within hysteresis window? We'll find all phases whose power
        //    is very close to maxPower (within HYSTERESIS_THRESHOLD_W) — they are candidates.
        const thresh = this.config.HYSTERESIS_THRESHOLD_W || 0;
        const candidates = valid.filter(i => (maxPower - i.power) <= thresh + 1e-6);

        // 3) From candidates choose the one with lowest voltage
        candidates.sort((a, b) => a.voltage - b.voltage);
        return candidates[0].phase;
    }

    /**
     * Connect to a specific phase
     */
    connectToPhase(phase) {
        // If system is in emergency_stop, don't connect
        if (this.currentState === this.STATES.EMERGENCY_STOP) {
            this.logMessage('Connection aborted: system in EMERGENCY_STOP', 'error');
            return;
        }

        this.currentPhase = phase;
        this.currentState = this.STATES.CONNECT;
        
        this.updateLEDs(phase);
        this.updateCurrentPhaseDisplay(`Phase ${phase}`);
        
        this.logMessage(`Connecting Grid-Tie Inverter to Phase ${phase}`, 'success');
        this.updateSystemStatus(`Connected to Phase ${phase}`);
        
        // Update statistics
        if (this.stats.lastSwitchTime !== null) {
            this.stats.switchCount++;
        }
        this.stats.lastSwitchTime = Date.now();
        
        // Transition to monitor state
        setTimeout(() => {
            this.currentState = this.STATES.MONITOR;
            this.monitorPhases();
        }, 1000);
    }

    /**
     * Monitor phases for switching opportunities
     */
    monitorPhases() {
        if (this.currentState !== this.STATES.MONITOR) return;

        // Use selectTargetPhase to pick the desired target (per mode)
        const targetPhase = this.selectTargetPhase();
        const currentPhase = this.currentPhase;

        // If no valid target, stay monitoring
        if (!targetPhase) {
            this.logMessage('Monitor: No valid phase found (no data)', 'warning');
            setTimeout(() => this.monitorPhases(), 5000);
            return;
        }

        // If target is same as current, nothing to do
        if (currentPhase === targetPhase) {
            const currentPower = this.phaseData[currentPhase]?.power ?? 0;
            this.logMessage(`System Stable. Connected to Phase ${currentPhase} (${currentPower.toFixed(2)} W).`, 'success');
            setTimeout(() => this.monitorPhases(), 5000);
            return;
        }

        // Determine whether switching is warranted using hysteresis threshold
        const targetPower = this.phaseData[targetPhase]?.power ?? 0;
        const currentPower = this.currentPhase ? (this.phaseData[this.currentPhase]?.power ?? 0) : 0;
        const powerDiff = targetPower - currentPower;

        if (powerDiff > this.config.HYSTERESIS_THRESHOLD_W) {
            // Switch trigger
            this.logMessage(`Switch decision: target ${targetPhase} (P=${targetPower.toFixed(2)} W) vs current ${currentPhase} (P=${currentPower.toFixed(2)} W). Difference=${powerDiff.toFixed(2)}W`, 'warning');
            this.nextPhase = targetPhase;
            this.disconnectFromGrid();
        } else {
            this.logMessage(`Monitor: Not switching. Target ${targetPhase} not sufficiently higher (Δ=${powerDiff.toFixed(2)}W)`, 'info');
        }

        // Continue monitoring after delay
        setTimeout(() => this.monitorPhases(), 5000); // Check every 5 seconds
    }

    /**
     * Disconnect from grid for safety
     */
    disconnectFromGrid() {
        const currentPower = this.currentPhase ? this.phaseData[this.currentPhase].power : 0;
        
        this.currentState = this.STATES.DISCONNECT;
        this.updateLEDs(null);
        this.updateCurrentPhaseDisplay('Disconnected');
        
        this.logMessage(`Load imbalance detected. Disconnecting from Grid (${currentPower.toFixed(2)} W).`, 'warning');
        this.updateSystemStatus('Disconnected for safety');
        
        // Start switch delay
        this.startSwitchDelay();
    }

    /**
     * Start the safety delay before switching
     */
    startSwitchDelay() {
        // Prevent starting switch delay if EMERGENCY_STOP active
        if (this.currentState === this.STATES.EMERGENCY_STOP) return;

        this.currentState = this.STATES.WAIT_SWITCH;
        const startTime = Date.now();
        
        const updateSwitchProgress = () => {
            const elapsed = Date.now() - startTime;
            const remaining = Math.max(0, this.config.SWITCH_DELAY_MS - elapsed);
            
            if (remaining > 0) {
                this.logMessage(`System off-grid for safety. Waiting for ${remaining} ms before connecting to Phase ${this.nextPhase}.`, 'warning');
                this.updateSystemStatus(`Switching delay... ${Math.round(remaining/1000)}s remaining`);
            } else {
                // Switch delay complete
                clearInterval(this.switchTimer);
                this.switchTimer = null;
                // Connect to the nextPhase chosen earlier
                if (this.nextPhase) {
                    this.connectToPhase(this.nextPhase);
                } else {
                    this.logMessage('Switch delay elapsed but no nextPhase set', 'error');
                    this.currentState = this.STATES.MONITOR;
                    this.monitorPhases();
                }
            }
        };
        
        // Update every second during switch delay
        this.switchTimer = setInterval(updateSwitchProgress, 1000);
        updateSwitchProgress(); // Initial call
    }

    /**
     * Parse JSON data and update phase data
     * Expected format: {"timestamp":..., "phases": {"R": {...}, "Y": {...}, "B": {...}}}
     */
    parseJSONData(payload) {
        try {
            const data = (typeof payload === 'string') ? JSON.parse(payload) : payload;
            const phases = data && data.phases ? data.phases : data;

            if (!phases || typeof phases !== 'object') {
                throw new Error('Missing phases object');
            }

            const normalize = (obj) => ({
                voltage: Number(obj?.voltage ?? 0),
                current: Number(obj?.current ?? 0),
                power: Number(obj?.power ?? 0),
                energy: Number(obj?.energy ?? 0),
                frequency: Number(obj?.frequency ?? 0),
                powerFactor: Number(obj?.powerFactor ?? obj?.pf ?? 0)
            });

            if (!phases.R || !phases.Y || !phases.B) {
                throw new Error('Expected phases R, Y, B');
            }

            this.phaseData.R = normalize(phases.R);
            this.phaseData.Y = normalize(phases.Y);
            this.phaseData.B = normalize(phases.B);

            if (this.checkVoltageTrip()) {
                return true;
            }

            this.updateDataDisplay();
            return true;

        } catch (error) {
            this.logMessage(`Error parsing JSON data: ${error.message}`, 'error');
            return false;
        }
    }

    /**
     * Check if any phase voltage is outside the allowed range [VOLTAGE_MIN_V, VOLTAGE_MAX_V].
     * If yes, activate emergency trip and return true.
     */
    checkVoltageTrip() {
        const vMin = this.config.VOLTAGE_MIN_V;
        const vMax = this.config.VOLTAGE_MAX_V;
        const phases = ['R', 'Y', 'B'];
        for (const phase of phases) {
            const v = this.phaseData[phase].voltage;
            if (v === null || v === undefined || isNaN(v)) continue;
            if (v < vMin || v > vMax) {
                // Emergency trip
                this.emergencyTrip(`Voltage out of range on Phase ${phase} (${v.toFixed(2)} V not in ${vMin}–${vMax} V)`);
                return true;
            }
        }
        return false;
    }

    /**
     * Update the data display in the UI
     */
    updateDataDisplay() {
        const phases = ['R', 'Y', 'B'];
        
        phases.forEach(phase => {
            const data = this.phaseData[phase];
            const phaseLower = phase.toLowerCase();
            
            const vEl = document.getElementById(`voltage-${phaseLower}`);
            const iEl = document.getElementById(`current-${phaseLower}`);
            const pEl = document.getElementById(`power-${phaseLower}`);
            
            if (vEl && typeof data.voltage === 'number' && isFinite(data.voltage)) vEl.textContent = `${data.voltage.toFixed(2)} V`;
            if (iEl && typeof data.current === 'number' && isFinite(data.current)) iEl.textContent = `${data.current.toFixed(2)} A`;
            if (pEl && typeof data.power === 'number' && isFinite(data.power)) pEl.textContent = `${data.power.toFixed(2)} W`;
        });
    }

    /**
     * Send phase update command to ESP32 via WebSocket
     * Commands: { "phase": "R|Y|B|N" }
     */
    sendPhaseCommand(phase) {
        let cmd = 'N';
        if (phase && typeof phase === 'string') {
            const p = phase.toUpperCase();
            if (p === 'R' || p === 'Y' || p === 'B') cmd = p;
        }

        try {
            if (this.wsConnection.connected && this.wsConnection.socket) {
                const payload = JSON.stringify({ phase: cmd });
                this.wsConnection.socket.send(payload);
                this.logMessage(`Sent phase command: ${cmd}`, 'info');
            } else {
                this.logMessage(`WebSocket not connected — UI LEDs only (cmd would be: ${cmd})`, 'warning');
            }
        } catch (err) {
            this.logMessage(`Failed to send phase command: ${err.message}`, 'error');
        }
    }

    /**
     * Update LED indicators (UI) and notify ESP32
     */
    updateLEDs(activePhase) {
        const phases = ['r', 'y', 'b'];

        phases.forEach(phase => {
            const led = document.getElementById(`led-${phase}`);
            if (led) {
                if (activePhase && phase === activePhase.toLowerCase()) {
                    led.classList.add('active');
                } else {
                    led.classList.remove('active');
                }
            }
        });

        // Also send the update to ESP32 so it can toggle physical outputs
        // activePhase could be null (means none) — send 'N' in that case
        this.sendPhaseCommand(activePhase);
    }

    /**
     * Update current phase display
     */
    updateCurrentPhaseDisplay(phase) {
        const display = document.getElementById('current-phase');
        if (display) {
            display.textContent = phase;
        }
    }

    /**
     * Update system status
     */
    updateSystemStatus(status) {
        const statusElement = document.getElementById('system-status');
        if (statusElement) {
            statusElement.textContent = status;
        }
    }

    /**
     * Log a message to the notice board
     */
    logMessage(message, type = 'info') {
        const logContainer = document.getElementById('log-container');
        if (!logContainer) return;
        
        const logEntry = document.createElement('div');
        logEntry.className = `log-entry ${type}`;
        logEntry.setAttribute('data-timestamp', this.getTimestamp());
        logEntry.textContent = message;
        
        logContainer.appendChild(logEntry);
        logContainer.scrollTop = logContainer.scrollHeight;
        
        // Limit log entries to 100
        const entries = logContainer.querySelectorAll('.log-entry');
        if (entries.length > 100) {
            entries[0].remove();
        }
    }

    /**
     * Clear the log
     */
    clearLog() {
        const logContainer = document.getElementById('log-container');
        if (logContainer) {
            logContainer.innerHTML = '';
            this.logMessage('Log cleared', 'info');
        }
    }

    /**
     * Get formatted timestamp
     */
    getTimestamp() {
        const now = new Date();
        return now.toTimeString().split(' ')[0];
    }

    /**
     * Update timestamp display
     */
    updateTimestamp() {
        const timestampElement = document.getElementById('timestamp');
        if (timestampElement) {
            timestampElement.textContent = new Date().toLocaleString();
        }
    }

    /**
     * Start UI updates
     */
    startUIUpdates() {
        this.uiUpdateTimer = setInterval(() => {
            this.updateTimestamp();
            this.updateSystemInfo();
        }, 1000);
    }

    /**
     * Update system information
     */
    updateSystemInfo() {
        if (this.stats.startTime) {
            const uptime = Date.now() - this.stats.startTime;
            const hours = Math.floor(uptime / 3600000);
            const minutes = Math.floor((uptime % 3600000) / 60000);
            const seconds = Math.floor((uptime % 60000) / 1000);
            
            const uptimeElement = document.getElementById('uptime');
            if (uptimeElement) {
                uptimeElement.textContent = `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
            }
        }
        
        const currentStateElement = document.getElementById('current-state');
        if (currentStateElement) {
            currentStateElement.textContent = this.currentState;
        }
        
        const switchCountElement = document.getElementById('switch-count');
        if (switchCountElement) {
            switchCountElement.textContent = this.stats.switchCount;
        }
        
        const lastSwitchElement = document.getElementById('last-switch');
        if (lastSwitchElement) {
            if (this.stats.lastSwitchTime) {
                const lastSwitch = new Date(this.stats.lastSwitchTime);
                lastSwitchElement.textContent = lastSwitch.toLocaleTimeString();
            } else {
                lastSwitchElement.textContent = 'Never';
            }
        }
    }

    /**
     * Show system information modal
     */
    showSystemInfo() {
        const modal = document.getElementById('info-modal');
        if (modal) {
            modal.style.display = 'block';
        }
    }

    /**
     * Send test data
     */
    sendTestData() {
        const testDataInput = document.getElementById('test-data');
        if (!testDataInput) return;
        
        const jsonData = testDataInput.value.trim();
        if (!jsonData) {
            const exampleData = {
                timestamp: Date.now(),
                phases: {
                    R: { voltage: 230.5, current: 2.1, power: 483.05, energy: 120.5, frequency: 50.1, powerFactor: 0.95 },
                    Y: { voltage: 228.3, current: 1.8, power: 411.34, energy: 98.2, frequency: 49.9, powerFactor: 0.92 },
                    B: { voltage: 232.1, current: 2.3, power: 533.83, energy: 145.7, frequency: 50.2, powerFactor: 0.94 }
                }
            };
            this.logMessage('Using example JSON format data', 'info');
            this.parseJSONData(exampleData);
            return;
        }

        if (this.parseJSONData(jsonData)) {
            this.logMessage('Test data processed successfully', 'success');
        }
    }

    /**
     * Test ESP32 data format
     */
    testESP32Format() {
        const testPayload = {
            timestamp: Date.now(),
            phases: {
                R: { voltage: 233.1, current: 0.45, power: 104.0, energy: 0.12, frequency: 50.0, powerFactor: 1.0 },
                Y: { voltage: 232.7, current: 0.44, power: 101.5, energy: 0.12, frequency: 50.0, powerFactor: 1.0 },
                B: { voltage: 231.8, current: 0.43, power: 99.9, energy: 0.11, frequency: 50.0, powerFactor: 1.0 }
            }
        };

        this.logMessage('Testing JSON formatted meter data...', 'info');
        this.parseJSONData(testPayload);
    }

    /**
     * Start data simulation
     */
    startSimulation() {
        if (this.isSimulating) {
            this.logMessage('Simulation already running', 'warning');
            return;
        }
        
        this.isSimulating = true;
        this.logMessage('Starting data simulation', 'info');
        
        this.simulationTimer = setInterval(() => {
            this.generateSimulatedData();
        }, 2000); // Update every 2 seconds
    }

    /**
     * Stop data simulation
     */
    stopSimulation() {
        if (!this.isSimulating) {
            this.logMessage('No simulation running', 'warning');
            return;
        }
        
        this.isSimulating = false;
        if (this.simulationTimer) {
            clearInterval(this.simulationTimer);
            this.simulationTimer = null;
        }
        
        this.logMessage('Data simulation stopped', 'info');
    }

    /**
     * Generate simulated data
     */
    generateSimulatedData() {
        // Generate realistic power data with some variation
        const baseVoltage = 230;
        const time = Date.now() / 1000;
        
        // Simulate varying loads on different phases
        const powers = [
            100 + 50 * Math.sin(time * 0.1) + Math.random() * 20, // Phase R
            80 + 40 * Math.sin(time * 0.1 + 2) + Math.random() * 20, // Phase Y
            90 + 45 * Math.sin(time * 0.1 + 4) + Math.random() * 20  // Phase B
        ];
        
        const phases = {};
        
        for (let i = 0; i < 3; i++) {
            // occasionally push outside thresholds to test trip
            const spike = (Math.random() < 0.01) ? ((Math.random() < 0.5) ? -15 : 25) : 0;
            const voltage = baseVoltage + (Math.random() - 0.5) * 10 + spike;
            const power = Math.max(0, powers[i]);
            const current = power / voltage;
            const energy = power * 0.001; // Simplified energy calculation
            const frequency = 50 + (Math.random() - 0.5) * 0.5;
            const powerFactor = 0.9 + Math.random() * 0.1;
            
            const phaseKey = i === 0 ? 'R' : i === 1 ? 'Y' : 'B';
            phases[phaseKey] = {
                voltage: Number(voltage.toFixed(2)),
                current: Number(current.toFixed(2)),
                power: Number(power.toFixed(2)),
                energy: Number(energy.toFixed(2)),
                frequency: Number(frequency.toFixed(2)),
                powerFactor: Number(powerFactor.toFixed(2))
            };
        }

        const payload = { timestamp: Date.now(), phases };
        this.parseJSONData(payload);
    }

    /**
     * Connect to ESP32 via WebSocket
     */
    connectWebSocket() {
        if (this.wsConnection.connected) {
            this.logMessage('WebSocket already connected', 'warning');
            return;
        }

        const url = this.config.WS_URL;
        if (!url || !url.startsWith('ws://')) {
            this.logMessage('Invalid WebSocket URL. Use ws://host:port', 'error');
            return;
        }

        try {
            const socket = new WebSocket(url);
            this.wsConnection.socket = socket;
            this.wsConnection.url = url;

            socket.onopen = () => {
                this.wsConnection.connected = true;
                const statusIndicator = document.getElementById('esp-status');
                if (statusIndicator) {
                    statusIndicator.textContent = 'Connected';
                    statusIndicator.classList.add('connected');
                }
                this.logMessage(`WebSocket connected: ${url}`, 'success');
            };

            socket.onmessage = (event) => {
                this.processWebSocketData(event.data);
            };

            socket.onclose = () => {
                this.wsConnection.connected = false;
                this.wsConnection.socket = null;
                const statusIndicator = document.getElementById('esp-status');
                if (statusIndicator) {
                    statusIndicator.textContent = 'Disconnected';
                    statusIndicator.classList.remove('connected');
                }
                this.logMessage('WebSocket disconnected', 'warning');
            };

            socket.onerror = () => {
                this.logMessage('WebSocket error occurred', 'error');
            };
        } catch (error) {
            this.logMessage(`WebSocket connection failed: ${error.message}`, 'error');
        }
    }

    /**
     * Process data received from WebSocket
     */
    processWebSocketData(message) {
        if (!message) return;
        if (typeof message !== 'string') {
            this.logMessage('WebSocket message is not text', 'warning');
            return;
        }

        try {
            const parsed = JSON.parse(message);
            if (parsed && (parsed.phases || (parsed.R && parsed.Y && parsed.B))) {
                this.parseJSONData(parsed);
                return;
            }
            if (parsed && typeof parsed.phase === 'string') {
                this.logMessage(`Phase command ACK: ${parsed.phase}`, 'info');
                return;
            }
        } catch (err) {
            this.logMessage(`WebSocket JSON parse error: ${err.message}`, 'error');
            return;
        }

        this.logMessage(`WebSocket: ${message}`, 'info');
    }

    /**
     * Show WebSocket help dialog
     */
    showWebSocketHelp() {
        const helpMessage = `WebSocket Requirements:

1. Start the ESP32 WebSocket server
2. Set the correct ws://host:port URL
3. Ensure the network allows the connection

Current URL: ${this.config.WS_URL}`;

        alert(helpMessage);
        this.logMessage('Check WebSocket server and network settings.', 'info');
    }

    /**
     * Disconnect from WebSocket
     */
    disconnectWebSocket() {
        if (this.wsConnection.socket) {
            this.wsConnection.socket.close();
        }
    }

    /**
     * Clear all timers
     */
    clearAllTimers() {
        if (this.bootTimer) {
            clearInterval(this.bootTimer);
            this.bootTimer = null;
        }
        if (this.switchTimer) {
            clearInterval(this.switchTimer);
            this.switchTimer = null;
        }
        if (this.simulationTimer) {
            clearInterval(this.simulationTimer);
            this.simulationTimer = null;
        }
    }

    /**
     * Cleanup on page unload
     */
    async cleanup() {
        this.clearAllTimers();
        if (this.uiUpdateTimer) {
            clearInterval(this.uiUpdateTimer);
            this.uiUpdateTimer = null;
        }
        if (this.wsConnection.connected) {
            this.disconnectWebSocket();
        }
    }
}

// Global MCB system instance
let mcbSystem;

// Global functions for HTML onclick handlers
function startSystem() {
    mcbSystem.startSystem();
}

function resetSystem() {
    mcbSystem.resetSystem();
}

function emergencyStop() {
    mcbSystem.emergencyStop();
}

function sendTestData() {
    mcbSystem.sendTestData();
}

function testESP32Format() {
    mcbSystem.testESP32Format();
}

function simulateData() {
    mcbSystem.startSimulation();
}

function stopSimulation() {
    mcbSystem.stopSimulation();
}

function clearLog() {
    mcbSystem.clearLog();
}

function toggleSidebar() {
    mcbSystem.toggleSidebar();
}

function connectWebSocket() {
    mcbSystem.connectWebSocket();
}

function showWebSocketHelp() {
    mcbSystem.showWebSocketHelp();
}

// Initialize system when page loads
document.addEventListener('DOMContentLoaded', () => {
    mcbSystem = new MCBSystem();
});

// Cleanup on page unload
window.addEventListener('beforeunload', () => {
    if (mcbSystem) {
        mcbSystem.cleanup();
    }
});
