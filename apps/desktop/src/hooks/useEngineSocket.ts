import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AgentActivity,
  BuildLogEntry,
  ClientCommand,
  ConnectionState,
  HazardAlert,
  MqttMessage,
  SerialLine,
  ServerEvent,
  TelemetrySnapshot,
} from '../types';

const MAX_SERIAL_LINES = 10000;

const INITIAL_TELEMETRY: TelemetrySnapshot = {
  status: 'HARDWARE_NOT_CONNECTED',
  bus_v: null,
  current_ma: null,
  power_mw: null,
  ts: null,
};

export function useEngineSocket(wsUrl: string) {
  const [connState, setConnState] = useState<ConnectionState>('disconnected');
  const [serialLines, setSerialLines] = useState<SerialLine[]>([]);
  const [pausedPort, setPausedPort] = useState<string | null>(null);
  const [telemetry, setTelemetry] = useState<TelemetrySnapshot>(INITIAL_TELEMETRY);
  const [hazards, setHazards] = useState<HazardAlert[]>([]);
  const [activities, setActivities] = useState<AgentActivity[]>([]);
  const [mqttMessages, setMqttMessages] = useState<MqttMessage[]>([]);
  const [buildLog, setBuildLog] = useState<BuildLogEntry | null>(null);
  const [lastChangedFile, setLastChangedFile] = useState<string | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const seqRef = useRef(1);

  useEffect(() => {
    let closed = false;
    let reconnectTimer: number | undefined;

    function connect() {
      if (closed) return;
      setConnState('connecting');
      try {
        const ws = new WebSocket(wsUrl);
        wsRef.current = ws;

        ws.onopen = () => {
          if (!closed) setConnState('connected');
        };

        ws.onmessage = (msg) => {
          try {
            const parsed = JSON.parse(String(msg.data)) as ServerEvent;
            const id = seqRef.current++;

            switch (parsed.event) {
              case 'SERIAL_DATA':
                setSerialLines((prev) => {
                  const next = [
                    ...prev,
                    {
                      id,
                      port: parsed.port,
                      line: parsed.line,
                      encoding: parsed.encoding ?? 'utf8',
                      ts: parsed.ts,
                    },
                  ];
                  return next.length > MAX_SERIAL_LINES ? next.slice(-MAX_SERIAL_LINES) : next;
                });
                break;
              case 'PORT_PAUSED_FOR_FLASH':
                setPausedPort(parsed.port);
                break;
              case 'PORT_RESUMED':
                setPausedPort(null);
                break;
              case 'TELEMETRY_UPDATE':
                setTelemetry({
                  status: parsed.status,
                  bus_v: parsed.bus_v,
                  current_ma: parsed.current_ma,
                  power_mw: parsed.power_mw,
                  ts: parsed.ts,
                });
                break;
              case 'ELECTRICAL_HAZARD':
                setHazards((prev) => [{ id, severity: parsed.severity, message: parsed.message }, ...prev.slice(0, 19)]);
                break;
              case 'FILE_CHANGED':
                setLastChangedFile(parsed.rel_path);
                break;
              case 'MCP_TOOL_CALLED':
                setActivities((prev) => [
                  { id, tool: parsed.tool, status: parsed.status, ts: Math.floor(Date.now() / 1000) },
                  ...prev.slice(0, 49),
                ]);
                break;
              case 'MQTT_MESSAGE':
                setMqttMessages((prev) => [
                  { id, topic: parsed.topic, payload: parsed.payload, ts: parsed.ts },
                  ...prev.slice(0, 99),
                ]);
                break;
              case 'BUILD_OUTPUT':
                setBuildLog({
                  action: parsed.action,
                  success: parsed.success,
                  raw_log: parsed.raw_log,
                  flash_usage_pct: parsed.flash_usage_pct,
                  ram_usage_pct: parsed.ram_usage_pct,
                });
                break;
            }
          } catch {
            // Ignore malformed non-JSON frames safely
          }
        };

        ws.onerror = () => {
          if (!closed) setConnState('error');
        };

        ws.onclose = () => {
          if (!closed) {
            setConnState('disconnected');
            setTelemetry(INITIAL_TELEMETRY);
            reconnectTimer = window.setTimeout(connect, 3000);
          }
        };
      } catch {
        setConnState('error');
      }
    }

    connect();
    return () => {
      closed = true;
      if (reconnectTimer !== undefined) window.clearTimeout(reconnectTimer);
      const ws = wsRef.current;
      if (ws) {
        if (ws.readyState === WebSocket.CONNECTING) {
          ws.onopen = () => ws.close();
        } else if (ws.readyState === WebSocket.OPEN) {
          ws.close();
        }
      }
    };
  }, [wsUrl]);

  const sendCommand = useCallback((cmd: ClientCommand): boolean => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify(cmd));
    return true;
  }, []);

  const clearSerial = useCallback(() => setSerialLines([]), []);

  return {
    connState,
    serialLines,
    pausedPort,
    telemetry,
    hazards,
    activities,
    mqttMessages,
    buildLog,
    lastChangedFile,
    sendCommand,
    clearSerial,
  };
}
