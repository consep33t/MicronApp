import { useEffect, useState } from 'react';
import type { AgentActivity, HazardAlert, TelemetrySnapshot } from '../types';

interface TelemetrySample {
  v: number;
  ma: number;
}

interface DiagFinding {
  pattern_id: string;
  severity: string;
  probable_cause: string;
  recommended_action: string;
}

interface TelemetryPanelProps {
  apiBase: string;
  sessionToken: string;
  activePort: string;
  activeBoardId: string;
  telemetry: TelemetrySnapshot;
  hazards: HazardAlert[];
  activities: AgentActivity[];
}

export function TelemetryPanel({
  apiBase,
  sessionToken,
  activePort,
  activeBoardId,
  telemetry,
  hazards,
  activities,
}: TelemetryPanelProps) {
  const isLive = telemetry.status === 'OK';
  const [history, setHistory] = useState<TelemetrySample[]>([]);
  const [diagFindings, setDiagFindings] = useState<DiagFinding[] | null>(null);
  const [diagBusy, setDiagBusy] = useState(false);
  const [recordMsg, setRecordMsg] = useState<string | null>(null);

  useEffect(() => {
    if (
      telemetry.status === 'OK' &&
      typeof telemetry.bus_v === 'number' &&
      typeof telemetry.current_ma === 'number'
    ) {
      setHistory((prev) => [
        ...prev.slice(-59),
        { v: telemetry.bus_v as number, ma: telemetry.current_ma as number },
      ]);
    }
  }, [telemetry]);

  const runDiagnosis = async () => {
    if (!sessionToken) return;
    setDiagBusy(true);
    try {
      const res = await fetch(`${apiBase}/api/telemetry/diagnose`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${sessionToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ port: activePort }),
      });
      if (res.ok) {
        const data = (await res.json()) as { findings?: DiagFinding[] };
        setDiagFindings(data.findings ?? []);
      }
    } finally {
      setDiagBusy(false);
    }
  };

  const recordSnapshot = async () => {
    if (!isLive || !sessionToken || telemetry.bus_v === null || telemetry.current_ma === null) return;
    const headers = {
      Authorization: `Bearer ${sessionToken}`,
      'Content-Type': 'application/json',
    };
    await fetch(`${apiBase}/api/iot/db/ingest`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        device_id: activePort || activeBoardId,
        board_type: activeBoardId,
        metric_name: 'bus_voltage',
        metric_value: telemetry.bus_v,
        unit: 'V',
      }),
    });
    await fetch(`${apiBase}/api/iot/db/ingest`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        device_id: activePort || activeBoardId,
        board_type: activeBoardId,
        metric_name: 'current',
        metric_value: telemetry.current_ma,
        unit: 'mA',
      }),
    });
    setRecordMsg(`Saved ${telemetry.bus_v.toFixed(2)}V / ${telemetry.current_ma.toFixed(1)}mA to SQLite`);
  };

  const buildSparkPath = (values: number[], width: number, height: number): string => {
    if (values.length < 2) return '';
    const min = Math.min(...values);
    const max = Math.max(...values);
    const span = max - min || 1;
    return values
      .map((val, idx) => {
        const x = (idx / (values.length - 1)) * width;
        const y = height - ((val - min) / span) * (height - 6) - 3;
        return `${idx === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
  };

  return (
    <aside className="panel-right">
      <section className="card">
        <div className="section-title">Electrical Telemetry</div>
        {!isLive ? (
          <>
            <div className="status-badge-offline" role="status">
              {telemetry.status}
            </div>
            <div className="hint-text" style={{ marginTop: 6 }}>
              Pasang Diagnostic Bridge (INA219/INA226 — <code>firmware/diagnostic-bridge</code>) untuk membaca
              tegangan/arus nyata. Nilai tidak disimulasikan saat hardware belum terhubung.
            </div>
          </>
        ) : (
          <>
            <div className="metrics-grid">
              <div className="metric-box">
                <span className="metric-label">Bus Voltage</span>
                <strong className="metric-val">
                  {telemetry.bus_v !== null ? `${telemetry.bus_v.toFixed(2)} V` : '—'}
                </strong>
              </div>
              <div className="metric-box">
                <span className="metric-label">Current</span>
                <strong className="metric-val">
                  {telemetry.current_ma !== null ? `${telemetry.current_ma.toFixed(1)} mA` : '—'}
                </strong>
              </div>
              <div className="metric-box">
                <span className="metric-label">Power</span>
                <strong className="metric-val">
                  {telemetry.power_mw !== null ? `${telemetry.power_mw.toFixed(1)} mW` : '—'}
                </strong>
              </div>
            </div>

            {history.length >= 2 && (
              <svg
                className="telemetry-spark"
                viewBox="0 0 220 48"
                aria-label="Electrical Telemetry Trend"
              >
                <path
                  d={buildSparkPath(
                    history.map((s) => s.v),
                    220,
                    48,
                  )}
                  fill="none"
                  stroke="#38bdf8"
                  strokeWidth="1.6"
                />
                <path
                  d={buildSparkPath(
                    history.map((s) => s.ma),
                    220,
                    48,
                  )}
                  fill="none"
                  stroke="#f59e0b"
                  strokeWidth="1.6"
                />
              </svg>
            )}

            <div className="inline-row" style={{ marginTop: 6 }}>
              <button className="btn-sm" onClick={() => void recordSnapshot()}>
                Save to SQLite
              </button>
            </div>
            {recordMsg && <div className="hint-text">{recordMsg}</div>}
          </>
        )}

        <div className="inline-row" style={{ marginTop: 8 }}>
          <button className="btn-sm flex-grow" disabled={diagBusy} onClick={() => void runDiagnosis()}>
            {diagBusy ? 'Diagnosing...' : 'Run Circuit Diagnosis'}
          </button>
        </div>

        {diagFindings !== null && (
          <div style={{ marginTop: 6 }}>
            {diagFindings.length === 0 ? (
              <div className="hint-text">Diagnosis: 0 anomali ditemukan dari log &amp; telemetri saat ini.</div>
            ) : (
              <ul className="list-plain">
                {diagFindings.map((f, idx) => (
                  <li key={`${f.pattern_id}-${idx}`} className="diag-item">
                    <strong>
                      [{f.severity}] {f.pattern_id}
                    </strong>
                    <div>{f.probable_cause}</div>
                    <div className="hint-text">Fix: {f.recommended_action}</div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </section>

      {hazards.length > 0 && (
        <section className="card card-danger">
          <div className="section-title">Electrical Hazards</div>
          <ul className="list-plain">
            {hazards.map((h) => (
              <li key={h.id}>
                <strong>[{h.severity}]</strong> {h.message}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="card flex-grow">
        <div className="section-title">MCP Agent Activity Feed</div>
        {activities.length === 0 ? (
          <div className="empty-state">Menunggu panggilan MCP Tool dari agy / Claude Code / Codex...</div>
        ) : (
          <ul className="list-plain">
            {activities.map((a) => (
              <li key={a.id} className="activity-row">
                <span>{a.tool}</span>
                <span className={`pill pill-${a.status}`}>{a.status}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </aside>
  );
}
