import { useCallback, useEffect, useMemo, useState } from 'react';
import { useWorkbenchLayout } from '../hooks/useWorkbenchLayout';
import type { BoardPinMeta, ConnectedDevice, TelemetrySnapshot } from '../types';

interface LivePinState {
  gpio: number;
  mode: string;
  val: number;
  device: string;
}

interface CalProfileSummary {
  id: number;
  sensor_name: string;
  unit: string;
  slope: number;
  offset: number;
  r_squared: number;
}

interface WiringAlloc {
  component_id: string;
  protocol: string;
  sda?: string;
  scl?: string;
  i2c_address?: string;
  available_i2c_addresses?: string[];
  pins?: string[];
}

interface SafetyViolation {
  code?: string;
  severity: string;
  message: string;
}

interface SketchPreviewData {
  ok: boolean;
  error?: string;
  board_id?: string;
  code?: string;
  lib_deps?: string[];
  platformio_ini_snippet?: string;
  pin_map?: { component_id: string; signal: string; board_pin: string; arduino_pin: string }[];
  safety_notes?: string[];
  written_to_project?: string | null;
}

interface TopologyCanvasProps {
  apiBase: string;
  sessionToken: string;
  projectPath: string;
  activeBoardId: string;
  activePort: string;
  baudrate: number;
  kbBoards: string[];
  kbComponents: string[];
  pins: Record<string, BoardPinMeta>;
  devices: ConnectedDevice[];
  telemetry: TelemetrySnapshot;
  serialLines: string[];
  mqttCount: number;
  onSelectBoard: (boardId: string) => void;
  onOpenPort: (port: string, baud: number) => void;
  onClosePort: (port: string) => void;
  onSendSerial: (port: string, payload: string) => void;
  onFilesUpdated: () => void;
}

interface WireEdge {
  id: string;
  moduleId: string;
  modulePin: string;
  mcuPin: string;
  color: string;
  kind: 'power' | 'i2c' | 'signal' | 'hazard';
  liveActive: boolean;
}

