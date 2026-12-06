import type { AgentActivity, HazardAlert, TelemetrySnapshot } from '../types';

interface TelemetryPanelProps {
  telemetry: TelemetrySnapshot;
  hazards: HazardAlert[];
  activities: AgentActivity[];
}

export function TelemetryPanel({ telemetry, hazards, activities }: TelemetryPanelProps) {
  const isLive = telemetry.status === 'OK';

  return (
    <aside className="panel-right">
      <section className="card">
        <div className="section-title">Electrical Telemetry</div>
        {!isLive ? (
          <div className="status-badge-offline" role="status">
            {telemetry.status}
          </div>
        ) : (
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
