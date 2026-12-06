import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ConnectedDevice, TelemetrySnapshot } from '../types';

type WidgetKind = 'switch' | 'slider' | 'gauge' | 'rgb' | 'joystick' | 'chart';

interface EnterpriseWidget {
  id: string;
  title: string;
  kind: WidgetKind;
  vpin: string;
  topic: string;
  min?: number;
  max?: number;
  unit?: string;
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

interface EnterpriseControllerProps {
  apiBase: string;
  sessionToken: string;
  projectPath: string;
  activePort: string;
  devices: ConnectedDevice[];
  telemetry: TelemetrySnapshot;
  serialLines: string[];
  onSendSerial: (port: string, payload: string) => void;
  onFilesUpdated: () => void;
}

const DEFAULT_WIDGETS: EnterpriseWidget[] = [
  {
    id: 'w-led',
    title: 'Onboard LED / Relay',
    kind: 'switch',
    vpin: 'V0',
    topic: 'iot/micronlink/node/V0',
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
    value: 128,
  },
  {
    id: 'w-gauge',
    title: 'Calibrated Sensor Gauge',
    kind: 'gauge',
    vpin: 'V2',
    topic: 'iot/micronlink/node/V2',
    min: 0,
    max: 100,
    unit: '°C',
    value: 0,
  },
  {
    id: 'w-rgb',
    title: 'NeoPixel RGB Color',
    kind: 'rgb',
    vpin: 'V3',
    topic: 'iot/micronlink/node/V3',
    value: '#38bdf8',
  },
  {
    id: 'w-joy',
    title: 'Actuator / Motor D-Pad',
    kind: 'joystick',
    vpin: 'V4',
    topic: 'iot/micronlink/node/V4',
    value: 'STOP',
  },
  {
    id: 'w-chart',
    title: 'Live Multi-Series Trend',
    kind: 'chart',
    vpin: 'V2',
    topic: 'iot/micronlink/node/V2',
    unit: 'val',
    value: 0,
  },
];

export function EnterpriseController({
  apiBase,
  sessionToken,
  projectPath,
  activePort,
  devices,
  telemetry,
  serialLines,
  onSendSerial,
  onFilesUpdated,
}: EnterpriseControllerProps) {
  const [subTab, setSubTab] = useState<'dashboard' | 'rules' | 'fleet'>('dashboard');
  const [targetPort, setTargetPort] = useState<string>(activePort);
  const [transport, setTransport] = useState<'hybrid' | 'serial' | 'mqtt'>('hybrid');
  const [widgets, setWidgets] = useState<EnterpriseWidget[]>(DEFAULT_WIDGETS);
  const [newTitle, setNewTitle] = useState('Custom Actuator');
  const [newKind, setNewKind] = useState<WidgetKind>('switch');
  const [newVpin, setNewVpin] = useState('V5');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [importJsonText, setImportJsonText] = useState<string>('');

  // Automation Rules state
  const [rules, setRules] = useState<AutomationRule[]>([]);
  const [ruleName, setRuleName] = useState('High Temp Fan Trigger');
  const [ruleMetric, setRuleMetric] = useState('V2');
  const [ruleOp, setRuleOp] = useState('>');
  const [ruleThreshold, setRuleThreshold] = useState('35');
  const [ruleActionType, setRuleActionType] = useState<'mqtt_publish' | 'serial_cmd' | 'alert'>('mqtt_publish');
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

  // Load saved dashboard & rules from SQLite
  const loadPersisted = useCallback(async () => {
    if (!sessionToken) return;
    const [dRes, rRes] = await Promise.all([
      fetch(`${apiBase}/api/enterprise/dashboard?name=default`, { headers: authHeaders() }),
      fetch(`${apiBase}/api/enterprise/rules`, { headers: authHeaders() }),
    ]);
    if (dRes.ok) {
      const dData = (await dRes.json()) as { ok: boolean; widgets?: EnterpriseWidget[] | null };
      if (dData.ok && Array.isArray(dData.widgets) && dData.widgets.length > 0) {
        setWidgets(dData.widgets);
      }
    }
    if (rRes.ok) {
      const rData = (await rRes.json()) as { ok: boolean; rules?: AutomationRule[] };
      if (rData.ok && rData.rules) setRules(rData.rules);
    }
  }, [apiBase, authHeaders, sessionToken]);

  useEffect(() => {
    void loadPersisted();
  }, [loadPersisted]);

  // Parse live MicronLink Virtual Pin values from real serial stream (Zero-Fake!)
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
          if (series[parsed.pin].length > 40) series[parsed.pin].shift();
        }
      } catch {
        // ignore non-JSON
      }
    }
    return { latest, series };
  }, [serialLines]);

  const dispatchCommand = async (widget: EnterpriseWidget, nextVal: string | number) => {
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
    setStatusMsg(`Sent ${widget.vpin}=${nextVal} via ${transport.toUpperCase()} (${targetPort})`);
  };

  const addWidget = () => {
    const id = `w-${Date.now()}`;
    const cleanVpin = newVpin.trim().toUpperCase() || 'V5';
    setWidgets((prev) => [
      ...prev,
      {
        id,
        title: newTitle.trim() || `Widget ${cleanVpin}`,
        kind: newKind,
        vpin: cleanVpin,
        topic: `iot/micronlink/node/${cleanVpin}`,
        min: 0,
        max: newKind === 'slider' ? 255 : 100,
        unit: newKind === 'slider' ? 'PWM' : '',
        value: newKind === 'rgb' ? '#22c55e' : 0,
      },
    ]);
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
      `# micronApp Enterprise Snapshot Report`,
      `- **Project**: ${projectPath}`,
      `- **Target Port**: ${targetPort}`,
      `- **Connected Devices**: ${devices.map((d) => `${d.port} (${d.detected_board})`).join(', ') || 'None'}`,
      `- **Power Telemetry**: ${telemetry.status} (${telemetry.bus_v ?? 'N/A'}V, ${telemetry.current_ma ?? 'N/A'}mA)`,
      `- **Active Widgets**: ${widgets.length}`,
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
    setStatusMsg('Exported Enterprise Markdown Snapshot Report.');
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

  return (
    <div className="iot-studio">
      <div className="inline-row">
        <div className="subtab-bar">
          <button
            className={subTab === 'dashboard' ? 'subtab active' : 'subtab'}
            onClick={() => setSubTab('dashboard')}
          >
            MicronLink Enterprise ({widgets.length})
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
            Fleet &amp; Export ({devices.length})
          </button>
        </div>
        <div style={{ flex: 1 }} />
        <select
          className="select-input"
          aria-label="Enterprise Transport Mode"
          value={transport}
          onChange={(e) => setTransport(e.target.value as 'hybrid' | 'serial' | 'mqtt')}
        >
          <option value="hybrid">Hybrid (Serial + MQTT)</option>
          <option value="serial">Serial Direct (Zero-Cloud)</option>
          <option value="mqtt">Local MQTT Only</option>
        </select>
        <button className="btn-sm" onClick={() => void saveDashboard()}>
          Save Layout
        </button>
        <button className="btn-accent btn-sm" onClick={() => void installLib()}>
          Install MicronLink Lib
        </button>
      </div>

      {statusMsg && <div className="hint-text">{statusMsg}</div>}

      {subTab === 'dashboard' && (
        <>
          <div className="inline-row">
            <input
              className="text-input flex-grow"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="New Widget Title"
            />
            <select
              className="select-input"
              value={newKind}
              onChange={(e) => setNewKind(e.target.value as WidgetKind)}
            >
              <option value="switch">Toggle Switch</option>
              <option value="slider">PWM / Servo Slider</option>
              <option value="gauge">Live Arc Gauge</option>
              <option value="rgb">RGB Color Picker</option>
              <option value="joystick">Motor D-Pad</option>
              <option value="chart">Multi-Series Chart</option>
            </select>
            <input
              className="text-input"
              style={{ width: 64 }}
              value={newVpin}
              onChange={(e) => setNewVpin(e.target.value)}
              placeholder="V5"
            />
            <button className="btn-sm" onClick={addWidget}>
              + Add Widget
            </button>
          </div>

          <div className="enterprise-grid">
            {widgets.map((w) => {
              const liveNum = liveVpins.latest[w.vpin];
              const chartPts = liveVpins.series[w.vpin] ?? [];
              return (
                <div key={w.id} className="enterprise-card">
                  <div className="enterprise-card-head">
                    <strong>{w.title}</strong>
                    <span className="pill">{w.vpin}</span>
                    <button
                      className="btn-sm"
                      aria-label={`Remove ${w.title}`}
                      onClick={() => setWidgets((prev) => prev.filter((item) => item.id !== w.id))}
                    >
                      x
                    </button>
                  </div>

                  {w.kind === 'switch' && (
                    <button
                      className={Number(w.value) === 1 ? 'btn-accent flex-grow' : 'btn-sm flex-grow'}
                      onClick={() => void dispatchCommand(w, Number(w.value) === 1 ? 0 : 1)}
                    >
                      {Number(w.value) === 1 ? 'ON (1)' : 'OFF (0)'}
                    </button>
                  )}

                  {w.kind === 'slider' && (
                    <div>
                      <input
                        type="range"
                        style={{ width: '100%' }}
                        min={w.min ?? 0}
                        max={w.max ?? 255}
                        value={Number(w.value)}
                        onChange={(e) => void dispatchCommand(w, Number(e.target.value))}
                      />
                      <div className="hint-text">
                        Value: <strong>{w.value}</strong> {w.unit}
                      </div>
                    </div>
                  )}

                  {w.kind === 'gauge' && (
                    <div className="gauge-wrap">
                      <svg viewBox="0 0 120 68" width="120" height="68" aria-label={w.title}>
                        <path
                          d="M 12 60 A 48 48 0 0 1 108 60"
                          fill="none"
                          stroke="#1e293b"
                          strokeWidth="10"
                          strokeLinecap="round"
                        />
                        <path
                          d="M 12 60 A 48 48 0 0 1 108 60"
                          fill="none"
                          stroke="#38bdf8"
                          strokeWidth="10"
                          strokeLinecap="round"
                          strokeDasharray={`${Math.min(
                            151,
                            Math.max(
                              0,
                              (((liveNum ?? 0) - (w.min ?? 0)) / ((w.max ?? 100) - (w.min ?? 0) || 1)) * 151,
                            ),
                          )} 151`}
                        />
                        <text x="60" y="54" textAnchor="middle" fill="#f8fafc" fontSize="13" fontWeight="700">
                          {liveNum !== undefined ? `${liveNum.toFixed(1)}${w.unit ?? ''}` : 'NO DATA'}
                        </text>
                      </svg>
                    </div>
                  )}

                  {w.kind === 'rgb' && (
                    <div className="inline-row">
                      <input
                        type="color"
                        value={String(w.value)}
                        onChange={(e) => void dispatchCommand(w, e.target.value)}
                      />
                      <code>{String(w.value)}</code>
                    </div>
                  )}

                  {w.kind === 'joystick' && (
                    <div className="dpad-grid">
                      <span />
                      <button className="btn-sm" onClick={() => void dispatchCommand(w, 'FWD')}>
                        ▲
                      </button>
                      <span />
                      <button className="btn-sm" onClick={() => void dispatchCommand(w, 'LEFT')}>
                        ◀
                      </button>
                      <button className="btn-sm" onClick={() => void dispatchCommand(w, 'STOP')}>
                        ■
                      </button>
                      <button className="btn-sm" onClick={() => void dispatchCommand(w, 'RIGHT')}>
                        ▶
                      </button>
                      <span />
                      <button className="btn-sm" onClick={() => void dispatchCommand(w, 'REV')}>
                        ▼
                      </button>
                      <span />
                    </div>
                  )}

                  {w.kind === 'chart' && (
                    <div>
                      {chartPts.length < 2 ? (
                        <div className="hint-text">Waiting for real {w.vpin} samples...</div>
                      ) : (
                        <svg viewBox="0 0 180 46" className="telemetry-spark">
                          <polyline
                            fill="none"
                            stroke="#22c55e"
                            strokeWidth="1.8"
                            points={chartPts
                              .map((val, i) => {
                                const minV = Math.min(...chartPts);
                                const maxV = Math.max(...chartPts);
                                const span = maxV - minV || 1;
                                const x = (i / (chartPts.length - 1)) * 180;
                                const y = 42 - ((val - minV) / span) * 36;
                                return `${x.toFixed(1)},${y.toFixed(1)}`;
                              })
                              .join(' ')}
                          />
                        </svg>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}

      {subTab === 'rules' && (
        <div className="iot-pane">
          <div className="inline-row">
            <input
              className="text-input flex-grow"
              value={ruleName}
              onChange={(e) => setRuleName(e.target.value)}
              placeholder="Rule Name"
            />
            <input
              className="text-input"
              style={{ width: 64 }}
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
              style={{ width: 70 }}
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
              style={{ width: 150 }}
              value={ruleTarget}
              onChange={(e) => setRuleTarget(e.target.value)}
              placeholder="topic / COM3"
            />
            <input
              className="text-input"
              style={{ width: 90 }}
              value={rulePayload}
              onChange={(e) => setRulePayload(e.target.value)}
              placeholder="payload"
            />
            <button className="btn-accent btn-sm" onClick={() => void createRule()}>
              + Add Rule
            </button>
          </div>

          <div className="serial-viewport">
            {rules.length === 0 ? (
              <div className="empty-state">Belum ada Automation Rule. Tambahkan kondisi IF/THEN di atas.</div>
            ) : (
              rules.map((r) => (
                <div key={r.id} className="inline-row" style={{ padding: '4px 0' }}>
                  <span className="flex-grow">
                    <strong>{r.name}</strong>: IF <code>{r.metric}</code> {r.operator}{' '}
                    <code>{r.threshold}</code> THEN <code>{r.action_type}</code>({r.action_target} ={' '}
                    {r.action_payload}) [fired: {r.triggered_count}]
                  </span>
                  <button
                    className="btn-sm"
                    onClick={() => void testEvaluateRule(r.metric, r.threshold + 1)}
                  >
                    Test Trigger
                  </button>
                  <button className="btn-sm" onClick={() => void deleteRule(r.id)}>
                    Delete
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {subTab === 'fleet' && (
        <div className="iot-pane">
          <div className="inline-row">
            <label className="hint-text">Target Active Hardware Node:</label>
            <select
              className="select-input"
              value={targetPort}
              onChange={(e) => setTargetPort(e.target.value)}
            >
              {devices.length === 0 ? (
                <option value={activePort}>{activePort}</option>
              ) : (
                devices.map((d) => (
                  <option key={d.port} value={d.port}>
                    {d.port} — {d.detected_board} ({d.role})
                  </option>
                ))
              )}
            </select>
            <button className="btn-accent btn-sm" onClick={exportReport}>
              Export Snapshot Report (.md)
            </button>
            <button
              className="btn-sm"
              onClick={() => {
                const blob = new Blob([JSON.stringify(widgets, null, 2)], { type: 'application/json' });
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
              placeholder='Paste Dashboard JSON array here to import...'
            />
            <button
              className="btn-sm"
              onClick={() => {
                try {
                  const parsed = JSON.parse(importJsonText) as EnterpriseWidget[];
                  if (Array.isArray(parsed) && parsed.length > 0) {
                    setWidgets(parsed);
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
          <div className="hint-text">
            MicronLink Enterprise berjalan 100% lokal (Zero-Cloud Hybrid) tanpa batas device, datastream,
            maupun kuota pesan bulanan.
          </div>
        </div>
      )}
    </div>
  );
}