export function TopologyCanvas({
  apiBase,
  sessionToken,
  projectPath,
  activeBoardId,
  activePort,
  baudrate,
  kbBoards,
  kbComponents,
  pins,
  devices,
  telemetry,
  serialLines,
  mqttCount,
  onSelectBoard,
  onOpenPort,
  onClosePort,
  onSendSerial,
  onFilesUpdated,
}: TopologyCanvasProps) {
  const [selectedModules, setSelectedModules] = useState<string[]>(['bme280', 'ssd1306-oled', 'ina219']);
  const {
    layout: panelLayout,
    startResizeLeft,
    startResizeRight,
    toggleLeft,
    toggleRight,
  } = useWorkbenchLayout('micron_topo_layout_v1');
  const [allocations, setAllocations] = useState<WiringAlloc[]>([]);
  const [i2cOverrides, setI2cOverrides] = useState<Record<string, string>>({});
  const [violations, setViolations] = useState<SafetyViolation[]>([]);
  const [estimatedMa, setEstimatedMa] = useState<number>(0);
  const [calProfiles, setCalProfiles] = useState<CalProfileSummary[]>([]);
  const [dbRows, setDbRows] = useState<number>(0);
  const [zoom, setZoom] = useState<number>(1);
  const [selectedTarget, setSelectedTarget] = useState<{
    kind: 'mcu' | 'module' | 'pin' | 'power' | 'pipeline';
    id: string;
  }>({ kind: 'mcu', id: activeBoardId });
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // Quick inline calibration state inside topology inspector
  const [calRaw1, setCalRaw1] = useState('0');
  const [calRef1, setCalRef1] = useState('0');
  const [calRaw2, setCalRaw2] = useState('4095');
  const [calRef2, setCalRef2] = useState('3.3');

  // C++ Wiring Sketch Generator Modal state
  const [sketchOpen, setSketchOpen] = useState(false);
  const [sketchBusy, setSketchBusy] = useState(false);
  const [includeMicronLink, setIncludeMicronLink] = useState(true);
  const [sketchData, setSketchData] = useState<SketchPreviewData | null>(null);
  const [copiedSketch, setCopiedSketch] = useState(false);

  const authHeaders = useCallback(
    (): HeadersInit => ({
      Authorization: `Bearer ${sessionToken}`,
      'Content-Type': 'application/json',
    }),
    [sessionToken],
  );

  const refreshTopologyData = useCallback(async () => {
    if (!sessionToken) return;
    const [cRes, tRes] = await Promise.all([
      fetch(`${apiBase}/api/calibration/list?limit=12`, { headers: authHeaders() }),
      fetch(`${apiBase}/api/iot/db/tables`, { headers: authHeaders() }),
    ]);
    if (cRes.ok) {
      const cData = (await cRes.json()) as { ok: boolean; profiles?: CalProfileSummary[] };
      if (cData.ok && cData.profiles) setCalProfiles(cData.profiles);
    }
    if (tRes.ok) {
      const tData = (await tRes.json()) as { ok: boolean; tables?: { table: string; rows: number }[] };
      if (tData.ok && tData.tables) {
        setDbRows(tData.tables.reduce((acc, item) => acc + item.rows, 0));
      }
    }

    if (selectedModules.length === 0) {
      setAllocations([]);
      setViolations([]);
      return;
    }

    const recRes = await fetch(`${apiBase}/api/wiring/recommend`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ board_id: activeBoardId, component_ids: selectedModules }),
    });
    if (recRes.ok) {
      const recData = (await recRes.json()) as { ok: boolean; allocations?: WiringAlloc[] };
      const allocs = (recData.allocations ?? []).map((a) => ({
        ...a,
        i2c_address: i2cOverrides[a.component_id] ?? a.i2c_address,
      }));
      setAllocations(allocs);

      // Run electrical safety validation against the allocated pins (including user I2C address overrides)
      const connections: {
        pin: string;
        component_id: string;
        signal_voltage_v: number;
        i2c_address?: string;
      }[] = [];
      for (const a of allocs) {
        const sigV = a.component_id === 'hc-sr04' || a.component_id === 'relay-module-5v' ? 5.0 : 3.3;
        if (a.sda) {
          connections.push({
            pin: a.sda,
            component_id: a.component_id,
            signal_voltage_v: 3.3,
            i2c_address: a.i2c_address,
          });
        }
        if (a.scl) {
          connections.push({
            pin: a.scl,
            component_id: a.component_id,
            signal_voltage_v: 3.3,
            i2c_address: a.i2c_address,
          });
        }
        for (const p of a.pins ?? []) {
          connections.push({ pin: p, component_id: a.component_id, signal_voltage_v: sigV });
        }
      }
      const valRes = await fetch(`${apiBase}/api/wiring/validate`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          board_id: activeBoardId,
          connections,
          wifi_enabled: true,
        }),
      });
      if (valRes.ok) {
        const valData = (await valRes.json()) as {
          valid?: boolean;
          hazards?: string[];
          warnings?: string[];
          total_estimated_ma?: number;
        };
        const mapped: SafetyViolation[] = [
          ...(valData.hazards ?? []).map((msg) => ({ severity: 'ELECTRICAL_HAZARD', message: msg })),
          ...(valData.warnings ?? []).map((msg) => ({ severity: 'WARNING', message: msg })),
        ];
        setViolations(mapped);
        setEstimatedMa(valData.total_estimated_ma ?? 0);
      }
    }
  }, [activeBoardId, apiBase, authHeaders, i2cOverrides, selectedModules, sessionToken]);

  useEffect(() => {
    void refreshTopologyData();
  }, [refreshTopologyData]);

  // Parse live MicronLink GPIO pin states from serialLines
  const livePinsMap = useMemo(() => {
    const map = new Map<string, LivePinState>();
    for (const line of serialLines) {
      if (!line.includes('"ml":"pin"')) continue;
      try {
        const parsed = JSON.parse(line.trim()) as {
          ml?: string;
          gpio?: number;
          mode?: string;
          val?: number;
          device?: string;
        };
        if (parsed.ml === 'pin' && typeof parsed.gpio === 'number') {
          map.set(`GPIO${parsed.gpio}`, {
            gpio: parsed.gpio,
            mode: parsed.mode ?? 'IO',
            val: parsed.val ?? 0,
            device: parsed.device ?? activePort,
          });
        }
      } catch {
        // ignore non-JSON
      }
    }
    return map;
  }, [activePort, serialLines]);

  const toggleModule = (cid: string) => {
    setSelectedModules((prev) =>
      prev.includes(cid) ? prev.filter((item) => item !== cid) : [...prev, cid],
    );
  };

  // Build exact wire connections & active pin list
  const { wires, activeMcuPins } = useMemo(() => {
    const edges: WireEdge[] = [];
    const pinSet = new Set<string>(['3V3', 'GND']);
    const hasHazard = violations.some((v) => v.severity === 'ELECTRICAL_HAZARD');

    for (const alloc of allocations) {
      edges.push({
        id: `${alloc.component_id}-vcc`,
        moduleId: alloc.component_id,
        modulePin: 'VCC',
        mcuPin: '3V3',
        color: '#ef4444',
        kind: 'power',
        liveActive: telemetry.status === 'OK',
      });
      edges.push({
        id: `${alloc.component_id}-gnd`,
        moduleId: alloc.component_id,
        modulePin: 'GND',
        mcuPin: 'GND',
        color: '#64748b',
        kind: 'power',
        liveActive: false,
      });
      if (alloc.sda) {
        pinSet.add(alloc.sda);
        edges.push({
          id: `${alloc.component_id}-sda`,
          moduleId: alloc.component_id,
          modulePin: 'SDA',
          mcuPin: alloc.sda,
          color: '#38bdf8',
          kind: 'i2c',
          liveActive: livePinsMap.has(alloc.sda) || serialLines.length > 0,
        });
      }
      if (alloc.scl) {
        pinSet.add(alloc.scl);
        edges.push({
          id: `${alloc.component_id}-scl`,
          moduleId: alloc.component_id,
          modulePin: 'SCL',
          mcuPin: alloc.scl,
          color: '#818cf8',
          kind: 'i2c',
          liveActive: livePinsMap.has(alloc.scl) || serialLines.length > 0,
        });
      }
      for (const [idx, p] of (alloc.pins ?? []).entries()) {
        pinSet.add(p);
        edges.push({
          id: `${alloc.component_id}-sig-${idx}`,
          moduleId: alloc.component_id,
          modulePin: idx === 0 ? 'SIG' : `IO${idx}`,
          mcuPin: p,
          color: hasHazard ? '#ef4444' : '#10b981',
          kind: hasHazard ? 'hazard' : 'signal',
          liveActive: livePinsMap.has(p),
        });
      }
    }

    // Always include live pins reported by hardware even if not in module list
    for (const liveKey of livePinsMap.keys()) {
      pinSet.add(liveKey);
    }

    // Pad with notable board GPIOs so the MCU looks like a real chip
    for (const fallback of Object.keys(pins).slice(0, 10)) {
      if (pinSet.size >= 10) break;
      pinSet.add(fallback);
    }

    return { wires: edges, activeMcuPins: Array.from(pinSet).slice(0, 12) };
  }, [allocations, livePinsMap, pins, serialLines.length, telemetry.status, violations]);

  const installMicronLink = async () => {
    setStatusMsg('Installing MicronLink library...');
    const res = await fetch(`${apiBase}/api/libs/install-micronlink`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ project_path: projectPath }),
    });
    const data = (await res.json()) as { ok: boolean; installed_path?: string; error?: string };
    if (data.ok) {
      setStatusMsg(`Installed to ${projectPath}/${data.installed_path}`);
      onFilesUpdated();
    } else {
      setStatusMsg(`Error: ${data.error ?? 'failed'}`);
    }
  };

  const runQuickCalibration = async (sensorName: string) => {
    const res = await fetch(`${apiBase}/api/calibration/compute`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        sensor_name: sensorName,
        unit: 'u',
        board_id: activeBoardId,
        points: [
          { raw: Number(calRaw1), ref: Number(calRef1) },
          { raw: Number(calRaw2), ref: Number(calRef2) },
        ],
        project_path: projectPath,
        write_to_project: true,
      }),
    });
    const data = (await res.json()) as { ok: boolean; written_to_project?: string; error?: string };
    if (data.ok) {
      setStatusMsg(`Calibrated ${sensorName} -> ${data.written_to_project}`);
      onFilesUpdated();
      await refreshTopologyData();
    } else {
      setStatusMsg(`Calibration error: ${data.error ?? 'failed'}`);
    }
  };

  const generateSketch = async (opts?: { write?: boolean; withLink?: boolean }) => {
    const write = opts?.write ?? false;
    const withLink = opts?.withLink ?? includeMicronLink;
    setSketchBusy(true);
    setSketchOpen(true);
    try {
      const res = await fetch(`${apiBase}/api/codegen/wiring-sketch`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          board_id: activeBoardId,
          allocations,
          include_micronlink: withLink,
          project_path: projectPath,
          write_to_project: write,
        }),
      });
      const data = (await res.json()) as SketchPreviewData;
      setSketchData(data);
      if (write && data.ok && data.written_to_project) {
        setStatusMsg(`Wrote ${projectPath}/${data.written_to_project}`);
        onFilesUpdated();
      }
    } catch (err) {
      setSketchData({
        ok: false,
        error: err instanceof Error ? err.message : 'Sketch generation failed',
      });
    } finally {
      setSketchBusy(false);
    }
  };

  const activeDev = devices.find((d) => d.port === activePort);
  const availableModules =
    kbComponents.length > 0
      ? kbComponents
      : [
          'ads1115',
          'aht20',
          'bh1750',
          'bme280',
          'dht11',
          'ds18b20',
          'hc-sr04',
          'ina219',
          'ina226',
          'mpu6050',
          'relay-module-5v',
          'sg90-servo',
          'ssd1306-oled',
          'vl53l0x',
          'ws2812b-strip',
        ];

  // Compute deterministic Y coordinates for modules and MCU pins
  const svgHeight = Math.max(520, 120 + Math.max(allocations.length * 102, activeMcuPins.length * 36));
  const mcuTop = 64;
  const mcuHeight = Math.max(380, activeMcuPins.length * 34 + 68);

  const pinYMap = new Map<string, number>();
  activeMcuPins.forEach((pinName, idx) => {
    pinYMap.set(pinName, mcuTop + 64 + idx * 32);
  });

  const isPowerLive = telemetry.status === 'OK';
  const serialActive = serialLines.length > 0;
  const mqttActive = mqttCount > 0;

  const selectedPinMeta = selectedTarget.kind === 'pin' ? pins[selectedTarget.id] : null;
  const selectedLivePin = selectedTarget.kind === 'pin' ? livePinsMap.get(selectedTarget.id) : null;

  return (
    <div className="wb-shell">
      {/* Left Rail: Modules, Power & Serial Connection (Resizable & Collapsible) */}
      {panelLayout.leftCollapsed ? (
        <div className="collapsed-rail collapsed-rail-left" data-testid="topo-left-collapsed">
          <button
            type="button"
            className="collapsed-rail-btn"
            aria-label="Expand Modules Rail"
            title="Expand Modules Rail"
            onClick={toggleLeft}
          >
            »
          </button>
          <span className="collapsed-rail-label">Modules</span>
        </div>
      ) : (
        <>
          <aside className="wb-rail" data-testid="topo-left-rail" style={{ width: `${panelLayout.leftWidth}px` }}>
            <div className="rail-top-bar">
              <span>Hardware &amp; Modules</span>
              <button
                type="button"
                className="collapsed-rail-btn"
                aria-label="Minimize Modules Rail"
                title="Minimize Left Rail"
                onClick={toggleLeft}
              >
                «
              </button>
            </div>
        <div className="wb-section">
          <div className="wb-section-title">
            <span>Hardware Port</span>
            <span className={activeDev?.is_open ? 'badge-ok' : 'badge-muted'}>
              {activeDev?.is_open ? 'OPEN' : 'IDLE'}
            </span>
          </div>
          <label className="field-label">
            Target Board Profile
            <select
              className="select-input"
              aria-label="Topology Board Profile"
              value={activeBoardId}
              onChange={(e) => onSelectBoard(e.target.value)}
            >
              {(kbBoards.length > 0 ? kbBoards : [activeBoardId]).map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
          </label>
          <div className="hint-text">
            Active Port: <code>{activePort}</code> ({baudrate} bps)
          </div>
          <div className="inline-row">
            <button
              className="btn-accent flex-grow"
              onClick={() => onOpenPort(activePort, baudrate)}
            >
              Open Serial
            </button>
            <button className="btn-sm" onClick={() => onClosePort(activePort)}>
              Close
            </button>
          </div>
        </div>

        <div className="wb-section">
          <div className="wb-section-title">
            <span>Active Circuit Modules</span>
            <span className="badge-muted">{selectedModules.length}</span>
          </div>
          <div className="stack-col" style={{ gap: 6 }}>
            {availableModules.map((cid) => {
              const active = selectedModules.includes(cid);
              return (
                <button
                  key={cid}
                  type="button"
                  className={`module-chip ${active ? 'is-active' : ''}`}
                  onClick={() => toggleModule(cid)}
                >
                  <span>{cid}</span>
                  <span className={active ? 'badge-ok' : 'badge-muted'}>
                    {active ? 'WIRED' : '+ ADD'}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="wb-section">
          <div className="wb-section-title">
            <span>Power &amp; Safety</span>
            <span className={violations.length === 0 ? 'badge-ok' : 'badge-warn'}>
              {violations.length === 0 ? 'SAFE' : `${violations.length} WARN`}
            </span>
          </div>
          <div className="hint-text tabular-nums">
            Est. Peak Current Budget: <strong>{estimatedMa.toFixed(1)} mA</strong> / 500 mA USB
          </div>
          {isPowerLive ? (
            <div className="hint-text tabular-nums">
              Live Bridge: <strong>{telemetry.bus_v?.toFixed(2)}V</strong> /{' '}
              <strong>{telemetry.current_ma?.toFixed(1)}mA</strong> /{' '}
              <strong>{telemetry.power_mw?.toFixed(1)}mW</strong>
            </div>
          ) : (
            <div className="hint-text">
              Status: <code>{telemetry.status}</code> (connect INA219/INA226 bridge for live rail readings).
            </div>
          )}
          {violations.map((v, i) => (
            <div key={i} className="diag-item">
              <strong>[{v.severity}]</strong> {v.message}
            </div>
          ))}
        </div>
          </aside>
          <div
            className="resizer-v"
            data-testid="topo-left-resizer"
            role="separator"
            aria-orientation="vertical"
            title="Drag to resize left rail"
            onMouseDown={(ev) => startResizeLeft(ev.clientX)}
          />
        </>
      )}

      {/* Center Interactive Hardware Schematic Canvas */}
      <section className="wb-canvas-area">
        <div className="wb-canvas-header">
          <div className="inline-row">
            <button className="btn-sm" onClick={toggleLeft} title="Toggle Left Modules Rail">
              {panelLayout.leftCollapsed ? '» Modules' : '« Modules'}
            </button>
            <strong style={{ fontSize: 13 }}>Interactive Circuit, Pinout &amp; Data-Flow Schematic</strong>
            <span className="badge-muted">{wires.length} wires</span>
            <span className="badge-ok">{livePinsMap.size} live pins</span>
          </div>
          <div className="inline-row">
            {statusMsg && <span className="hint-text">{statusMsg}</span>}
            <button className="btn-sm" onClick={() => setZoom((z) => Math.max(0.75, z - 0.15))}>
              -
            </button>
            <span className="hint-text tabular-nums">{Math.round(zoom * 100)}%</span>
            <button className="btn-sm" onClick={() => setZoom((z) => Math.min(1.3, z + 0.15))}>
              +
            </button>
            <button className="btn-sm" onClick={() => void refreshTopologyData()}>
              Refresh
            </button>
            <button
              className="btn-accent"
              data-testid="topo-generate-sketch"
              onClick={() => void generateSketch({ write: false })}
              disabled={allocations.length === 0 || sketchBusy}
            >
              Generate C++ Sketch
            </button>
            <button className="btn-sm" onClick={() => void installMicronLink()}>
              Install MicronLink Lib
            </button>
            <button className="btn-sm" onClick={toggleRight} title="Toggle Right Inspector">
              {panelLayout.rightCollapsed ? '« Inspector' : 'Inspector »'}
            </button>
          </div>
        </div>

        <div className="topology-svg-wrap">
          <svg
            className="topology-svg"
            style={{ transform: `scale(${zoom})`, transformOrigin: 'center top' }}
            viewBox={`0 0 1120 ${svgHeight}`}
            role="img"
            aria-label="Interactive Hardware Schematic, Active Pins, Power Rail, Calibration and Data Flow"
          >
            {/* Column Headers */}
            <text x="36" y="34" fill="#64748b" fontSize="11" fontWeight="700">
              1. MODULES &amp; SENSOR CALIBRATION
            </text>
            <text x="410" y="34" fill="#64748b" fontSize="11" fontWeight="700">
              2. ACTIVE MCU &amp; LIVE PINOUT
            </text>
            <text x="820" y="34" fill="#64748b" fontSize="11" fontWeight="700">
              3. DATA PIPELINE &amp; STORAGE
            </text>

            {/* Curved Wires: Module -> MCU Pin */}
            {wires.map((w) => {
              const modIdx = allocations.findIndex((a) => a.component_id === w.moduleId);
              if (modIdx < 0) return null;
              const startX = 282;
              const pinOffset =
                w.modulePin === 'VCC'
                  ? 22
                  : w.modulePin === 'GND'
                    ? 34
                    : w.modulePin === 'SDA'
                      ? 50
                      : w.modulePin === 'SCL'
                        ? 64
                        : 52;
              const startY = 64 + modIdx * 102 + pinOffset;
              const endX = 412;
              const endY = pinYMap.get(w.mcuPin) ?? mcuTop + 80;
              const midX = (startX + endX) / 2;
              return (
                <g key={w.id}>
                  <path
                    d={`M ${startX} ${startY} C ${midX} ${startY}, ${midX} ${endY}, ${endX} ${endY}`}
                    fill="none"
                    stroke={w.color}
                    strokeWidth={w.liveActive ? '2.8' : '2'}
                    strokeOpacity={w.liveActive ? '1' : '0.72'}
                    strokeDasharray={w.kind === 'hazard' ? '6 4' : w.liveActive ? '8 4' : undefined}
                    className={w.liveActive ? 'flow-animated' : ''}
                  />
                  <circle cx={startX} cy={startY} r="3.5" fill={w.color} />
                  <circle cx={endX} cy={endY} r="3.5" fill={w.color} />
                </g>
              );
            })}

            {/* Data Flow Wires: MCU -> Pipeline */}
            <path
              d={`M 716 ${mcuTop + 95} C 768 ${mcuTop + 95}, 768 118, 820 118`}
              fill="none"
              stroke={serialActive ? '#10b981' : '#334155'}
              strokeWidth="2.4"
              strokeDasharray="6 4"
              className={serialActive ? 'flow-animated' : ''}
            />
            <path
              d={`M 716 ${mcuTop + 175} C 768 ${mcuTop + 175}, 768 232, 820 232`}
              fill="none"
              stroke={mqttActive ? '#38bdf8' : '#334155'}
              strokeWidth="2.4"
              strokeDasharray="6 4"
              className={mqttActive ? 'flow-animated' : ''}
            />
            <path
              d={`M 716 ${mcuTop + 255} C 768 ${mcuTop + 255}, 768 346, 820 346`}
              fill="none"
              stroke={isPowerLive ? '#f59e0b' : '#334155'}
              strokeWidth="2.4"
              strokeDasharray="6 4"
              className={isPowerLive ? 'flow-animated' : ''}
            />

            {/* Column 1: Connected Modules with Calibration Overlays */}
            {allocations.map((alloc, idx) => {
              const y = 64 + idx * 102;
              const matchedCal = calProfiles.find(
                (c) =>
                  c.sensor_name.toLowerCase().includes(alloc.component_id.toLowerCase()) ||
                  (alloc.component_id === 'ina219' && c.sensor_name.toLowerCase().includes('adc')),
              );
              const isSel = selectedTarget.kind === 'module' && selectedTarget.id === alloc.component_id;
              return (
                <g
                  key={alloc.component_id}
                  data-topo-module={alloc.component_id}
                  className="topo-node"
                  onClick={() => setSelectedTarget({ kind: 'module', id: alloc.component_id })}
                >
                  <rect
                    x="36"
                    y={y}
                    width="246"
                    height="86"
                    rx="10"
                    fill="#0f172a"
                    stroke={isSel ? '#38bdf8' : '#25344f'}
                    strokeWidth={isSel ? '2.2' : '1.5'}
                  />
                  <text x="50" y={y + 24} fill="#f1f5f9" fontSize="12.5" fontWeight="700">
                    {alloc.component_id.toUpperCase()}
                  </text>
                  <text x="50" y={y + 42} fill="#94a3b8" fontSize="10.5">
                    Bus: {alloc.protocol} {alloc.i2c_address ? `(${alloc.i2c_address})` : ''}
                  </text>
                  <text x="50" y={y + 60} fill="#7dd3fc" fontSize="10">
                    Pins:{' '}
                    {[alloc.sda && `SDA:${alloc.sda}`, alloc.scl && `SCL:${alloc.scl}`, ...(alloc.pins ?? [])]
                      .filter(Boolean)
                      .join(', ') || 'PWR'}
                  </text>
                  {matchedCal && (
                    <text x="50" y={y + 76} fill="#6ee7b7" fontSize="9.5" fontFamily="var(--font-mono)">
                      CAL: y={matchedCal.slope.toFixed(4)}x{' '}
                      {matchedCal.offset >= 0
                        ? `+ ${matchedCal.offset.toFixed(4)}`
                        : `- ${Math.abs(matchedCal.offset).toFixed(4)}`}{' '}
                      (R²={matchedCal.r_squared.toFixed(3)})
                    </text>
                  )}
                </g>
              );
            })}

            {/* Column 2: Active MCU Package & Physical Pins */}
            <g className="topo-node" onClick={() => setSelectedTarget({ kind: 'mcu', id: activeBoardId })}>
              <rect
                x="412"
                y={mcuTop}
                width="304"
                height={mcuHeight}
                rx="14"
                fill="#0d1526"
                stroke={selectedTarget.kind === 'mcu' ? '#38bdf8' : '#2c4166'}
                strokeWidth="2.2"
              />
              <text x="430" y={mcuTop + 26} fill="#38bdf8" fontSize="13.5" fontWeight="700">
                {activeBoardId}
              </text>
              <text x="430" y={mcuTop + 44} fill="#94a3b8" fontSize="11">
                Port: {activePort} | Active Wires: {wires.length}
              </text>

              {activeMcuPins.map((pinName) => {
                const py = pinYMap.get(pinName) ?? mcuTop + 64;
                const pinWires = wires.filter((w) => w.mcuPin === pinName);
                const wireMatch = pinWires[0];
                const live = livePinsMap.get(pinName);
                const meta = pins[pinName];
                const isSel = selectedTarget.kind === 'pin' && selectedTarget.id === pinName;
                const badgeColor = live
                  ? live.val > 0
                    ? '#10b981'
                    : '#64748b'
                  : wireMatch
                    ? wireMatch.color
                    : '#334155';

                const pinStatusText = live
                  ? `LIVE ${live.mode}=${live.val}`
                  : pinWires.length > 1
                    ? `SHARED BUS (${pinWires.length} modules)`
                    : wireMatch
                      ? `-> ${wireMatch.moduleId}.${wireMatch.modulePin}`
                      : meta?.strapping
                        ? 'STRAPPING'
                        : meta?.input_only
                          ? 'INPUT-ONLY'
                          : 'AVAILABLE';

                return (
                  <g
                    key={pinName}
                    data-topo-pin={pinName}
                    className="topo-node"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedTarget({ kind: 'pin', id: pinName });
                    }}
                  >
                    <rect
                      x="426"
                      y={py - 12}
                      width="276"
                      height="24"
                      rx="5"
                      fill={isSel ? 'rgba(56,189,248,0.18)' : '#111c33'}
                      stroke={isSel ? '#38bdf8' : badgeColor}
                      strokeWidth={live || wireMatch ? '1.4' : '0.8'}
                    />
                    <circle cx="438" cy={py} r="4" fill={badgeColor} />
                    <text x="448" y={py + 4} fill="#f8fafc" fontSize="10.5" fontWeight="600">
                      {pinName}
                    </text>
                    <text x="526" y={py + 4} fill="#94a3b8" fontSize="9.5">
                      {pinStatusText}
                    </text>
                  </g>
                );
              })}
            </g>

            {/* Column 3: Live Data Pipeline Nodes */}
            <g className="topo-node" onClick={() => setSelectedTarget({ kind: 'pipeline', id: 'serial' })}>
              <rect
                x="820"
                y="72"
                width="264"
                height="92"
                rx="10"
                fill="#0f172a"
                stroke={serialActive ? '#10b981' : '#25344f'}
                strokeWidth="1.8"
              />
              <text x="836" y="98" fill="#10b981" fontSize="12" fontWeight="700">
                SERIAL MULTIPLEXER
              </text>
              <text x="836" y="120" fill="#e2e8f0" fontSize="11.5">
                Buffered Lines: {serialLines.length}
              </text>
              <text x="836" y="140" fill="#94a3b8" fontSize="10.5">
                Auto-release COM lock during esptool flash
              </text>
            </g>

            <g className="topo-node" onClick={() => setSelectedTarget({ kind: 'pipeline', id: 'mqtt' })}>
              <rect
                x="820"
                y="186"
                width="264"
                height="92"
                rx="10"
                fill="#0f172a"
                stroke={mqttActive ? '#38bdf8' : '#25344f'}
                strokeWidth="1.8"
              />
              <text x="836" y="212" fill="#38bdf8" fontSize="12" fontWeight="700">
                LOCAL MQTT &amp; SQLITE WAL
              </text>
              <text x="836" y="234" fill="#e2e8f0" fontSize="11.5">
                MQTT Messages: {mqttCount} | DB Rows: {dbRows}
              </text>
              <text x="836" y="254" fill="#94a3b8" fontSize="10.5">
                Topic Namespace + Calibration Profiles ({calProfiles.length})
              </text>
            </g>

            <g className="topo-node" onClick={() => setSelectedTarget({ kind: 'power', id: 'bridge' })}>
              <rect
                x="820"
                y="300"
                width="264"
                height="96"
                rx="10"
                fill="#0f172a"
                stroke={isPowerLive ? '#f59e0b' : '#25344f'}
                strokeWidth="1.8"
              />
              <text x="836" y="326" fill="#f59e0b" fontSize="12" fontWeight="700">
                ELECTRICAL DIAGNOSTIC BRIDGE
              </text>
              {isPowerLive ? (
                <>
                  <text x="836" y="348" fill="#f8fafc" fontSize="12">
                    {telemetry.bus_v?.toFixed(2)} V | {telemetry.current_ma?.toFixed(1)} mA
                  </text>
                  <text x="836" y="368" fill="#94a3b8" fontSize="10.5">
                    Power: {telemetry.power_mw?.toFixed(1)} mW (INA219/INA226)
                  </text>
                </>
              ) : (
                <>
                  <text x="836" y="348" fill="#fca5a5" fontSize="11">
                    {telemetry.status}
                  </text>
                  <text x="836" y="368" fill="#64748b" fontSize="10.5">
                    No bridge attached — values not simulated
                  </text>
                </>
              )}
            </g>
          </svg>
        </div>
      </section>

      {/* Right Inspector: Selected Pin / Module / Inline Calibration (Resizable & Collapsible) */}
      {panelLayout.rightCollapsed ? (
        <div className="collapsed-rail collapsed-rail-right" data-testid="topo-right-collapsed">
          <button
            type="button"
            className="collapsed-rail-btn"
            aria-label="Expand Pin Inspector"
            title="Expand Inspector Rail"
            onClick={toggleRight}
          >
            «
          </button>
          <span className="collapsed-rail-label">Inspector</span>
        </div>
      ) : (
        <>
          <div
            className="resizer-v"
            data-testid="topo-right-resizer"
            role="separator"
            aria-orientation="vertical"
            title="Drag to resize right inspector"
            onMouseDown={(ev) => startResizeRight(ev.clientX)}
          />
          <aside className="wb-inspector" data-testid="topo-right-rail" style={{ width: `${panelLayout.rightWidth}px` }}>
            <div className="rail-top-bar">
              <span>Pin Inspector</span>
              <button
                type="button"
                className="collapsed-rail-btn"
                aria-label="Minimize Pin Inspector"
                title="Minimize Right Rail"
                onClick={toggleRight}
              >
                »
              </button>
            </div>
        <div className="wb-section">
          <div className="wb-section-title">
            <span>Node &amp; Pin Inspector</span>
            <span className="vpin-tag">{selectedTarget.kind.toUpperCase()}</span>
          </div>
          <strong style={{ fontSize: 14 }}>{selectedTarget.id}</strong>

          {selectedTarget.kind === 'pin' && (
            <div className="stack-col">
              {selectedPinMeta ? (
                <div className="hint-text">
                  Functions: <code>{selectedPinMeta.functions.join(', ')}</code>
                  {selectedPinMeta.strapping && <div className="badge-warn">Strapping Pin</div>}
                  {selectedPinMeta.input_only && <div className="badge-warn">Input-Only Pin</div>}
                  {selectedPinMeta.note && <div>Note: {selectedPinMeta.note}</div>}
                </div>
              ) : (
                <div className="hint-text">Power / Hardware rail pin.</div>
              )}

              {selectedLivePin && (
                <div className="badge-ok">
                  Live Hardware State: {selectedLivePin.mode} = {selectedLivePin.val}
                </div>
              )}

              {selectedTarget.id.startsWith('GPIO') && (
                <div className="inline-row">
                  <button
                    className="btn-accent flex-grow"
                    onClick={() =>
                      onSendSerial(activePort, `ML:V${selectedTarget.id.replace('GPIO', '')}=1`)
                    }
                  >
                    Send HIGH (1)
                  </button>
                  <button
                    className="btn-sm flex-grow"
                    onClick={() =>
                      onSendSerial(activePort, `ML:V${selectedTarget.id.replace('GPIO', '')}=0`)
                    }
                  >
                    Send LOW (0)
                  </button>
                </div>
              )}
            </div>
          )}

          {selectedTarget.kind === 'module' && (() => {
            const selAlloc = allocations.find((a) => a.component_id === selectedTarget.id);
            const availAddrs = selAlloc?.available_i2c_addresses ?? [];
            return (
            <div className="stack-col">
              {selAlloc?.protocol === 'I2C' && availAddrs.length > 0 && (
                <div
                  data-testid="topo-i2c-remapper"
                  style={{
                    padding: '8px',
                    borderRadius: 6,
                    background: '#0b1220',
                    border: '1px solid #1e293b',
                  }}
                >
                  <label className="field-label">
                    I2C Address Jumper ({availAddrs.length > 1 ? 'Remappable' : 'Fixed'})
                    <select
                      className="select-input mono"
                      data-testid="topo-i2c-addr-select"
                      value={selAlloc.i2c_address ?? availAddrs[0]}
                      disabled={availAddrs.length <= 1}
                      onChange={(e) => {
                        const nextAddr = e.target.value;
                        setI2cOverrides((prev) => ({ ...prev, [selectedTarget.id]: nextAddr }));
                        setStatusMsg(`Remapped ${selectedTarget.id} I2C address -> ${nextAddr}`);
                      }}
                    >
                      {availAddrs.map((addr) => (
                        <option key={addr} value={addr}>
                          {addr}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              )}
              <div className="hint-text">
                Quick 2-Point Calibration for <code>{selectedTarget.id}</code> (writes{' '}
                <code>include/calibration_*.h</code> directly to <code>{projectPath}</code>):
              </div>
              <div className="inline-row">
                <label className="field-label flex-grow">
                  Raw Pt 1
                  <input
                    className="text-input"
                    value={calRaw1}
                    onChange={(e) => setCalRaw1(e.target.value)}
                  />
                </label>
                <label className="field-label flex-grow">
                  Ref Pt 1
                  <input
                    className="text-input"
                    value={calRef1}
                    onChange={(e) => setCalRef1(e.target.value)}
                  />
                </label>
              </div>
              <div className="inline-row">
                <label className="field-label flex-grow">
                  Raw Pt 2
                  <input
                    className="text-input"
                    value={calRaw2}
                    onChange={(e) => setCalRaw2(e.target.value)}
                  />
                </label>
                <label className="field-label flex-grow">
                  Ref Pt 2
                  <input
                    className="text-input"
                    value={calRef2}
                    onChange={(e) => setCalRef2(e.target.value)}
                  />
                </label>
              </div>
              <button
                className="btn-accent"
                onClick={() => void runQuickCalibration(selectedTarget.id)}
              >
                Compute &amp; Export Calibration Header
              </button>
            </div>
            );
          })()}

          {selectedTarget.kind !== 'pin' && selectedTarget.kind !== 'module' && (
            <div className="hint-text">
              Click any <strong>Module</strong> on the left to calibrate it, or click any{' '}
              <strong>GPIO Pin</strong> on the MCU chip to inspect datasheet constraints and toggle its
              live state.
            </div>
          )}
        </div>

        <div className="wb-section flex-grow">
          <div className="wb-section-title">
            <span>Active Wiring Netlist</span>
            <span className="badge-muted">{wires.length}</span>
          </div>
          <div className="data-table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>MCU Pin</th>
                  <th>Module Pin</th>
                </tr>
              </thead>
              <tbody>
                {wires.map((w) => (
                  <tr key={w.id}>
                    <td>{w.mcuPin}</td>
                    <td>
                      {w.moduleId}.{w.modulePin}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
          </aside>
        </>
      )}

      {sketchOpen && (
        <div
          className="cmd-palette-backdrop"
          style={{ paddingTop: 40 }}
          role="dialog"
          aria-label="Generated Wiring C++ Sketch"
          data-testid="sketch-preview-modal"
          onClick={() => setSketchOpen(false)}
        >
          <div
            className="cmd-palette-box"
            style={{ width: 'min(860px, 94vw)', maxHeight: '88vh', overflowY: 'auto' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="wb-section-title" style={{ marginBottom: 8 }}>
              <strong>Generated Wiring Sketch ({activeBoardId})</strong>
              <div className="inline-row">
                <label className="hint-text" style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={includeMicronLink}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setIncludeMicronLink(next);
                      void generateSketch({ write: false, withLink: next });
                    }}
                  />
                  Include MicronLink Hook
                </label>
                <button type="button" className="btn-sm" onClick={() => setSketchOpen(false)}>
                  Close
                </button>
              </div>
            </div>

            {sketchBusy && !sketchData ? (
              <div className="hint-text">Generating compile-ready sketch...</div>
            ) : sketchData && !sketchData.ok ? (
              <div className="diag-item">{sketchData.error ?? 'Failed to generate sketch'}</div>
            ) : sketchData ? (
              <div className="stack-col" style={{ gap: 10 }}>
                <div className="inline-row" style={{ flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn-accent"
                    data-testid="sketch-write-project"
                    disabled={sketchBusy}
                    onClick={() => void generateSketch({ write: true })}
                  >
                    Write to {projectPath}/src/main.cpp
                  </button>
                  <button
                    type="button"
                    className="btn-sm"
                    onClick={() => {
                      if (sketchData.code && navigator.clipboard) {
                        void navigator.clipboard.writeText(sketchData.code);
                        setCopiedSketch(true);
                        setTimeout(() => setCopiedSketch(false), 1800);
                      }
                    }}
                  >
                    {copiedSketch ? 'Copied!' : 'Copy C++ Code'}
                  </button>
                  {sketchData.written_to_project && (
                    <span className="badge-ok">Saved: {sketchData.written_to_project}</span>
                  )}
                </div>

                {(sketchData.pin_map ?? []).length > 0 && (
                  <div className="data-table-wrap" style={{ maxHeight: 170 }}>
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Component</th>
                          <th>Signal</th>
                          <th>Board Pin</th>
                          <th>C++ Pin</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(sketchData.pin_map ?? []).map((row, idx) => (
                          <tr key={idx}>
                            <td>{row.component_id}</td>
                            <td>{row.signal}</td>
                            <td className="mono">{row.board_pin}</td>
                            <td className="mono">{row.arduino_pin}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                <div>
                  <div className="hint-text" style={{ marginBottom: 4 }}>
                    Compile-ready <code>src/main.cpp</code>:
                  </div>
                  <pre
                    className="build-pre"
                    data-testid="sketch-code-preview"
                    style={{
                      maxHeight: 280,
                      overflow: 'auto',
                      margin: 0,
                      padding: '10px 12px',
                      background: '#070d19',
                      border: '1px solid #1e293b',
                      borderRadius: 6,
                    }}
                  >
                    {sketchData.code}
                  </pre>
                </div>

                {sketchData.platformio_ini_snippet && (
                  <div>
                    <div className="hint-text" style={{ marginBottom: 4 }}>
                      Recommended <code>platformio.ini</code> libraries (optional for full sensor drivers):
                    </div>
                    <pre
                      className="build-pre"
                      style={{
                        maxHeight: 110,
                        overflow: 'auto',
                        margin: 0,
                        padding: '8px 10px',
                        background: '#070d19',
                        border: '1px solid #1e293b',
                        borderRadius: 6,
                      }}
                    >
                      {sketchData.platformio_ini_snippet}
                    </pre>
                  </div>
                )}

                {(sketchData.safety_notes ?? []).length > 0 && (
                  <details style={{ border: '1px solid #1e293b', borderRadius: 6, padding: '8px 10px', background: '#0b1220' }}>
                    <summary className="hint-text" style={{ cursor: 'pointer', fontWeight: 600 }}>
                      Datasheet &amp; Wiring Notes ({sketchData.safety_notes?.length})
                    </summary>
                    <ul style={{ margin: '8px 0 0 18px', padding: 0, fontSize: 12, color: '#cbd5e1', lineHeight: 1.55 }}>
                      {(sketchData.safety_notes ?? []).map((note, idx) => (
                        <li key={idx} style={{ marginBottom: 4 }}>
                          {note}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
