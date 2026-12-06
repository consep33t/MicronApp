import { useCallback, useEffect, useState } from 'react';
import { HardwareCalculators } from './HardwareCalculators';
import { ProtocolBitTools } from './ProtocolBitTools';

interface CalPoint {
  raw: string;
  ref: string;
}

interface CalResult {
  ok: boolean;
  id?: number;
  sensor_name?: string;
  unit?: string;
  slope?: number;
  offset?: number;
  r_squared?: number;
  max_abs_error?: number;
  header_rel_path?: string;
  written_to_project?: string | null;
  header_code?: string;
  error?: string;
}

interface ExperimentIteration {
  attempt_no: number;
  hypothesis: string;
  parameter_patch: string;
  build_ok: boolean;
  flash_ok: boolean;
  observed_value: string;
  serial_excerpt: string;
  passed: boolean;
  notes: string;
  created_at: string;
}

interface ExperimentRun {
  id: number;
  project_path: string;
  board_id: string;
  port: string;
  goal: string;
  target_metric: string;
  target_value: string;
  max_attempts: number;
  status: string;
  created_at: string;
  iterations: ExperimentIteration[];
}

interface CalibrationExperimentLabProps {
  apiBase: string;
  sessionToken: string;
  projectPath: string;
  activeBoardId: string;
  activePort: string;
  serialLines: string[];
  onFilesUpdated: () => void;
}

