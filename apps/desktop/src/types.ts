export type ConnectionState = 'connecting' | 'connected' | 'disconnected' | 'error';

export interface SerialLine {
  id: number;
  port: string;
  line: string;
  encoding: 'utf8' | 'hex';
  ts: number;
}

export interface TelemetrySnapshot {
  status: 'OK' | 'HARDWARE_NOT_CONNECTED' | 'SENSOR_DISCONNECTED';
  bus_v: number | null;
  current_ma: number | null;
  power_mw: number | null;
  ts: number | null;
}

export interface HazardAlert {
  id: number;
  severity: string;
  message: string;
}

export interface AgentActivity {
  id: number;
  tool: string;
  status: string;
  ts: number;
}

export interface MqttMessage {
  id: number;
  topic: string;
  payload: string;
  ts: number;
}

export interface BuildLogEntry {
  action: 'compile' | 'flash';
  success: boolean;
  raw_log: string;
  flash_usage_pct?: number | null;
  ram_usage_pct?: number | null;
}

export interface ConnectedDevice {
  port: string;
  description: string;
  vid: string | null;
  pid: string | null;
  detected_board: string;
  role: string;
  is_open: boolean;
}

export interface ChipDetectInfo {
  success: boolean;
  port: string;
  chip_model: string | null;
  crystal: string | null;
  flash_size: string | null;
  mac: string | null;
  recommended_kb_board: string;
}

export interface BoardPinMeta {
  functions: string[];
  strapping?: boolean;
  input_only?: boolean;
  power_rail?: boolean;
  safe_general_use?: boolean;
  note?: string;
}

export type ServerEvent =
  | { event: 'SERIAL_DATA'; port: string; line: string; encoding?: 'utf8' | 'hex'; ts: number }
  | { event: 'PORT_PAUSED_FOR_FLASH'; port: string; triggered_by: string }
  | { event: 'PORT_RESUMED'; port: string }
  | {
      event: 'TELEMETRY_UPDATE';
      status: 'OK' | 'HARDWARE_NOT_CONNECTED' | 'SENSOR_DISCONNECTED';
      bus_v: number | null;
      current_ma: number | null;
      power_mw: number | null;
      ts: number;
    }
  | { event: 'ELECTRICAL_HAZARD'; severity: string; message: string }
  | { event: 'FILE_CHANGED'; rel_path: string; triggered_by: string }
  | { event: 'MCP_TOOL_CALLED'; tool: string; status: string; call_id?: string }
  | { event: 'MQTT_MESSAGE'; topic: string; payload: string; ts: number }
  | {
      event: 'BUILD_OUTPUT';
      action: 'compile' | 'flash';
      success: boolean;
      raw_log: string;
      flash_usage_pct?: number | null;
      ram_usage_pct?: number | null;
    };

export type ClientCommand =
  | { action: 'SERIAL_OPEN'; port: string; baudrate: number }
  | { action: 'SERIAL_CLOSE'; port: string }
  | { action: 'SERIAL_SEND'; port: string; payload: string; append_newline: boolean }
  | { action: 'BOARD_RESET'; port: string; mode: 'normal' | 'bootloader' };
