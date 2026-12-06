import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ConnectedDevice, TelemetrySnapshot } from '../types';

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

interface TopologyCanvasProps {
  apiBase: string;
  sessionToken: string;
  projectPath: string;
  activeBoardId: string;
  activePort: string;
  devices: ConnectedDevice[];
  telemetry: TelemetrySnapshot;
  serialLines: string[];
  mqttCount: number;
  onSendSerial: (port: string, payload: string) => void;
  onFilesUpdated: () => void;
}

export function TopologyCanvas({
  apiBase,
  sessionToken,
  projectPath,
  activeBoardId,
  activePort,
  devices,
  telemetry,
  serialLines,
  mqttCount,
  onSendSerial,
  onFilesUpdated,
}: TopologyCanvasProps) {
  const [calProfiles, setCalProfiles] = useState<CalProfileSummary[]>([]);
  const [selectedNode, setSelectedNode] = useState<string>('mcu');
  const [selectedPin, setSelectedPin] = useState<LivePinState | null>(null);
  const [installMsg, setInstallMsg] = useState<string | null>(null);
  const [dbRows, setDbRows] = useState<number>(0);

  const authHeaders = useCallback(
    (): HeadersInit => ({
      Authorization: `Bearer ${sessionToken}`,
      'Content-Type': 'application/json',
    }),
    [sessionToken],
  );

  const refreshMeta = useCallback(async () => {
    if (!sessionToken) return;
    const [cRes, tRes] = await Promise.all([
      fetch(`${apiBase}/api/calibration/list?limit=6`, { headers: authHeaders() }),
      fetch(`${apiBase}/api/iot/db/tables`, { headers: authHeaders() }),
    ]);
    if (cRes.ok) {
      const cData = (await cRes.json()) as { ok: boolean; profiles?: CalProfileSummary[] };
      if (cData.ok && cData.profiles) setCalProfiles(cData.profiles);
    }
    if (tRes.ok) {
      const tData = (await tRes.json()) as { ok: boolean; tables?: { table: string; rows: number }[] };
      if (tData.ok && tData.tables) {
        const total = tData.tables.reduce((acc, item) => acc + item.rows, 0);
        setDbRows(total);
      }
    }
  }, [apiBase, authHeaders, sessionToken]);

  useEffect(() => {
    void refreshMeta();
  }, [refreshMeta]);

  // Parse real MicronLink JSON pin frames from live serialLines (Zero-Fake!)
  const livePins = useMemo<LivePinState[]>(() => {
    const map = new Map<number, LivePinState>();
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
          map.set(parsed.gpio, {
            gpio: parsed.gpio,
            mode: parsed.mode ?? 'IO',
            val: parsed.val ?? 0,
            device: parsed.device ?? activePort,
          });
        }
      } catch {
        // Ignore non-JSON serial lines
      }
    }
    return Array.from(map.values()).sort((a, b) => a.gpio - b.gpio);
  }, [activePort, serialLines]);

  const installMicronLink = async () => {
    setInstallMsg('Installing MicronLink library...');
    const res = await fetch(`${apiBase}/api/libs/install-micronlink`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ project_path: projectPath }),
    });
    const data = (await res.json()) as { ok: boolean; installed_path?: string; error?: string };
    if (data.ok) {
      setInstallMsg(`Installed to ${projectPath}/${data.installed_path} (Ready for #include <MicronLink.h>)`);
      onFilesUpdated();
    } else {
      setInstallMsg(`Error: ${data.error ?? 'failed'}`);
    }
  };

  const isPowerLive = telemetry.status === 'OK';
  const serialActive = serialLines.length > 0;
  const mqttActive = mqttCount > 0;

  return (
    <div className="iot-studio">
      <div className="inline-row">
        <strong style={{ fontSize: 12 }}>Real-Time Hardware &amp; Data-Flow Topology</strong>
        <div style={{ flex: 1 }} />
        <button className="btn-sm" onClick={() => void refreshMeta()}>
          Refresh Topology
        </button>
        <button className="btn-accent btn-sm" onClick={() => void installMicronLink()}>
          Install MicronLink C++ Lib
        </button>
      </div>
      {installMsg && <div className="hint-text">{installMsg}</div>}

      <svg
        className="topology-svg"
        viewBox="0 0 920 260"
        role="img"
        aria-label="Real-Time Hardware, Power, Calibration and Data Flow Topology"
      >
        {/* Animated Data-Flow Edges */}
        <path
          d="M 185 85 C 230 85, 230 120, 275 120"
          fill="none"
          stroke={isPowerLive ? '#f59e0b' : '#475569'}
          strokeWidth="2.4"
          strokeDasharray={isPowerLive ? '6 4' : '3 5'}
          className={isPowerLive ? 'flow-animated' : ''}
        />
        <path
          d="M 185 190 C 230 190, 230 155, 275 155"
          fill="none"
          stroke={calProfiles.length > 0 ? '#a855f7' : '#475569'}
          strokeWidth="2.2"
          strokeDasharray="5 4"
          className={calProfiles.length > 0 ? 'flow-animated' : ''}
        />
        <path
          d="M 485 130 L 560 90"
          fill="none"
          stroke={serialActive ? '#22c55e' : '#475569'}
          strokeWidth="2.4"
          strokeDasharray="6 4"
          className={serialActive ? 'flow-animated' : ''}
        />
        <path
          d="M 485 150 L 560 185"
          fill="none"
          stroke={mqttActive ? '#38bdf8' : '#475569'}
          strokeWidth="2.4"
          strokeDasharray="6 4"
          className={mqttActive ? 'flow-animated' : ''}
        />
        <path
          d="M 705 90 L 765 130"
          fill="none"
          stroke="#60a5fa"
          strokeWidth="2"
          strokeDasharray="5 4"
          className={serialActive || mqttActive ? 'flow-animated' : ''}
        />
        <path
          d="M 705 185 L 765 145"
          fill="none"
          stroke="#60a5fa"
          strokeWidth="2"
          strokeDasharray="5 4"
          className={mqttActive ? 'flow-animated' : ''}
        />

        {/* Node 1: Power / Diagnostic Bridge */}
        <g className="topo-node" onClick={() => setSelectedNode('power')}>
          <rect
            x="18"
            y="34"
            width="167"
            height="92"
            rx="10"
            fill="#0f172a"
            stroke={selectedNode === 'power' ? '#f59e0b' : '#334155'}
            strokeWidth="2"
          />
          <text x="30" y="56" fill="#f59e0b" fontSize="11" fontWeight="700">
            POWER / BRIDGE
          </text>
          {isPowerLive ? (
            <>
              <text x="30" y="78" fill="#e2e8f0" fontSize="12">
                {telemetry.bus_v?.toFixed(2)} V | {telemetry.current_ma?.toFixed(1)} mA
              </text>
              <text x="30" y="98" fill="#94a3b8" fontSize="11">
                Power: {telemetry.power_mw?.toFixed(1)} mW
              </text>
            </>
          ) : (
            <>
              <text x="30" y="78" fill="#fca5a5" fontSize="10.5">
                {telemetry.status}
              </text>
              <text x="30" y="98" fill="#64748b" fontSize="10">
                INA219/INA226 Offline
              </text>
            </>
          )}
        </g>

        {/* Node 2: Sensor Modules & Active Calibration */}
        <g className="topo-node" onClick={() => setSelectedNode('calibration')}>
          <rect
            x="18"
            y="142"
            width="167"
            height="98"
            rx="10"
            fill="#0f172a"
            stroke={selectedNode === 'calibration' ? '#a855f7' : '#334155'}
            strokeWidth="2"
          />
          <text x="30" y="164" fill="#c084fc" fontSize="11" fontWeight="700">
            SENSORS &amp; CAL ({calProfiles.length})
          </text>
          {calProfiles.length === 0 ? (
            <text x="30" y="190" fill="#64748b" fontSize="10">
              No calibration saved yet
            </text>
          ) : (
            calProfiles.slice(0, 2).map((c, idx) => (
              <text key={c.id} x="30" y={188 + idx * 20} fill="#e2e8f0" fontSize="10.5">
                {c.sensor_name} (R²={c.r_squared.toFixed(3)})
              </text>
            ))
          )}
        </g>

        {/* Node 3: Active MCU + Live Pins */}
        <g className="topo-node" onClick={() => setSelectedNode('mcu')}>
          <rect
            x="275"
            y="34"
            width="210"
            height="206"
            rx="12"
            fill="#111827"
            stroke={selectedNode === 'mcu' ? '#38bdf8' : '#3b82f6'}
            strokeWidth="2.2"
          />
          <text x="290" y="58" fill="#38bdf8" fontSize="12" fontWeight="700">
            MCU: {activeBoardId}
          </text>
          <text x="290" y="76" fill="#94a3b8" fontSize="10.5">
            Port: {activePort} | Devices: {devices.length}
          </text>

          {/* Live Active Pins Grid */}
          <text x="290" y="100" fill="#cbd5e1" fontSize="10" fontWeight="600">
            LIVE ACTIVE PINS ({livePins.length})
          </text>
          {livePins.length === 0 ? (
            <>
              <text x="290" y="124" fill="#64748b" fontSize="10">
                Waiting for MicronLink pin frames
              </text>
              <text x="290" y="142" fill="#475569" fontSize="9.5">
                Emit via MicronLink.reportPinState()
              </text>
            </>
          ) : (
            livePins.slice(0, 6).map((p, idx) => {
              const col = idx % 2;
              const row = Math.floor(idx / 2);
              const px = 290 + col * 92;
              const py = 112 + row * 38;
              const isHigh = p.val > 0;
              return (
                <g
                  key={p.gpio}
                  className="topo-node"
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedPin(p);
                    setSelectedNode('pin');
                  }}
                >
                  <rect
                    x={px}
                    y={py}
                    width="84"
                    height="30"
                    rx="6"
                    fill={isHigh ? 'rgba(34,197,94,0.2)' : 'rgba(100,116,139,0.2)'}
                    stroke={isHigh ? '#22c55e' : '#64748b'}
                    strokeWidth="1.4"
                  />
                  <text x={px + 7} y={py + 13} fill="#f8fafc" fontSize="9.5" fontWeight="700">
                    GPIO{p.gpio} [{p.mode}]
                  </text>
                  <text x={px + 7} y={py + 25} fill="#cbd5e1" fontSize="9">
                    val: {p.val}
                  </text>
                </g>
              );
            })
          )}
        </g>

        {/* Node 4: Serial Multiplexer */}
        <g className="topo-node" onClick={() => setSelectedNode('serial')}>
          <rect
            x="560"
            y="42"
            width="145"
            height="86"
            rx="10"
            fill="#0f172a"
            stroke={selectedNode === 'serial' ? '#22c55e' : '#334155'}
            strokeWidth="2"
          />
          <text x="572" y="64" fill="#22c55e" fontSize="11" fontWeight="700">
            SERIAL MUX
          </text>
          <text x="572" y="86" fill="#e2e8f0" fontSize="11">
            Lines: {serialLines.length}
          </text>
          <text x="572" y="106" fill="#94a3b8" fontSize="10">
            Single-Owner Lock
          </text>
        </g>

        {/* Node 5: MQTT Hub */}
        <g className="topo-node" onClick={() => setSelectedNode('mqtt')}>
          <rect
            x="560"
            y="148"
            width="145"
            height="86"
            rx="10"
            fill="#0f172a"
            stroke={selectedNode === 'mqtt' ? '#38bdf8' : '#334155'}
            strokeWidth="2"
          />
          <text x="572" y="170" fill="#38bdf8" fontSize="11" fontWeight="700">
            MQTT HUB
          </text>
          <text x="572" y="192" fill="#e2e8f0" fontSize="11">
            Msgs: {mqttCount}
          </text>
          <text x="572" y="212" fill="#94a3b8" fontSize="10">
            Embedded Broker
          </text>
        </g>

        {/* Node 6: SQLite WAL & Enterprise Controller */}
        <g className="topo-node" onClick={() => setSelectedNode('db')}>
          <rect
            x="765"
            y="84"
            width="140"
            height="108"
            rx="10"
            fill="#0f172a"
            stroke={selectedNode === 'db' ? '#60a5fa' : '#334155'}
            strokeWidth="2"
          />
          <text x="777" y="108" fill="#60a5fa" fontSize="11" fontWeight="700">
            SQLITE &amp; UI
          </text>
          <text x="777" y="132" fill="#e2e8f0" fontSize="11">
            Records: {dbRows}
          </text>
          <text x="777" y="154" fill="#94a3b8" fontSize="10">
            WAL + Enterprise
          </text>
          <text x="777" y="172" fill="#94a3b8" fontSize="10">
            Zero-Cloud Ready
          </text>
        </g>
      </svg>

      {/* Interactive Inspector Footer */}
      <div className="topo-inspector">
        {selectedNode === 'pin' && selectedPin ? (
          <div className="inline-row">
            <span>
              <strong>GPIO{selectedPin.gpio}</strong> ({selectedPin.mode}) ={' '}
              <code>{selectedPin.val}</code> on <code>{selectedPin.device}</code>
            </span>
            <button
              className="btn-sm"
              onClick={() => onSendSerial(activePort, `ML:V${selectedPin.gpio}=1`)}
            >
              Send HIGH (1)
            </button>
            <button
              className="btn-sm"
              onClick={() => onSendSerial(activePort, `ML:V${selectedPin.gpio}=0`)}
            >
              Send LOW (0)
            </button>
          </div>
        ) : (
          <div className="hint-text">
            Selected Node: <strong>{selectedNode.toUpperCase()}</strong> | Active Project:{' '}
            <code>{projectPath}</code> | Klik node atau pin aktif pada kanvas untuk inspeksi &amp; kontrol langsung.
          </div>
        )}
      </div>
    </div>
  );
}
