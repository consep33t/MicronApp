import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ConnectedDevice, TelemetrySnapshot } from '../types';

type WidgetKind =
  | 'switch'
  | 'button'
  | 'slider'
  | 'gauge'
  | 'stat'
  | 'led'
  | 'rgb'
  | 'joystick'
  | 'chart'
  | 'terminal';

interface ControllerWidget {
  id: string;
  title: string;
  kind: WidgetKind;
  vpin: string;
  topic: string;
  min?: number;
  max?: number;
  unit?: string;
  span?: 1 | 2;
  calProfileId?: number | null;
  value: string | number;
}

interface AutomationRule {
  id: number;
  name: string;
  metric: string;
  operator: string;
  threshold: number;
  action_type: string;
  action_target: string;
  action_payload: string;
  enabled: boolean;
  triggered_count: number;
}

interface CalProfile {
  id: number;
  sensor_name: string;
  unit: string;
  slope: number;
  offset: number;
  r_squared: number;
}

interface EnterpriseControllerProps {
  apiBase: string;
  sessionToken: string;
  projectPath: string;
  activePort: string;
  baudrate: number;
  devices: ConnectedDevice[];
  telemetry: TelemetrySnapshot;
  serialLines: string[];
  onOpenPort: (port: string, baud: number) => void;
  onClosePort: (port: string) => void;
  onResetBoard: (port: string) => void;
  onSendSerial: (port: string, payload: string) => void;
  onFilesUpdated: () => void;
}

const DEFAULT_WIDGETS: ControllerWidget[] = [
  {
    id: 'w-led',
    title: 'Onboard LED / Relay',
    kind: 'switch',
    vpin: 'V0',
    topic: 'iot/micronlink/node/V0',
    span: 1,
    value: 0,
  },
  {
    id: 'w-pwm',
    title: 'PWM Dimmer / Servo',
    kind: 'slider',
    vpin: 'V1',
    topic: 'iot/micronlink/node/V1',
    min: 0,
    max: 255,
    unit: 'PWM',
    span: 1,
    value: 128,
  },
  {
    id: 'w-gauge',
    title: 'Sensor Gauge',
    kind: 'gauge',
    vpin: 'V2',
    topic: 'iot/micronlink/node/V2',
    min: 0,
    max: 100,
    unit: '°C',
    span: 1,
    value: 0,
  },
  {
    id: 'w-stat',
    title: 'Bus / ADC Readout',
    kind: 'stat',
    vpin: 'V1',
    topic: 'iot/micronlink/node/V1',
    unit: 'V',
    span: 1,
    value: 0,
  },
  {
    id: 'w-rgb',
    title: 'RGB LED Color',
    kind: 'rgb',
    vpin: 'V3',
    topic: 'iot/micronlink/node/V3',
    span: 1,
    value: '#38bdf8',
  },
  {
    id: 'w-joy',
    title: 'Motor / Servo D-Pad',
    kind: 'joystick',
    vpin: 'V4',
    topic: 'iot/micronlink/node/V4',
    span: 1,
    value: 'STOP',
  },
  {
    id: 'w-chart',
    title: 'Live Signal Trend',
    kind: 'chart',
    vpin: 'V2',
    topic: 'iot/micronlink/node/V2',
    unit: 'val',
    span: 2,
    value: 0,
  },
  {
    id: 'w-term',
    title: 'Device Command Console',
    kind: 'terminal',
    vpin: 'V9',
    topic: 'iot/micronlink/node/cmd',
    span: 1,
    value: '',
  },
];

const PALETTE_ITEMS: { kind: WidgetKind; label: string; hint: string }[] = [
  { kind: 'switch', label: 'Toggle Switch', hint: 'Digital 0/1' },
  { kind: 'button', label: 'Push Button', hint: 'Momentary' },
  { kind: 'slider', label: 'PWM Slider', hint: '0..255 / Servo' },
  { kind: 'gauge', label: 'Arc Gauge', hint: 'Live Sensor' },
  { kind: 'stat', label: 'Numeric Stat', hint: 'Calibrated Value' },
  { kind: 'led', label: 'Status LED', hint: 'State Orb' },
  { kind: 'rgb', label: 'RGB Picker', hint: 'Hex / NeoPixel' },
  { kind: 'joystick', label: 'Motor D-Pad', hint: '4-Way Control' },
  { kind: 'chart', label: 'Signal Chart', hint: '2x Wide Trend' },
  { kind: 'terminal', label: 'Mini Console', hint: 'Send Raw Line' },
];

const RGB_PRESETS = ['#ef4444', '#f59e0b', '#10b981', '#38bdf8', '#6366f1', '#ec4899', '#ffffff'];

