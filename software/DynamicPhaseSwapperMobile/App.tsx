import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Modal,
  Pressable,
  SafeAreaView,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';

type PhaseKey = 'R' | 'Y' | 'B';

type PhaseData = {
  voltage: number;
  current: number;
  power: number;
  energy: number;
  frequency: number;
  powerFactor: number;
};

type PhasePayload = {
  timestamp?: number;
  phases: Record<PhaseKey, PhaseData>;
};

type Stats = {
  startTime: number | null;
  switchCount: number;
  lastSwitchTime: number | null;
};

const emptyPhase = (): PhaseData => ({
  voltage: 0,
  current: 0,
  power: 0,
  energy: 0,
  frequency: 0,
  powerFactor: 0,
});

const PHASES: PhaseKey[] = ['R', 'Y', 'B'];

const STATES = {
  BOOT: 'BOOT',
  WAIT_BOOT: 'WAIT_BOOT',
  CONNECT: 'CONNECT',
  MONITOR: 'MONITOR',
  DISCONNECT: 'DISCONNECT',
  WAIT_SWITCH: 'WAIT_SWITCH',
  EMERGENCY_STOP: 'EMERGENCY_STOP',
} as const;

type StateKey = (typeof STATES)[keyof typeof STATES];

export default function App() {
  const [bootTimeSec, setBootTimeSec] = useState('5');
  const [switchDelaySec, setSwitchDelaySec] = useState('5');
  const [hysteresisW, setHysteresisW] = useState('20');
  const [vMin, setVMin] = useState('218');
  const [vMax, setVMax] = useState('250');
  const [switchMode, setSwitchMode] = useState('HIGHEST_POWER_THEN_LOWEST_VOLTAGE');
  const [wsUrl, setWsUrl] = useState('ws://127.0.0.1:5000');

  const [currentState, setCurrentState] = useState<StateKey>(STATES.BOOT);
  const [currentPhase, setCurrentPhase] = useState<PhaseKey | null>(null);
  const [nextPhase, setNextPhase] = useState<PhaseKey | null>(null);

  const [phaseData, setPhaseData] = useState<Record<PhaseKey, PhaseData>>({
    R: emptyPhase(),
    Y: emptyPhase(),
    B: emptyPhase(),
  });

  const [history, setHistory] = useState<PhasePayload[]>([]);
  const [stats, setStats] = useState<Stats>({
    startTime: null,
    switchCount: 0,
    lastSwitchTime: null,
  });

  const [logEntries, setLogEntries] = useState<string[]>(["System ready"]);
  const [wsConnected, setWsConnected] = useState(false);
  const [testJson, setTestJson] = useState('');
  const [systemStatus, setSystemStatus] = useState('System Ready - Click Start to begin');
  const [timestamp, setTimestamp] = useState(new Date().toLocaleString());
  const [infoVisible, setInfoVisible] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const bootTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const switchTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const monitorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const simulationTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const phaseDataRef = useRef(phaseData);
  const currentStateRef = useRef(currentState);
  const currentPhaseRef = useRef(currentPhase);
  const connectToPhaseRef = useRef<(phase: PhaseKey) => void>(() => {});
  const monitorPhasesRef = useRef<() => void>(() => {});

  useEffect(() => {
    phaseDataRef.current = phaseData;
  }, [phaseData]);

  useEffect(() => {
    currentStateRef.current = currentState;
  }, [currentState]);

  useEffect(() => {
    currentPhaseRef.current = currentPhase;
  }, [currentPhase]);

  useEffect(() => {
    const timer = setInterval(() => {
      setTimestamp(new Date().toLocaleString());
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  const config = useMemo(() => {
    return {
      BOOT_TIME_MS: Math.max(1, parseInt(bootTimeSec, 10)) * 1000,
      SWITCH_DELAY_MS: Math.max(1, parseInt(switchDelaySec, 10)) * 1000,
      HYSTERESIS_THRESHOLD_W: Math.max(0, parseFloat(hysteresisW) || 0),
      VOLTAGE_MIN_V: parseFloat(vMin) || 0,
      VOLTAGE_MAX_V: parseFloat(vMax) || 0,
      SWITCH_MODE: switchMode,
      WS_URL: wsUrl.trim(),
    };
  }, [bootTimeSec, switchDelaySec, hysteresisW, vMin, vMax, switchMode, wsUrl]);

  const logMessage = useCallback((message: string) => {
    setLogEntries(prev => {
      const next = [...prev, `${new Date().toLocaleTimeString()} ${message}`];
      return next.length > 100 ? next.slice(next.length - 100) : next;
    });
  }, []);

  const clearLog = useCallback(() => {
    setLogEntries([]);
    logMessage('Log cleared');
  }, [logMessage]);

  const clearTimers = useCallback(() => {
    if (bootTimerRef.current) {
      clearInterval(bootTimerRef.current);
      bootTimerRef.current = null;
    }
    if (switchTimerRef.current) {
      clearInterval(switchTimerRef.current);
      switchTimerRef.current = null;
    }
    if (monitorTimerRef.current) {
      clearTimeout(monitorTimerRef.current);
      monitorTimerRef.current = null;
    }
  }, []);

  const sendPhaseCommand = useCallback(
    (phase: PhaseKey | null) => {
      let cmd: 'R' | 'Y' | 'B' | 'N' = 'N';
      if (phase && (phase === 'R' || phase === 'Y' || phase === 'B')) {
        cmd = phase;
      }
      if (wsRef.current && wsConnected) {
        wsRef.current.send(JSON.stringify({ phase: cmd }));
        logMessage(`Sent phase command: ${cmd}`);
      } else {
        logMessage(`WebSocket not connected (cmd would be ${cmd})`);
      }
    },
    [logMessage, wsConnected]
  );

  const updateLEDs = useCallback(
    (phase: PhaseKey | null) => {
      sendPhaseCommand(phase);
    },
    [sendPhaseCommand]
  );

  const checkVoltageTrip = useCallback(() => {
    const min = config.VOLTAGE_MIN_V;
    const max = config.VOLTAGE_MAX_V;
    for (const phase of PHASES) {
      const v = phaseDataRef.current[phase]?.voltage;
      if (Number.isNaN(v)) {
        continue;
      }
      if (v < min || v > max) {
        emergencyTrip(`Voltage out of range on Phase ${phase} (${v.toFixed(2)} V)`);
        return true;
      }
    }
    return false;
  }, [config.VOLTAGE_MIN_V, config.VOLTAGE_MAX_V]);

  const selectTargetPhase = useCallback((): PhaseKey | null => {
    const items = PHASES.map(p => ({
      phase: p,
      power: phaseDataRef.current[p]?.power ?? NaN,
      voltage: phaseDataRef.current[p]?.voltage ?? NaN,
    })).filter(i => Number.isFinite(i.power) && Number.isFinite(i.voltage));

    if (items.length === 0) return null;

    if (config.SWITCH_MODE === 'LOWEST_VOLTAGE') {
      items.sort((a, b) => a.voltage - b.voltage);
      return items[0].phase;
    }

    if (config.SWITCH_MODE === 'HIGHEST_POWER') {
      items.sort((a, b) => b.power - a.power);
      return items[0].phase;
    }

    const maxPower = Math.max(...items.map(i => i.power));
    const threshold = config.HYSTERESIS_THRESHOLD_W || 0;
    const candidates = items.filter(i => (maxPower - i.power) <= threshold + 1e-6);
    candidates.sort((a, b) => a.voltage - b.voltage);
    return candidates[0].phase;
  }, [config.SWITCH_MODE, config.HYSTERESIS_THRESHOLD_W]);

  const disconnectFromGrid = useCallback(() => {
    const currentPower = currentPhaseRef.current ? phaseDataRef.current[currentPhaseRef.current]?.power ?? 0 : 0;
    setCurrentState(STATES.DISCONNECT);
    updateLEDs(null);
    logMessage(`Disconnecting from grid (${currentPower.toFixed(2)} W)`);
    setSystemStatus('Disconnected for safety');
    startSwitchDelay();
  }, [logMessage, startSwitchDelay, updateLEDs]);

  const startSwitchDelay = useCallback(() => {
    if (currentStateRef.current === STATES.EMERGENCY_STOP) return;
    setCurrentState(STATES.WAIT_SWITCH);
    const start = Date.now();

    const tick = () => {
      const elapsed = Date.now() - start;
      if (elapsed < config.SWITCH_DELAY_MS) {
        const remaining = Math.ceil((config.SWITCH_DELAY_MS - elapsed) / 1000);
        logMessage(`Switch delay ${remaining}s`);
        setSystemStatus(`Switching delay... ${remaining}s remaining`);
      } else {
        if (switchTimerRef.current) {
          clearInterval(switchTimerRef.current);
          switchTimerRef.current = null;
        }
        if (nextPhase) {
          connectToPhaseRef.current(nextPhase);
        } else {
          setCurrentState(STATES.MONITOR);
          monitorPhasesRef.current();
        }
      }
    };

    switchTimerRef.current = setInterval(tick, 1000);
    tick();
  }, [config.SWITCH_DELAY_MS, logMessage, nextPhase]);

  const monitorPhases = useCallback(() => {
    if (currentStateRef.current !== STATES.MONITOR) return;
    const target = selectTargetPhase();
    const current = currentPhaseRef.current;

    if (!target) {
      logMessage('No valid phase data yet');
      monitorTimerRef.current = setTimeout(monitorPhasesRef.current, 5000);
      return;
    }

    if (current === target) {
      const power = phaseDataRef.current[current]?.power ?? 0;
      logMessage(`Stable on Phase ${current} (${power.toFixed(2)} W)`);
      monitorTimerRef.current = setTimeout(monitorPhasesRef.current, 5000);
      return;
    }

    const targetPower = phaseDataRef.current[target]?.power ?? 0;
    const currentPower = current ? (phaseDataRef.current[current]?.power ?? 0) : 0;
    const diff = targetPower - currentPower;

    if (diff > config.HYSTERESIS_THRESHOLD_W) {
      logMessage(`Switching to ${target} (Δ=${diff.toFixed(2)} W)`);
      setNextPhase(target);
      disconnectFromGrid();
    } else {
      logMessage(`Not switching (Δ=${diff.toFixed(2)} W)`);
    }

    monitorTimerRef.current = setTimeout(monitorPhasesRef.current, 5000);
  }, [config.HYSTERESIS_THRESHOLD_W, disconnectFromGrid, logMessage, selectTargetPhase]);

  const connectToPhase = useCallback((phase: PhaseKey) => {
    if (currentStateRef.current === STATES.EMERGENCY_STOP) {
      logMessage('Connection aborted: EMERGENCY_STOP');
      return;
    }

    setCurrentPhase(phase);
    setCurrentState(STATES.CONNECT);
    updateLEDs(phase);
    setSystemStatus(`Connected to Phase ${phase}`);

    setStats(prev => {
      const nextSwitchCount = prev.lastSwitchTime ? prev.switchCount + 1 : prev.switchCount;
      return {
        ...prev,
        switchCount: nextSwitchCount,
        lastSwitchTime: Date.now(),
      };
    });

    logMessage(`Connected to Phase ${phase}`);
    setTimeout(() => {
      setCurrentState(STATES.MONITOR);
      monitorPhasesRef.current();
    }, 1000);
  }, [logMessage, updateLEDs]);

  const startBootSequence = useCallback(() => {
    const start = Date.now();
    const tick = () => {
      const elapsed = Date.now() - start;
      if (elapsed < config.BOOT_TIME_MS) {
        const remaining = Math.ceil((config.BOOT_TIME_MS - elapsed) / 1000);
        logMessage(`Booting... ${remaining}s`);
        setSystemStatus(`Booting... ${remaining}s remaining`);
      } else {
        if (bootTimerRef.current) {
          clearInterval(bootTimerRef.current);
          bootTimerRef.current = null;
        }
        const target = selectTargetPhase();
        if (target) {
          connectToPhase(target);
        } else {
          setCurrentState(STATES.MONITOR);
          setSystemStatus('Monitoring - No power detected');
        }
      }
    };
    bootTimerRef.current = setInterval(tick, 1000);
    tick();
  }, [config.BOOT_TIME_MS, connectToPhase, logMessage, selectTargetPhase]);

  const startSystem = useCallback(() => {
    if (currentStateRef.current !== STATES.BOOT && currentStateRef.current !== STATES.EMERGENCY_STOP) {
      logMessage('System already running');
      return;
    }
    clearTimers();
    setStats({ startTime: Date.now(), switchCount: 0, lastSwitchTime: null });
    setCurrentState(STATES.WAIT_BOOT);
    logMessage('System starting...');
    setSystemStatus('System Booting...');
    startBootSequence();
  }, [clearTimers, logMessage, startBootSequence]);

  useEffect(() => {
    connectToPhaseRef.current = connectToPhase;
  }, [connectToPhase]);

  useEffect(() => {
    monitorPhasesRef.current = monitorPhases;
  }, [monitorPhases]);

  const resetSystem = useCallback(() => {
    clearTimers();
    setCurrentState(STATES.BOOT);
    setCurrentPhase(null);
    setNextPhase(null);
    updateLEDs(null);
    setStats({ startTime: null, switchCount: 0, lastSwitchTime: null });
    logMessage('System reset');
    setSystemStatus('System Reset - Ready to start');
  }, [clearTimers, logMessage, updateLEDs]);

  const emergencyStop = useCallback(() => {
    clearTimers();
    setCurrentState(STATES.EMERGENCY_STOP);
    setCurrentPhase(null);
    updateLEDs(null);
    logMessage('EMERGENCY STOP');
    setSystemStatus('EMERGENCY STOP');
  }, [clearTimers, logMessage, updateLEDs]);

  const emergencyTrip = useCallback((reason: string) => {
    clearTimers();
    setCurrentState(STATES.EMERGENCY_STOP);
    setCurrentPhase(null);
    setNextPhase(null);
    updateLEDs(null);
    logMessage(`EMERGENCY TRIP: ${reason}`);
    setSystemStatus(`EMERGENCY TRIP: ${reason}`);
  }, [clearTimers, logMessage, updateLEDs]);

  const applyPayload = useCallback((payload: PhasePayload) => {
    const normalized: Record<PhaseKey, PhaseData> = {
      R: { ...emptyPhase(), ...payload.phases.R },
      Y: { ...emptyPhase(), ...payload.phases.Y },
      B: { ...emptyPhase(), ...payload.phases.B },
    };
    setPhaseData(normalized);
    setHistory(prev => {
      const next = [...prev, payload];
      return next.length > 200 ? next.slice(next.length - 200) : next;
    });
    checkVoltageTrip();
  }, [checkVoltageTrip]);

  const parseJSONData = useCallback((text: string) => {
    try {
      const data = JSON.parse(text);
      if (data && data.phases) {
        applyPayload(data);
        return;
      }
      if (data && data.R && data.Y && data.B) {
        applyPayload({ phases: data });
        return;
      }
      logMessage('Invalid JSON payload');
    } catch (err) {
      logMessage(`JSON parse error: ${(err as Error).message}`);
    }
  }, [applyPayload, logMessage]);

  const connectWebSocket = useCallback(() => {
    if (wsConnected) {
      logMessage('WebSocket already connected');
      return;
    }
    if (!config.WS_URL.startsWith('ws://')) {
      logMessage('Invalid WebSocket URL');
      return;
    }

    const ws = new WebSocket(config.WS_URL);
    wsRef.current = ws;

    ws.onopen = () => {
      setWsConnected(true);
      logMessage(`WebSocket connected: ${config.WS_URL}`);
    };

    ws.onmessage = event => {
      if (typeof event.data === 'string') {
        parseJSONData(event.data);
      }
    };

    ws.onerror = () => {
      logMessage('WebSocket error');
    };

    ws.onclose = () => {
      setWsConnected(false);
      wsRef.current = null;
      logMessage('WebSocket disconnected');
    };
  }, [config.WS_URL, logMessage, parseJSONData, wsConnected]);

  const disconnectWebSocket = useCallback(() => {
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }
  }, []);

  const sendTestData = useCallback(() => {
    if (!testJson.trim()) {
      const example: PhasePayload = {
        timestamp: Date.now(),
        phases: {
          R: { voltage: 230.5, current: 2.1, power: 483.05, energy: 120.5, frequency: 50.1, powerFactor: 0.95 },
          Y: { voltage: 228.3, current: 1.8, power: 411.34, energy: 98.2, frequency: 49.9, powerFactor: 0.92 },
          B: { voltage: 232.1, current: 2.3, power: 533.83, energy: 145.7, frequency: 50.2, powerFactor: 0.94 },
        },
      };
      applyPayload(example);
      logMessage('Applied example JSON payload');
      return;
    }
    parseJSONData(testJson);
  }, [applyPayload, logMessage, parseJSONData, testJson]);

  const startSimulation = useCallback(() => {
    if (simulationTimerRef.current) {
      logMessage('Simulation already running');
      return;
    }
    simulationTimerRef.current = setInterval(() => {
      const baseVoltage = 230;
      const time = Date.now() / 1000;
      const powers = [
        100 + 50 * Math.sin(time * 0.1) + Math.random() * 20,
        80 + 40 * Math.sin(time * 0.1 + 2) + Math.random() * 20,
        90 + 45 * Math.sin(time * 0.1 + 4) + Math.random() * 20,
      ];
      const phases: Record<PhaseKey, PhaseData> = { R: emptyPhase(), Y: emptyPhase(), B: emptyPhase() };
      PHASES.forEach((phase, idx) => {
        const spike = Math.random() < 0.01 ? (Math.random() < 0.5 ? -15 : 25) : 0;
        const voltage = baseVoltage + (Math.random() - 0.5) * 10 + spike;
        const power = Math.max(0, powers[idx]);
        const current = power / voltage;
        phases[phase] = {
          voltage: Number(voltage.toFixed(2)),
          current: Number(current.toFixed(2)),
          power: Number(power.toFixed(2)),
          energy: Number((power * 0.001).toFixed(2)),
          frequency: Number((50 + (Math.random() - 0.5) * 0.5).toFixed(2)),
          powerFactor: Number((0.9 + Math.random() * 0.1).toFixed(2)),
        };
      });
      applyPayload({ timestamp: Date.now(), phases });
    }, 2000);
    logMessage('Simulation started');
  }, [applyPayload, logMessage]);

  const stopSimulation = useCallback(() => {
    if (simulationTimerRef.current) {
      clearInterval(simulationTimerRef.current);
      simulationTimerRef.current = null;
      logMessage('Simulation stopped');
    }
  }, [logMessage]);

  useEffect(() => {
    return () => {
      clearTimers();
      stopSimulation();
      disconnectWebSocket();
    };
  }, [clearTimers, disconnectWebSocket, stopSimulation]);

  const uptimeText = useMemo(() => {
    if (!stats.startTime) return '00:00:00';
    const uptimeMs = Date.now() - stats.startTime;
    const hours = Math.floor(uptimeMs / 3600000);
    const minutes = Math.floor((uptimeMs % 3600000) / 60000);
    const seconds = Math.floor((uptimeMs % 60000) / 1000);
    return `${hours.toString().padStart(2, '0')}:${minutes
      .toString()
      .padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
  }, [stats.startTime]);

  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar barStyle="dark-content" />
      <ScrollView contentContainerStyle={styles.container}>
        <View style={styles.header}>
          <Pressable onPress={() => setInfoVisible(true)}>
            <Text style={styles.title}>Contactor based Multi Phase Switch for Solar Power</Text>
          </Pressable>
          <View style={styles.systemStatus}>
            <Text style={styles.systemStatusText}>{systemStatus}</Text>
            <Text style={styles.timestamp}>{timestamp}</Text>
          </View>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Phase Monitoring</Text>
          <View style={styles.grid}>
            <View style={styles.gridRow}>
              <View style={[styles.gridCell, styles.gridHeaderCell]} />
              <View style={[styles.gridCell, styles.gridHeaderCell]}>
                <Text style={styles.gridHeaderText}>Voltage (V)</Text>
              </View>
              <View style={[styles.gridCell, styles.gridHeaderCell]}>
                <Text style={styles.gridHeaderText}>Current (A)</Text>
              </View>
              <View style={[styles.gridCell, styles.gridHeaderCell]}>
                <Text style={styles.gridHeaderText}>Power (W)</Text>
              </View>
            </View>
            {PHASES.map(phase => {
              const phaseStyle = phase === 'R' ? styles.phaseR : phase === 'Y' ? styles.phaseY : styles.phaseB;
              return (
                <View key={phase} style={styles.gridRow}>
                  <View style={[styles.gridCell, styles.gridPhaseCell, phaseStyle]}>
                    <Text style={styles.gridPhaseText}>Phase {phase}</Text>
                  </View>
                  <View style={[styles.gridCell, phaseStyle]}>
                    <Text style={styles.gridValueText}>{phaseData[phase].voltage.toFixed(2)} V</Text>
                  </View>
                  <View style={[styles.gridCell, phaseStyle]}>
                    <Text style={styles.gridValueText}>{phaseData[phase].current.toFixed(2)} A</Text>
                  </View>
                  <View style={[styles.gridCell, phaseStyle]}>
                    <Text style={styles.gridValueText}>{phaseData[phase].power.toFixed(2)} W</Text>
                  </View>
                </View>
              );
            })}
          </View>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Phase Connection Status</Text>
          <View style={styles.indicatorsContainer}>
            {PHASES.map(phase => {
              const phaseStyle = phase === 'R' ? styles.ledR : phase === 'Y' ? styles.ledY : styles.ledB;
              const active = currentPhase === phase;
              return (
                <View key={phase} style={styles.indicator}>
                  <View style={[styles.led, phaseStyle, active && styles.ledActive]} />
                  <Text style={styles.indicatorLabel}>Phase {phase}</Text>
                </View>
              );
            })}
          </View>
          <Text style={styles.currentPhaseText}>Currently Connected: {currentPhase ?? 'None'}</Text>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>System Log</Text>
          <View style={styles.logContainer}>
            {logEntries.slice(-12).map((entry, idx) => (
              <Text key={`${entry}-${idx}`} style={styles.logEntry}>{entry}</Text>
            ))}
          </View>
          <TouchableOpacity style={styles.clearButton} onPress={clearLog}>
            <Text style={styles.clearButtonText}>Clear Log</Text>
          </TouchableOpacity>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Configuration</Text>
          <View style={styles.inputRow}>
            <Text style={styles.inputLabel}>Boot Time (seconds)</Text>
            <TextInput style={styles.input} value={bootTimeSec} onChangeText={setBootTimeSec} keyboardType="numeric" />
          </View>
          <View style={styles.inputRow}>
            <Text style={styles.inputLabel}>Switch Delay (seconds)</Text>
            <TextInput style={styles.input} value={switchDelaySec} onChangeText={setSwitchDelaySec} keyboardType="numeric" />
          </View>
          <View style={styles.inputRow}>
            <Text style={styles.inputLabel}>Hysteresis (W)</Text>
            <TextInput style={styles.input} value={hysteresisW} onChangeText={setHysteresisW} keyboardType="numeric" />
          </View>
          <View style={styles.inputRow}>
            <Text style={styles.inputLabel}>Voltage Min (V)</Text>
            <TextInput style={styles.input} value={vMin} onChangeText={setVMin} keyboardType="numeric" />
          </View>
          <View style={styles.inputRow}>
            <Text style={styles.inputLabel}>Voltage Max (V)</Text>
            <TextInput style={styles.input} value={vMax} onChangeText={setVMax} keyboardType="numeric" />
          </View>
          <View style={styles.inputRow}>
            <Text style={styles.inputLabel}>Switch Mode</Text>
            <TextInput style={styles.input} value={switchMode} onChangeText={setSwitchMode} />
          </View>
          <View style={styles.buttonRow}>
            <TouchableOpacity style={styles.button} onPress={startSystem}>
              <Text style={styles.buttonText}>Start System</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.button} onPress={resetSystem}>
              <Text style={styles.buttonText}>Reset System</Text>
            </TouchableOpacity>
            <TouchableOpacity style={[styles.button, styles.danger]} onPress={emergencyStop}>
              <Text style={styles.buttonText}>Emergency Stop</Text>
            </TouchableOpacity>
          </View>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Test Data Input</Text>
          <TextInput
            style={[styles.input, styles.textArea]}
            value={testJson}
            onChangeText={setTestJson}
            placeholder='{"timestamp":123, "phases": {"R": {...}, "Y": {...}, "B": {...}}}'
            multiline
          />
          <View style={styles.buttonRow}>
            <TouchableOpacity style={styles.button} onPress={sendTestData}>
              <Text style={styles.buttonText}>Send Test Data</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.button} onPress={startSimulation}>
              <Text style={styles.buttonText}>Start Simulation</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.button} onPress={stopSimulation}>
              <Text style={styles.buttonText}>Stop Simulation</Text>
            </TouchableOpacity>
          </View>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>WebSocket Integration</Text>
          <View style={styles.inputRow}>
            <Text style={styles.inputLabel}>WebSocket URL</Text>
            <TextInput style={styles.input} value={wsUrl} onChangeText={setWsUrl} autoCapitalize="none" />
          </View>
          <View style={styles.buttonRow}>
            <TouchableOpacity style={styles.button} onPress={connectWebSocket}>
              <Text style={styles.buttonText}>Connect WebSocket</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.button} onPress={disconnectWebSocket}>
              <Text style={styles.buttonText}>Disconnect</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.buttonSecondary} onPress={() => setInfoVisible(true)}>
              <Text style={styles.buttonSecondaryText}>Need Help?</Text>
            </TouchableOpacity>
          </View>
          <Text style={styles.statusText}>Status: {wsConnected ? 'Connected' : 'Disconnected'}</Text>
        </View>
      </ScrollView>

      <Modal visible={infoVisible} transparent animationType="fade" onRequestClose={() => setInfoVisible(false)}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <Text style={styles.modalTitle}>System Information</Text>
            <Text style={styles.infoText}>Current State: {currentState}</Text>
            <Text style={styles.infoText}>Uptime: {uptimeText}</Text>
            <Text style={styles.infoText}>Total Switches: {stats.switchCount}</Text>
            <Text style={styles.infoText}>Last Switch: {stats.lastSwitchTime ? new Date(stats.lastSwitchTime).toLocaleTimeString() : 'Never'}</Text>
            <Text style={styles.infoText}>WebSocket URL: {wsUrl}</Text>
            <Text style={styles.infoText}>WebSocket Status: {wsConnected ? 'Connected' : 'Disconnected'}</Text>
            <Pressable style={styles.modalClose} onPress={() => setInfoVisible(false)}>
              <Text style={styles.modalCloseText}>Close</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: '#f7f3ea',
  },
  container: {
    padding: 16,
    paddingBottom: 32,
  },
  header: {
    marginBottom: 12,
  },
  title: {
    fontSize: 22,
    fontWeight: '700',
    color: '#1f1f1f',
    marginBottom: 8,
  },
  systemStatus: {
    backgroundColor: '#f1e6d6',
    padding: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#e0d0b7',
  },
  systemStatusText: {
    fontSize: 14,
    fontWeight: '600',
    color: '#2f2f2f',
  },
  timestamp: {
    marginTop: 4,
    fontSize: 12,
    color: '#5a5a5a',
  },
  section: {
    marginTop: 20,
    padding: 14,
    backgroundColor: '#fff8f0',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#e6d9c7',
  },
  sectionTitle: {
    fontSize: 16,
    fontWeight: '600',
    marginBottom: 10,
    color: '#2f2f2f',
  },
  grid: {
    borderWidth: 1,
    borderColor: '#e6d9c7',
    borderRadius: 10,
    overflow: 'hidden',
  },
  gridRow: {
    flexDirection: 'row',
  },
  gridCell: {
    flex: 1,
    paddingVertical: 8,
    paddingHorizontal: 6,
    borderRightWidth: 1,
    borderColor: '#e6d9c7',
    alignItems: 'center',
    justifyContent: 'center',
  },
  gridHeaderCell: {
    backgroundColor: '#f1e6d6',
  },
  gridHeaderText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#3a3a3a',
    textAlign: 'center',
  },
  gridPhaseCell: {
    alignItems: 'flex-start',
  },
  gridPhaseText: {
    fontWeight: '700',
    color: '#2f2f2f',
  },
  gridValueText: {
    color: '#2f2f2f',
    fontSize: 12,
  },
  phaseR: {
    backgroundColor: '#ffe5e5',
  },
  phaseY: {
    backgroundColor: '#fff3d6',
  },
  phaseB: {
    backgroundColor: '#e4f0ff',
  },
  indicatorsContainer: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 10,
  },
  indicator: {
    alignItems: 'center',
  },
  indicatorLabel: {
    marginTop: 6,
    fontSize: 12,
    color: '#2f2f2f',
  },
  led: {
    width: 18,
    height: 18,
    borderRadius: 9,
    opacity: 0.35,
  },
  ledActive: {
    opacity: 1,
    shadowColor: '#000',
    shadowOpacity: 0.2,
    shadowRadius: 4,
    elevation: 3,
  },
  ledR: {
    backgroundColor: '#d93a3a',
  },
  ledY: {
    backgroundColor: '#f2b705',
  },
  ledB: {
    backgroundColor: '#2f6fe4',
  },
  currentPhaseText: {
    fontWeight: '600',
    color: '#1d4f91',
  },
  buttonRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  button: {
    backgroundColor: '#3b6ea5',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 8,
    marginRight: 8,
    marginBottom: 8,
  },
  buttonSecondary: {
    backgroundColor: '#efe4d5',
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 8,
    marginRight: 8,
    marginBottom: 8,
  },
  buttonSecondaryText: {
    color: '#4a3a2d',
    fontWeight: '600',
  },
  danger: {
    backgroundColor: '#b53b3b',
  },
  buttonText: {
    color: '#fff',
    fontWeight: '600',
  },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 10,
  },
  inputLabel: {
    width: 130,
    color: '#333',
  },
  input: {
    flex: 1,
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#d9cbb7',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    color: '#222',
  },
  textArea: {
    minHeight: 80,
    textAlignVertical: 'top',
  },
  statusText: {
    marginTop: 8,
    color: '#2f2f2f',
  },
  logContainer: {
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#e6d9c7',
    borderRadius: 8,
    padding: 10,
    minHeight: 100,
  },
  clearButton: {
    marginTop: 10,
    alignSelf: 'flex-start',
    backgroundColor: '#efe4d5',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 6,
  },
  clearButtonText: {
    color: '#4a3a2d',
    fontWeight: '600',
  },
  infoText: {
    color: '#2f2f2f',
    marginBottom: 4,
  },
  logEntry: {
    fontSize: 12,
    color: '#4a4a4a',
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.4)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  modalContent: {
    width: '100%',
    backgroundColor: '#fff8f0',
    borderRadius: 12,
    padding: 18,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: '700',
    marginBottom: 12,
    color: '#2f2f2f',
  },
  modalClose: {
    marginTop: 12,
    alignSelf: 'flex-end',
    backgroundColor: '#3b6ea5',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
  },
  modalCloseText: {
    color: '#fff',
    fontWeight: '600',
  },
});