export function CalibrationExperimentLab({
  apiBase,
  sessionToken,
  projectPath,
  activeBoardId,
  activePort,
  serialLines,
  onFilesUpdated,
}: CalibrationExperimentLabProps) {
  const [subTab, setSubTab] = useState<'calibration' | 'experiments' | 'calculators' | 'protocol'>(
    'calibration',
  );

  // Calibration state
  const [sensorName, setSensorName] = useState('adc_voltage');
  const [unit, setUnit] = useState('V');
  const [points, setPoints] = useState<CalPoint[]>([
    { raw: '0', ref: '0.0' },
    { raw: '2048', ref: '1.65' },
    { raw: '4095', ref: '3.30' },
  ]);
  const [calResult, setCalResult] = useState<CalResult | null>(null);
  const [captureNote, setCaptureNote] = useState<string | null>(null);

  // Experiment state
  const [goal, setGoal] = useState('Stabilize ADC sensor reading within +/- 2%');
  const [targetMetric, setTargetMetric] = useState('error_pct');
  const [targetValue, setTargetValue] = useState('<= 2.0%');
  const [runs, setRuns] = useState<ExperimentRun[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<number | null>(null);
  const [hypothesis, setHypothesis] = useState('Increase oversampling average from 4 to 16 samples');
  const [paramPatch, setParamPatch] = useState('OVERSAMPLE_COUNT=16');
  const [observedVal, setObservedVal] = useState('');
  const [iterPassed, setIterPassed] = useState(false);
  const [expStatusMsg, setExpStatusMsg] = useState<string | null>(null);

  const authHeaders = useCallback(
    (): HeadersInit => ({
      Authorization: `Bearer ${sessionToken}`,
      'Content-Type': 'application/json',
    }),
    [sessionToken],
  );

  const loadExperiments = useCallback(async () => {
    if (!sessionToken) return;
    const res = await fetch(`${apiBase}/api/experiments/list?limit=10`, { headers: authHeaders() });
    if (res.ok) {
      const data = (await res.json()) as { ok: boolean; runs?: ExperimentRun[] };
      if (data.ok && data.runs) {
        setRuns(data.runs);
        if (data.runs.length > 0 && selectedRunId === null) {
          setSelectedRunId(data.runs[0].id);
        }
      }
    }
  }, [apiBase, authHeaders, selectedRunId, sessionToken]);

  useEffect(() => {
    if (subTab === 'experiments') {
      void loadExperiments();
    }
  }, [subTab, loadExperiments]);

  const captureFromSerial = () => {
    for (let i = serialLines.length - 1; i >= 0; i--) {
      const match = serialLines[i].match(/-?\d+(\.\d+)?/);
      if (match) {
        setPoints((prev) => [...prev, { raw: match[0], ref: '' }]);
        setCaptureNote(`Captured raw=${match[0]} from live serial line.`);
        return;
      }
    }
    setCaptureNote('No numeric value found in current serial buffer.');
  };

  const runCalibration = async (writeToProject: boolean) => {
    const parsed = points
      .map((p) => ({ raw: Number(p.raw), ref: Number(p.ref) }))
      .filter((p) => Number.isFinite(p.raw) && Number.isFinite(p.ref));
    const res = await fetch(`${apiBase}/api/calibration/compute`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        sensor_name: sensorName,
        unit,
        board_id: activeBoardId,
        points: parsed,
        project_path: projectPath,
        write_to_project: writeToProject,
      }),
    });
    const data = (await res.json()) as CalResult;
    setCalResult(data);
    if (writeToProject && data.ok) {
      onFilesUpdated();
    }
  };

  const createExperiment = async () => {
    const res = await fetch(`${apiBase}/api/experiments/create`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        project_path: projectPath,
        board_id: activeBoardId,
        port: activePort,
        goal,
        target_metric: targetMetric,
        target_value: targetValue,
        max_attempts: 3,
      }),
    });
    const data = (await res.json()) as { ok: boolean; run_id?: number };
    if (data.ok && data.run_id) {
      setSelectedRunId(data.run_id);
      setExpStatusMsg(`Created Experiment Run #${data.run_id} (Circuit Breaker: max 3 attempts)`);
      await loadExperiments();
    }
  };

  const logIteration = async () => {
    if (selectedRunId === null) return;
    const excerpt = serialLines.slice(-8).join('\n');
    const res = await fetch(`${apiBase}/api/experiments/iterate`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        run_id: selectedRunId,
        hypothesis,
        parameter_patch: paramPatch,
        build_ok: true,
        flash_ok: true,
        observed_value: observedVal || 'N/A',
        serial_excerpt: excerpt,
        passed: iterPassed,
      }),
    });
    const data = (await res.json()) as {
      ok: boolean;
      status?: string;
      attempt_no?: number;
      error?: string;
    };
    setExpStatusMsg(
      data.ok
        ? `Logged Attempt #${data.attempt_no} -> Status: ${data.status}`
        : `Blocked: ${data.error ?? 'failed'}`,
    );
    await loadExperiments();
  };

  const activeRun = runs.find((r) => r.id === selectedRunId) ?? null;

  return (
    <div className="iot-studio">
      <div className="subtab-bar">
        <button
          className={subTab === 'calibration' ? 'subtab active' : 'subtab'}
          onClick={() => setSubTab('calibration')}
        >
          Sensor Calibration Lab
        </button>
        <button
          className={subTab === 'experiments' ? 'subtab active' : 'subtab'}
          onClick={() => setSubTab('experiments')}
        >
          AI Trial &amp; Error Lab (Circuit Breaker)
        </button>
        <button
          className={subTab === 'calculators' ? 'subtab active' : 'subtab'}
          data-testid="lab-tab-calculators"
          onClick={() => setSubTab('calculators')}
        >
          HW Calculators
        </button>
        <button
          className={subTab === 'protocol' ? 'subtab active' : 'subtab'}
          data-testid="lab-tab-protocol"
          onClick={() => setSubTab('protocol')}
        >
          Protocol &amp; CRC
        </button>
      </div>

      {subTab === 'calibration' && (
        <div className="iot-pane">
          <div className="inline-row">
            <input
              className="text-input flex-grow"
              value={sensorName}
              onChange={(e) => setSensorName(e.target.value)}
              placeholder="Sensor Name (e.g. ntc_temp)"
            />
            <input
              className="text-input"
              style={{ width: 64 }}
              value={unit}
              onChange={(e) => setUnit(e.target.value)}
              placeholder="Unit"
            />
            <button className="btn-sm" onClick={captureFromSerial}>
              + Capture Serial
            </button>
            <button
              className="btn-sm"
              onClick={() => setPoints((prev) => [...prev, { raw: '', ref: '' }])}
            >
              + Point
            </button>
          </div>
          {captureNote && <div className="hint-text">{captureNote}</div>}

          <div className="cal-col-head">
            <span>Raw Sensor Reading (X)</span>
            <span>Reference Value ({unit || 'Y'})</span>
            <span />
          </div>
          <div className="vpin-list">
            {points.map((pt, idx) => (
              <div key={idx} className="inline-row">
                <input
                  className="text-input flex-grow"
                  value={pt.raw}
                  onChange={(e) =>
                    setPoints((prev) =>
                      prev.map((row, i) => (i === idx ? { ...row, raw: e.target.value } : row)),
                    )
                  }
                  placeholder="Raw ADC / Serial Value"
                />
                <input
                  className="text-input flex-grow"
                  value={pt.ref}
                  onChange={(e) =>
                    setPoints((prev) =>
                      prev.map((row, i) => (i === idx ? { ...row, ref: e.target.value } : row)),
                    )
                  }
                  placeholder={`Reference (${unit})`}
                />
                <button
                  className="btn-sm"
                  onClick={() => setPoints((prev) => prev.filter((_, i) => i !== idx))}
                >
                  x
                </button>
              </div>
            ))}
          </div>

          <div className="inline-row">
            <button className="btn-sm" onClick={() => void runCalibration(false)}>
              Compute Linear Fit
            </button>
            <button className="btn-accent btn-sm" onClick={() => void runCalibration(true)}>
              Compute &amp; Export C++ Header
            </button>
          </div>

          {calResult && (
            <div className="code-preview-box">
              {!calResult.ok ? (
                <div className="badge-danger">{calResult.error}</div>
              ) : (
                <>
                  <div className="inline-row">
                    <span className="badge-ok">slope = {calResult.slope}</span>
                    <span className="badge-ok">offset = {calResult.offset}</span>
                    <span className="badge-ok">R² = {calResult.r_squared}</span>
                    <span className="badge-muted">maxErr = {calResult.max_abs_error}</span>
                    {calResult.written_to_project && (
                      <span className="hint-text">Saved: <code>{calResult.written_to_project}</code></span>
                    )}
                  </div>
                  <svg viewBox="0 0 400 140" className="telemetry-spark" style={{ height: 140 }}>
                    {(() => {
                      const pts = points
                        .map((p) => ({ x: Number(p.raw), y: Number(p.ref) }))
                        .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
                      if (pts.length < 2) return null;
                      const minX = Math.min(...pts.map((p) => p.x));
                      const maxX = Math.max(...pts.map((p) => p.x));
                      const minY = Math.min(...pts.map((p) => p.y));
                      const maxY = Math.max(...pts.map((p) => p.y));
                      const spanX = maxX - minX || 1;
                      const spanY = maxY - minY || 1;
                      const mapX = (x: number) => 48 + ((x - minX) / spanX) * 326;
                      const mapY = (y: number) => 110 - ((y - minY) / spanY) * 86;
                      const y1 = (calResult.slope ?? 1) * minX + (calResult.offset ?? 0);
                      const y2 = (calResult.slope ?? 1) * maxX + (calResult.offset ?? 0);
                      return (
                        <>
                          {/* Axis & Gridlines */}
                          <line x1="48" y1="24" x2="48" y2="110" stroke="#24334d" strokeWidth="1" />
                          <line x1="48" y1="110" x2="374" y2="110" stroke="#24334d" strokeWidth="1" />
                          <line x1="48" y1="67" x2="374" y2="67" stroke="#162033" strokeDasharray="3 3" />
                          <line x1="211" y1="24" x2="211" y2="110" stroke="#162033" strokeDasharray="3 3" />
                          {/* Tick Labels */}
                          <text x="42" y="28" textAnchor="end" fill="#64748b" fontSize="9.5">
                            {maxY.toFixed(2)}
                          </text>
                          <text x="42" y="113" textAnchor="end" fill="#64748b" fontSize="9.5">
                            {minY.toFixed(2)}
                          </text>
                          <text x="48" y="126" textAnchor="start" fill="#64748b" fontSize="9.5">
                            Raw: {minX}
                          </text>
                          <text x="374" y="126" textAnchor="end" fill="#64748b" fontSize="9.5">
                            Raw: {maxX}
                          </text>
                          <text x="211" y="14" textAnchor="middle" fill="#94a3b8" fontSize="9.5">
                            Linear Regression Fit ({unit})
                          </text>
                          {/* Fitted Line & Measured Points */}
                          <line
                            x1={mapX(minX)}
                            y1={mapY(y1)}
                            x2={mapX(maxX)}
                            y2={mapY(y2)}
                            stroke="#38bdf8"
                            strokeWidth="2"
                          />
                          {pts.map((p, i) => (
                            <circle
                              key={i}
                              cx={mapX(p.x)}
                              cy={mapY(p.y)}
                              r="4.5"
                              fill="#10b981"
                              stroke="#070b14"
                              strokeWidth="1.5"
                            />
                          ))}
                        </>
                      );
                    })()}
                  </svg>
                  <pre className="build-viewport">{calResult.header_code}</pre>
                </>
              )}
            </div>
          )}
        </div>
      )}

      {subTab === 'experiments' && (
        <div className="iot-pane">
          <div className="inline-row">
            <input
              className="text-input flex-grow"
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
              placeholder="Experiment Goal (e.g. Tune PID / Stabilize WiFi)"
            />
            <input
              className="text-input"
              style={{ width: 110 }}
              value={targetMetric}
              onChange={(e) => setTargetMetric(e.target.value)}
              placeholder="Metric"
            />
            <input
              className="text-input"
              style={{ width: 90 }}
              value={targetValue}
              onChange={(e) => setTargetValue(e.target.value)}
              placeholder="Target"
            />
            <button className="btn-accent btn-sm" onClick={() => void createExperiment()}>
              New Run (Max 3)
            </button>
          </div>

          {expStatusMsg && <div className="hint-text">{expStatusMsg}</div>}

          {runs.length > 0 && (
            <div className="inline-row">
              <select
                className="select-input flex-grow"
                value={selectedRunId ?? ''}
                onChange={(e) => setSelectedRunId(Number(e.target.value))}
              >
                {runs.map((r) => (
                  <option key={r.id} value={r.id}>
                    Run #{r.id} [{r.status}] — {r.goal} ({r.iterations.length}/{r.max_attempts})
                  </option>
                ))}
              </select>
            </div>
          )}

          {activeRun && (
            <>
              <div className="inline-row">
                <input
                  className="text-input flex-grow"
                  value={hypothesis}
                  onChange={(e) => setHypothesis(e.target.value)}
                  placeholder="Hypothesis"
                />
                <input
                  className="text-input"
                  style={{ width: 150 }}
                  value={paramPatch}
                  onChange={(e) => setParamPatch(e.target.value)}
                  placeholder="Param Patch"
                />
                <input
                  className="text-input"
                  style={{ width: 100 }}
                  value={observedVal}
                  onChange={(e) => setObservedVal(e.target.value)}
                  placeholder="Observed"
                />
                <label className="hint-text" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  <input
                    type="checkbox"
                    checked={iterPassed}
                    onChange={(e) => setIterPassed(e.target.checked)}
                  />
                  Pass
                </label>
                <button
                  className="btn-sm"
                  disabled={activeRun.status === 'CIRCUIT_BREAKER_TRIPPED'}
                  onClick={() => void logIteration()}
                >
                  Log Iteration
                </button>
              </div>

              <div className="serial-viewport">
                {activeRun.iterations.length === 0 ? (
                  <div className="empty-state">
                    Run #{activeRun.id} siap. AI Agent (agy/Claude/Codex) atau user dapat mencatat hasil tiap iterasi
                    dengan auto-protection Circuit Breaker (maks {activeRun.max_attempts} percobaan).
                  </div>
                ) : (
                  activeRun.iterations.map((it) => (
                    <div key={it.attempt_no} className="serial-line">
                      <strong>
                        [#{it.attempt_no} {it.passed ? 'PASS' : 'FAIL'}]
                      </strong>{' '}
                      {it.hypothesis} | patch: <code>{it.parameter_patch}</code> | observed: {it.observed_value}
                    </div>
                  ))
                )}
              </div>
            </>
          )}
        </div>
      )}

      {subTab === 'calculators' && <HardwareCalculators />}
      {subTab === 'protocol' && <ProtocolBitTools />}
    </div>
  );
}