export function EnterpriseController({
  apiBase,
  sessionToken,
  projectPath,
  activePort,
  baudrate,
  devices,
  telemetry,
  serialLines,
  onOpenPort,
  onClosePort,
  onResetBoard,
  onSendSerial,
  onFilesUpdated,
}: EnterpriseControllerProps) {
  const [subTab, setSubTab] = useState<'dashboard' | 'rules' | 'fleet'>('dashboard');
  const [targetPort, setTargetPort] = useState<string>(activePort);
  const [localBaud, setLocalBaud] = useState<number>(baudrate);
  const [transport, setTransport] = useState<'hybrid' | 'serial' | 'mqtt'>('hybrid');
  const [widgets, setWidgets] = useState<ControllerWidget[]>(DEFAULT_WIDGETS);
  const [selectedId, setSelectedId] = useState<string | null>(DEFAULT_WIDGETS[0].id);
  const [calProfiles, setCalProfiles] = useState<CalProfile[]>([]);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [importJsonText, setImportJsonText] = useState<string>('');
  const [termDrafts, setTermDrafts] = useState<Record<string, string>>({});

  // Automation Rules state
  const [rules, setRules] = useState<AutomationRule[]>([]);
  const [ruleName, setRuleName] = useState('High Temp Fan Trigger');
  const [ruleMetric, setRuleMetric] = useState('V2');
  const [ruleOp, setRuleOp] = useState('>');
  const [ruleThreshold, setRuleThreshold] = useState('35');
  const [ruleActionType, setRuleActionType] = useState<'mqtt_publish' | 'serial_cmd' | 'alert'>(
    'mqtt_publish',
  );
  const [ruleTarget, setRuleTarget] = useState('iot/micronlink/node/V0');
  const [rulePayload, setRulePayload] = useState('1');

  useEffect(() => {
    setTargetPort(activePort);
  }, [activePort]);

  const authHeaders = useCallback(
    (): HeadersInit => ({
      Authorization: `Bearer ${sessionToken}`,
      'Content-Type': 'application/json',
    }),
    [sessionToken],
  );

  const loadPersisted = useCallback(async () => {
    if (!sessionToken) return;
    const [dRes, rRes, cRes] = await Promise.all([
      fetch(`${apiBase}/api/enterprise/dashboard?name=default`, { headers: authHeaders() }),
      fetch(`${apiBase}/api/enterprise/rules`, { headers: authHeaders() }),
      fetch(`${apiBase}/api/calibration/list?limit=20`, { headers: authHeaders() }),
    ]);
    if (dRes.ok) {
      const dData = (await dRes.json()) as { ok: boolean; widgets?: ControllerWidget[] | null };
      if (dData.ok && Array.isArray(dData.widgets) && dData.widgets.length > 0) {
        setWidgets(dData.widgets);
        setSelectedId((prev) => prev ?? dData.widgets?.[0]?.id ?? null);
      }
    }
    if (rRes.ok) {
      const rData = (await rRes.json()) as { ok: boolean; rules?: AutomationRule[] };
      if (rData.ok && rData.rules) setRules(rData.rules);
    }
    if (cRes.ok) {
      const cData = (await cRes.json()) as { ok: boolean; profiles?: CalProfile[] };
      if (cData.ok && cData.profiles) setCalProfiles(cData.profiles);
    }
  }, [apiBase, authHeaders, sessionToken]);

  useEffect(() => {
    void loadPersisted();
  }, [loadPersisted]);

  // Parse live MicronLink Virtual Pin frames from serial stream (no mock values)
  const liveVpins = useMemo(() => {
    const latest: Record<string, number> = {};
    const series: Record<string, number[]> = {};
    for (const line of serialLines) {
      if (!line.includes('"ml":"vpin"')) continue;
      try {
        const parsed = JSON.parse(line.trim()) as { ml?: string; pin?: string; val?: number };
        if (parsed.ml === 'vpin' && parsed.pin && typeof parsed.val === 'number') {
          latest[parsed.pin] = parsed.val;
          if (!series[parsed.pin]) series[parsed.pin] = [];
          series[parsed.pin].push(parsed.val);
          if (series[parsed.pin].length > 50) series[parsed.pin].shift();
        }
      } catch {
        // ignore non-JSON
      }
    }
    return { latest, series };
  }, [serialLines]);

  const applyWidgetCalibration = (widget: ControllerWidget, raw: number | undefined): number | undefined => {
    if (raw === undefined) return undefined;
    if (!widget.calProfileId) return raw;
    const prof = calProfiles.find((p) => p.id === widget.calProfileId);
    if (!prof) return raw;
    return prof.slope * raw + prof.offset;
  };

  const dispatchCommand = async (widget: ControllerWidget, nextVal: string | number) => {
    setWidgets((prev) => prev.map((w) => (w.id === widget.id ? { ...w, value: nextVal } : w)));
    if ((transport === 'hybrid' || transport === 'serial') && targetPort) {
      onSendSerial(targetPort, `ML:${widget.vpin}=${nextVal}`);
    }
    if ((transport === 'hybrid' || transport === 'mqtt') && sessionToken) {
      await fetch(`${apiBase}/api/iot/mqtt/publish`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          topic: widget.topic,
          payload: String(nextVal),
          qos: 1,
        }),
      });
    }
    setStatusMsg(`Sent ${widget.vpin}=${nextVal} via ${transport.toUpperCase()} -> ${targetPort}`);
  };

  const addWidgetByKind = (kind: WidgetKind) => {
    const nextIdx = widgets.length;
    const vpin = `V${Math.min(31, nextIdx)}`;
    const meta = PALETTE_ITEMS.find((p) => p.kind === kind);
    const created: ControllerWidget = {
      id: `w-${Date.now()}`,
      title: `${meta?.label ?? kind} ${vpin}`,
      kind,
      vpin,
      topic: `iot/micronlink/node/${vpin}`,
      min: 0,
      max: kind === 'slider' ? 255 : 100,
      unit: kind === 'slider' ? 'PWM' : '',
      span: kind === 'chart' ? 2 : 1,
      calProfileId: null,
      value: kind === 'rgb' ? '#38bdf8' : kind === 'joystick' ? 'STOP' : 0,
    };
    setWidgets((prev) => [...prev, created]);
    setSelectedId(created.id);
    setSubTab('dashboard');
  };

  const moveWidget = (id: string, delta: -1 | 1) => {
    setWidgets((prev) => {
      const idx = prev.findIndex((w) => w.id === id);
      const target = idx + delta;
      if (idx < 0 || target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(idx, 1);
      copy.splice(target, 0, item);
      return copy;
    });
  };

  const updateSelected = (patch: Partial<ControllerWidget>) => {
    if (!selectedId) return;
    setWidgets((prev) => prev.map((w) => (w.id === selectedId ? { ...w, ...patch } : w)));
  };

  const removeWidget = (id: string) => {
    setWidgets((prev) => prev.filter((w) => w.id !== id));
    if (selectedId === id) setSelectedId(null);
  };

  const saveDashboard = async () => {
    const res = await fetch(`${apiBase}/api/enterprise/dashboard`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ name: 'default', widgets }),
    });
    const data = (await res.json()) as { ok: boolean; widget_count?: number };
    setStatusMsg(data.ok ? `Saved ${data.widget_count} widgets to local SQLite.` : 'Save failed');
  };

  const exportReport = () => {
    const report = [
      `# micronApp Controller Snapshot Report`,
      `- **Project**: ${projectPath}`,
      `- **Target Port**: ${targetPort}`,
      `- **Connected Devices**: ${devices.map((d) => `${d.port} (${d.detected_board})`).join(', ') || 'None'}`,
      `- **Power Telemetry**: ${telemetry.status} (${telemetry.bus_v ?? 'N/A'}V, ${telemetry.current_ma ?? 'N/A'}mA)`,
      `- **Widgets**: ${widgets.length}`,
      `- **Automation Rules**: ${rules.length}`,
      ``,
      `## Live Virtual Pin Readings`,
      ...Object.entries(liveVpins.latest).map(([k, v]) => `- \`${k}\`: ${v}`),
    ].join('\n');
    const blob = new Blob([report], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `micronlink-report-${Date.now()}.md`;
    a.click();
    URL.revokeObjectURL(url);
    setStatusMsg('Exported Controller Markdown Snapshot Report.');
  };

  const installLib = async () => {
    const res = await fetch(`${apiBase}/api/libs/install-micronlink`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ project_path: projectPath }),
    });
    const data = (await res.json()) as { ok: boolean; installed_path?: string; error?: string };
    if (data.ok) {
      setStatusMsg(`Installed MicronLink C++ library to ${projectPath}/${data.installed_path}`);
      onFilesUpdated();
    } else {
      setStatusMsg(`Error: ${data.error ?? 'install failed'}`);
    }
  };

  const createRule = async () => {
    const res = await fetch(`${apiBase}/api/enterprise/rules`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        name: ruleName,
        metric: ruleMetric,
        operator: ruleOp,
        threshold: Number(ruleThreshold),
        action_type: ruleActionType,
        action_target: ruleTarget,
        action_payload: rulePayload,
      }),
    });
    const data = (await res.json()) as { ok: boolean; id?: number; error?: string };
    setStatusMsg(data.ok ? `Created Rule #${data.id}` : `Error: ${data.error ?? 'failed'}`);
    await loadPersisted();
  };

  const deleteRule = async (id: number) => {
    await fetch(`${apiBase}/api/enterprise/rules/delete`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ id }),
    });
    await loadPersisted();
  };

  const testEvaluateRule = async (metric: string, val: number) => {
    const res = await fetch(`${apiBase}/api/enterprise/rules/evaluate`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ metric, value: val }),
    });
    const data = (await res.json()) as { ok: boolean; triggered?: AutomationRule[] };
    setStatusMsg(
      data.ok
        ? `Evaluated ${metric}=${val}: ${data.triggered?.length ?? 0} rule(s) triggered.`
        : 'Eval failed',
    );
    await loadPersisted();
  };

  const selectedWidget = widgets.find((w) => w.id === selectedId) ?? null;
  const activeDev = devices.find((d) => d.port === targetPort);

  return (
    <div className="wb-shell">
      {/* Left Workbench Rail: Hardware Link + Widget Palette + Library */}
      <aside className="wb-rail">
        <div className="wb-section">
          <div className="wb-section-title">
            <span>Hardware Link</span>
            <span className={activeDev?.is_open ? 'badge-ok' : 'badge-muted'}>
              {activeDev?.is_open ? 'OPEN' : 'IDLE'}
            </span>
          </div>
          <label className="field-label">
            Target Device
            <select
              className="select-input"
              aria-label="Target Hardware Port"
              value={targetPort}
              onChange={(e) => setTargetPort(e.target.value)}
            >
              {devices.length === 0 ? (
                <option value={targetPort}>{targetPort} (manual)</option>
              ) : (
                devices.map((d) => (
                  <option key={d.port} value={d.port}>
                    {d.port} — {d.detected_board}
                  </option>
                ))
              )}
            </select>
          </label>
          <label className="field-label">
            Baudrate
            <select
              className="select-input"
              aria-label="Controller Baudrate"
              value={localBaud}
              onChange={(e) => setLocalBaud(Number(e.target.value))}
            >
              {[9600, 57600, 115200, 230400, 460800, 921600].map((b) => (
                <option key={b} value={b}>
                  {b} bps
                </option>
              ))}
            </select>
          </label>
          <div className="inline-row">
            <button
              className="btn-accent flex-grow"
              onClick={() => onOpenPort(targetPort, localBaud)}
            >
              Open
            </button>
            <button className="btn-sm" onClick={() => onClosePort(targetPort)}>
              Close
            </button>
            <button className="btn-sm" onClick={() => onResetBoard(targetPort)}>
              Reset
            </button>
          </div>
          <label className="field-label">
            Command Transport
            <select
              className="select-input"
              aria-label="Controller Transport Mode"
              value={transport}
              onChange={(e) => setTransport(e.target.value as 'hybrid' | 'serial' | 'mqtt')}
            >
              <option value="hybrid">Hybrid (Serial + MQTT)</option>
              <option value="serial">Serial Direct (Local)</option>
              <option value="mqtt">Local MQTT Only</option>
            </select>
          </label>
        </div>

        <div className="wb-section">
          <div className="wb-section-title">
            <span>Widget Palette</span>
            <span className="hint-text">Click to add</span>
          </div>
          <div className="palette-grid">
            {PALETTE_ITEMS.map((item) => (
              <button
                key={item.kind}
                className="palette-btn"
                onClick={() => addWidgetByKind(item.kind)}
              >
                <strong>+ {item.label}</strong>
                <span>{item.hint}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="wb-section">
          <div className="wb-section-title">
            <span>Firmware Library</span>
            <span className="badge-muted">v1.0.0</span>
          </div>
          <div className="hint-text">
            Install <code>MicronLink</code> into <code>{projectPath}/lib/MicronLink</code> for Virtual
            Pins, pin telemetry, and calibration support.
          </div>
          <button className="btn-sm" onClick={() => void installLib()}>
            Install MicronLink C++ Lib
          </button>
        </div>
      </aside>

      {/* Center Canvas Area */}
      <section className="wb-canvas-area">
        <div className="wb-canvas-header">
          <div className="subtab-bar" style={{ borderBottom: 'none', paddingBottom: 0 }}>
            <button
              className={subTab === 'dashboard' ? 'subtab active' : 'subtab'}
              onClick={() => setSubTab('dashboard')}
            >
              Dashboard Canvas ({widgets.length})
            </button>
            <button
              className={subTab === 'rules' ? 'subtab active' : 'subtab'}
              onClick={() => setSubTab('rules')}
            >
              Automation Rules ({rules.length})
            </button>
            <button
              className={subTab === 'fleet' ? 'subtab active' : 'subtab'}
              onClick={() => setSubTab('fleet')}
            >
              JSON &amp; Report
            </button>
          </div>
          <div className="inline-row">
            {statusMsg && <span className="hint-text">{statusMsg}</span>}
            <button
              className="btn-sm"
              onClick={() => {
                setWidgets(DEFAULT_WIDGETS);
                setSelectedId(DEFAULT_WIDGETS[0].id);
                setStatusMsg('Restored default 8-widget workbench kit.');
              }}
            >
              Default Kit
            </button>
            <button className="btn-sm" onClick={exportReport}>
              Export .md
            </button>
            <button className="btn-accent" onClick={() => void saveDashboard()}>
              Save Layout
            </button>
          </div>
        </div>

        <div className="wb-canvas-scroll">
          {subTab === 'dashboard' && (
            <div className="ctrl-grid">
              {widgets.map((w) => {
                const rawLive = liveVpins.latest[w.vpin];
                const calLive = applyWidgetCalibration(w, rawLive);
                const chartPts = (liveVpins.series[w.vpin] ?? []).map(
                  (v) => applyWidgetCalibration(w, v) ?? v,
                );
                const isSelected = w.id === selectedId;
                const linkedCal = w.calProfileId
                  ? calProfiles.find((p) => p.id === w.calProfileId)
                  : null;

                return (
                  <div
                    key={w.id}
                    className={`ctrl-card ${w.span === 2 ? 'span-2' : ''} ${isSelected ? 'is-selected' : ''}`}
                    onClick={() => setSelectedId(w.id)}
                  >
                    <div className="ctrl-card-head">
                      <span className="ctrl-card-title">{w.title}</span>
                      {linkedCal && <span className="badge-ok">CAL</span>}
                      <span className="vpin-tag">{w.vpin}</span>
                    </div>

                    {w.kind === 'switch' && (
                      <button
                        type="button"
                        className={`wb-toggle ${Number(w.value) === 1 ? 'is-on' : ''}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          void dispatchCommand(w, Number(w.value) === 1 ? 0 : 1);
                        }}
                      >
                        <span>{Number(w.value) === 1 ? 'ACTIVE (HIGH / 1)' : 'OFF (LOW / 0)'}</span>
                        <span className="wb-toggle-pill">
                          <span className="wb-toggle-knob" />
                        </span>
                      </button>
                    )}

                    {w.kind === 'button' && (
                      <button
                        type="button"
                        className="btn-accent"
                        style={{ minHeight: 42 }}
                        onMouseDown={(e) => {
                          e.stopPropagation();
                          void dispatchCommand(w, 1);
                        }}
                        onMouseUp={(e) => {
                          e.stopPropagation();
                          void dispatchCommand(w, 0);
                        }}
                      >
                        Press &amp; Hold ({w.vpin})
                      </button>
                    )}

                    {w.kind === 'slider' && (
                      <div className="stack-col" onClick={(e) => e.stopPropagation()}>
                        <div className="inline-row" style={{ justifyContent: 'space-between' }}>
                          <span className="hint-text">
                            Range {w.min ?? 0}–{w.max ?? 255}
                          </span>
                          <strong className="tabular-nums" style={{ fontSize: 16 }}>
                            {w.value} {w.unit}
                          </strong>
                        </div>
                        <input
                          type="range"
                          className="wb-slider"
                          aria-label={w.title}
                          min={w.min ?? 0}
                          max={w.max ?? 255}
                          value={Number(w.value)}
                          onChange={(e) => void dispatchCommand(w, Number(e.target.value))}
                        />
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 4 }}>
                          {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
                            const val = Math.round(
                              (w.min ?? 0) + frac * ((w.max ?? 255) - (w.min ?? 0)),
                            );
                            return (
                              <button
                                key={frac}
                                className="btn-sm"
                                style={{ padding: '0 4px', fontSize: 11 }}
                                onClick={() => void dispatchCommand(w, val)}
                              >
                                {Math.round(frac * 100)}%
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {w.kind === 'gauge' && (
                      <div className="gauge-wrap">
                        <svg viewBox="0 0 160 90" width="160" height="90" aria-label={w.title}>
                          <path
                            d="M 18 76 A 62 62 0 0 1 142 76"
                            fill="none"
                            stroke="#1e293b"
                            strokeWidth="12"
                            strokeLinecap="round"
                          />
                          <path
                            d="M 18 76 A 62 62 0 0 1 142 76"
                            fill="none"
                            stroke={calLive !== undefined ? '#38bdf8' : '#334155'}
                            strokeWidth="12"
                            strokeLinecap="round"
                            strokeDasharray={`${Math.min(
                              195,
                              Math.max(
                                0,
                                (((calLive ?? 0) - (w.min ?? 0)) /
                                  ((w.max ?? 100) - (w.min ?? 0) || 1)) *
                                  195,
                              ),
                            )} 195`}
                          />
                          <text
                            x="80"
                            y="66"
                            textAnchor="middle"
                            fill="#f8fafc"
                            fontSize="16"
                            fontWeight="700"
                          >
                            {calLive !== undefined ? `${calLive.toFixed(2)} ${w.unit ?? ''}` : 'NO DATA'}
                          </text>
                        </svg>
                        <span className="hint-text">
                          {linkedCal
                            ? `Calibrated: ${linkedCal.sensor_name} (R²=${linkedCal.r_squared.toFixed(3)})`
                            : `Listening on ${w.vpin} (Serial/MQTT)`}
                        </span>
                      </div>
                    )}

                    {w.kind === 'stat' && (
                      <div className="stack-col">
                        <div className="stat-value">
                          {calLive !== undefined ? `${calLive.toFixed(3)} ${w.unit ?? ''}` : '—'}
                        </div>
                        <div className="hint-text">
                          {calLive !== undefined
                            ? `Raw: ${rawLive?.toFixed(3)} | ${w.topic}`
                            : `Waiting for live ${w.vpin} frame`}
                        </div>
                      </div>
                    )}

                    {w.kind === 'led' && (
                      <div className="inline-row" style={{ padding: '6px 0' }}>
                        <div className={`led-orb ${(calLive ?? Number(w.value)) > 0 ? 'is-lit' : ''}`} />
                        <div className="stack-col" style={{ gap: 2 }}>
                          <strong>
                            {(calLive ?? Number(w.value)) > 0 ? 'SIGNAL HIGH' : 'SIGNAL LOW'}
                          </strong>
                          <span className="hint-text">Bound to {w.vpin}</span>
                        </div>
                      </div>
                    )}

                    {w.kind === 'rgb' && (
                      <div className="stack-col" onClick={(e) => e.stopPropagation()}>
                        <div className="inline-row">
                          <input
                            type="color"
                            aria-label={`${w.title} color`}
                            value={String(w.value)}
                            style={{ width: 42, height: 30, background: 'transparent', border: 'none' }}
                            onChange={(e) => void dispatchCommand(w, e.target.value)}
                          />
                          <code className="vpin-tag">{String(w.value).toUpperCase()}</code>
                        </div>
                        <div className="rgb-swatches">
                          {RGB_PRESETS.map((hex) => (
                            <button
                              key={hex}
                              type="button"
                              aria-label={`Set color ${hex}`}
                              className={`rgb-swatch ${w.value === hex ? 'active' : ''}`}
                              style={{ background: hex }}
                              onClick={() => void dispatchCommand(w, hex)}
                            />
                          ))}
                        </div>
                      </div>
                    )}

                    {w.kind === 'joystick' && (
                      <div className="stack-col" onClick={(e) => e.stopPropagation()}>
                        <div className="dpad-grid">
                          <span />
                          <button
                            className={`dpad-btn ${w.value === 'FWD' ? 'active' : ''}`}
                            onClick={() => void dispatchCommand(w, 'FWD')}
                          >
                            ▲
                          </button>
                          <span />
                          <button
                            className={`dpad-btn ${w.value === 'LEFT' ? 'active' : ''}`}
                            onClick={() => void dispatchCommand(w, 'LEFT')}
                          >
                            ◀
                          </button>
                          <button
                            className={`dpad-btn ${w.value === 'STOP' ? 'active' : ''}`}
                            onClick={() => void dispatchCommand(w, 'STOP')}
                          >
                            ■
                          </button>
                          <button
                            className={`dpad-btn ${w.value === 'RIGHT' ? 'active' : ''}`}
                            onClick={() => void dispatchCommand(w, 'RIGHT')}
                          >
                            ▶
                          </button>
                          <span />
                          <button
                            className={`dpad-btn ${w.value === 'REV' ? 'active' : ''}`}
                            onClick={() => void dispatchCommand(w, 'REV')}
                          >
                            ▼
                          </button>
                          <span />
                        </div>
                        <div className="hint-text" style={{ textAlign: 'center' }}>
                          State: <code>{String(w.value)}</code>
                        </div>
                      </div>
                    )}

                    {w.kind === 'chart' && (
                      <div>
                        {chartPts.length < 2 ? (
                          <div className="hint-text" style={{ padding: '18px 0' }}>
                            Waiting for live numeric samples on <code>{w.vpin}</code> (emit with{' '}
                            <code>MicronLink.virtualWrite()</code>).
                          </div>
                        ) : (
                          <svg viewBox="0 0 360 90" className="telemetry-spark" style={{ height: 90 }}>
                            <polyline
                              fill="none"
                              stroke="#38bdf8"
                              strokeWidth="2"
                              points={chartPts
                                .map((val, i) => {
                                  const minV = Math.min(...chartPts);
                                  const maxV = Math.max(...chartPts);
                                  const span = maxV - minV || 1;
                                  const x = (i / (chartPts.length - 1)) * 356 + 2;
                                  const y = 84 - ((val - minV) / span) * 76;
                                  return `${x.toFixed(1)},${y.toFixed(1)}`;
                                })
                                .join(' ')}
                            />
                          </svg>
                        )}
                      </div>
                    )}

                    {w.kind === 'terminal' && (
                      <div className="inline-row" onClick={(e) => e.stopPropagation()}>
                        <input
                          className="text-input flex-grow"
                          value={termDrafts[w.id] ?? ''}
                          onChange={(e) =>
                            setTermDrafts((prev) => ({ ...prev, [w.id]: e.target.value }))
                          }
                          placeholder={`Send command to ${w.vpin}...`}
                        />
                        <button
                          className="btn-accent"
                          onClick={() => {
                            const cmd = (termDrafts[w.id] ?? '').trim();
                            if (!cmd) return;
                            void dispatchCommand(w, cmd);
                            setTermDrafts((prev) => ({ ...prev, [w.id]: '' }));
                          }}
                        >
                          Send
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {subTab === 'rules' && (
            <div className="stack-col">
              <div className="wb-section">
                <div className="wb-section-title">
                  <span>Create Automation Rule (SQLite Persisted)</span>
                </div>
                <div className="inline-row">
                  <input
                    className="text-input flex-grow"
                    value={ruleName}
                    onChange={(e) => setRuleName(e.target.value)}
                    placeholder="Rule Name"
                  />
                  <input
                    className="text-input"
                    style={{ width: 68 }}
                    value={ruleMetric}
                    onChange={(e) => setRuleMetric(e.target.value)}
                    placeholder="V2"
                  />
                  <select
                    className="select-input"
                    aria-label="Rule Comparison Operator"
                    value={ruleOp}
                    onChange={(e) => setRuleOp(e.target.value)}
                  >
                    <option value=">">&gt;</option>
                    <option value=">=">&gt;=</option>
                    <option value="<">&lt;</option>
                    <option value="<=">&lt;=</option>
                    <option value="==">==</option>
                  </select>
                  <input
                    className="text-input"
                    style={{ width: 76 }}
                    value={ruleThreshold}
                    onChange={(e) => setRuleThreshold(e.target.value)}
                    placeholder="35"
                  />
                  <select
                    className="select-input"
                    aria-label="Rule Action Type"
                    value={ruleActionType}
                    onChange={(e) =>
                      setRuleActionType(e.target.value as 'mqtt_publish' | 'serial_cmd' | 'alert')
                    }
                  >
                    <option value="mqtt_publish">MQTT Publish</option>
                    <option value="serial_cmd">Serial Command</option>
                    <option value="alert">Local Alert</option>
                  </select>
                  <input
                    className="text-input"
                    style={{ width: 170 }}
                    value={ruleTarget}
                    onChange={(e) => setRuleTarget(e.target.value)}
                    placeholder="topic / COM3"
                  />
                  <input
                    className="text-input"
                    style={{ width: 96 }}
                    value={rulePayload}
                    onChange={(e) => setRulePayload(e.target.value)}
                    placeholder="payload"
                  />
                  <button className="btn-accent" onClick={() => void createRule()}>
                    + Add Rule
                  </button>
                </div>
              </div>

              <div className="data-table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Rule</th>
                      <th>Condition</th>
                      <th>Action</th>
                      <th>Fired</th>
                      <th>Controls</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rules.length === 0 ? (
                      <tr>
                        <td colSpan={5}>No automation rules configured yet.</td>
                      </tr>
                    ) : (
                      rules.map((r) => (
                        <tr key={r.id}>
                          <td>{r.name}</td>
                          <td>
                            {r.metric} {r.operator} {r.threshold}
                          </td>
                          <td>
                            {r.action_type} -&gt; {r.action_target} ({r.action_payload})
                          </td>
                          <td>{r.triggered_count}</td>
                          <td>
                            <div className="inline-row">
                              <button
                                className="btn-sm"
                                onClick={() => void testEvaluateRule(r.metric, r.threshold + 1)}
                              >
                                Test Trigger
                              </button>
                              <button className="btn-danger" onClick={() => void deleteRule(r.id)}>
                                Delete
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {subTab === 'fleet' && (
            <div className="stack-col">
              <div className="wb-section">
                <div className="wb-section-title">
                  <span>Dashboard JSON Backup &amp; Restore</span>
                </div>
                <div className="inline-row">
                  <button className="btn-accent" onClick={exportReport}>
                    Export Snapshot Report (.md)
                  </button>
                  <button
                    className="btn-sm"
                    onClick={() => {
                      const blob = new Blob([JSON.stringify(widgets, null, 2)], {
                        type: 'application/json',
                      });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement('a');
                      a.href = url;
                      a.download = 'micronlink-dashboard.json';
                      a.click();
                      URL.revokeObjectURL(url);
                      setStatusMsg('Exported Dashboard JSON.');
                    }}
                  >
                    Export Dashboard JSON
                  </button>
                </div>
                <div className="inline-row">
                  <input
                    className="text-input flex-grow"
                    value={importJsonText}
                    onChange={(e) => setImportJsonText(e.target.value)}
                    placeholder="Paste Dashboard JSON array here to import..."
                  />
                  <button
                    className="btn-sm"
                    onClick={() => {
                      try {
                        const parsed = JSON.parse(importJsonText) as ControllerWidget[];
                        if (Array.isArray(parsed) && parsed.length > 0) {
                          setWidgets(parsed);
                          setSelectedId(parsed[0].id);
                          setImportJsonText('');
                          setStatusMsg(`Imported ${parsed.length} widgets from JSON.`);
                        }
                      } catch {
                        setStatusMsg('Invalid Dashboard JSON format.');
                      }
                    }}
                  >
                    Import JSON
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Right Properties Inspector Drawer */}
      <aside className="wb-inspector">
        <div className="wb-section">
          <div className="wb-section-title">
            <span>Widget Inspector</span>
            {selectedWidget && <span className="vpin-tag">{selectedWidget.kind}</span>}
          </div>
          {!selectedWidget ? (
            <div className="hint-text">Click any widget on the canvas to configure its properties.</div>
          ) : (
            <div className="stack-col">
              <label className="field-label">
                Title
                <input
                  className="text-input"
                  value={selectedWidget.title}
                  onChange={(e) => updateSelected({ title: e.target.value })}
                />
              </label>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <label className="field-label">
                  Virtual Pin
                  <input
                    className="text-input"
                    style={{ width: '100%' }}
                    value={selectedWidget.vpin}
                    onChange={(e) => updateSelected({ vpin: e.target.value.toUpperCase() })}
                  />
                </label>
                <label className="field-label">
                  Width
                  <select
                    className="select-input"
                    style={{ width: '100%' }}
                    aria-label="Widget Width Span"
                    value={selectedWidget.span ?? 1}
                    onChange={(e) => updateSelected({ span: Number(e.target.value) as 1 | 2 })}
                  >
                    <option value={1}>1x Normal</option>
                    <option value={2}>2x Wide</option>
                  </select>
                </label>
              </div>
              <label className="field-label">
                MQTT Topic
                <input
                  className="text-input"
                  value={selectedWidget.topic}
                  onChange={(e) => updateSelected({ topic: e.target.value })}
                />
              </label>
              {(selectedWidget.kind === 'slider' ||
                selectedWidget.kind === 'gauge' ||
                selectedWidget.kind === 'stat') && (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
                  <label className="field-label">
                    Min
                    <input
                      className="text-input"
                      style={{ width: '100%' }}
                      type="number"
                      value={selectedWidget.min ?? 0}
                      onChange={(e) => updateSelected({ min: Number(e.target.value) })}
                    />
                  </label>
                  <label className="field-label">
                    Max
                    <input
                      className="text-input"
                      style={{ width: '100%' }}
                      type="number"
                      value={selectedWidget.max ?? 100}
                      onChange={(e) => updateSelected({ max: Number(e.target.value) })}
                    />
                  </label>
                  <label className="field-label">
                    Unit
                    <input
                      className="text-input"
                      style={{ width: '100%' }}
                      value={selectedWidget.unit ?? ''}
                      onChange={(e) => updateSelected({ unit: e.target.value })}
                    />
                  </label>
                </div>
              )}
              <label className="field-label">
                Calibration Profile Binding
                <select
                  className="select-input"
                  aria-label="Widget Calibration Profile"
                  value={selectedWidget.calProfileId ?? ''}
                  onChange={(e) =>
                    updateSelected({
                      calProfileId: e.target.value ? Number(e.target.value) : null,
                    })
                  }
                >
                  <option value="">None (Raw Value)</option>
                  {calProfiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.sensor_name} (m={p.slope}, b={p.offset})
                    </option>
                  ))}
                </select>
              </label>
              <div className="inline-row">
                <button
                  className="btn-sm flex-grow"
                  onClick={() => moveWidget(selectedWidget.id, -1)}
                >
                  ← Move Left
                </button>
                <button
                  className="btn-sm flex-grow"
                  onClick={() => moveWidget(selectedWidget.id, 1)}
                >
                  Move Right →
                </button>
              </div>
              <button
                className="btn-danger"
                onClick={() => removeWidget(selectedWidget.id)}
              >
                Delete Widget
              </button>
            </div>
          )}
        </div>

        <div className="wb-section flex-grow">
          <div className="wb-section-title">
            <span>Live Serial / Packet Tail</span>
            <span className="badge-muted">{serialLines.length}</span>
          </div>
          <div className="serial-viewport" style={{ maxHeight: 240 }}>
            {serialLines.length === 0 ? (
              <div className="hint-text">Open serial port on the left rail to observe live frames.</div>
            ) : (
              serialLines.slice(-15).map((line, i) => (
                <div key={i} className="serial-line">
                  {line}
                </div>
              ))
            )}
          </div>
        </div>
      </aside>
    </div>
  );
}
