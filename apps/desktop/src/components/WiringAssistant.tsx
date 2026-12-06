import { useState } from 'react';
import { WiringCanvasSvg } from './WiringCanvasSvg';

interface WiringAssistantProps {
  apiBase: string;
  kbBoards: string[];
  kbComponents: string[];
  authHeaders: () => HeadersInit;
}

interface WiringValidation {
  valid: boolean;
  hazards: string[];
  warnings: string[];
  total_estimated_ma: number;
}

interface PinAllocation {
  component_id: string;
  protocol: string;
  sda?: string;
  scl?: string;
  pins?: string[];
  i2c_address?: string;
}

export function WiringAssistant({
  apiBase,
  kbBoards,
  kbComponents,
  authHeaders,
}: WiringAssistantProps) {
  const [boardId, setBoardId] = useState(
    kbBoards.includes('esp32-devkit-v1') ? 'esp32-devkit-v1' : (kbBoards[0] ?? 'esp32-devkit-v1'),
  );
  const [selected, setSelected] = useState<string[]>(['bme280', 'hc-sr04']);
  const [allocations, setAllocations] = useState<PinAllocation[]>([]);
  const [notes, setNotes] = useState<string[]>([]);
  const [validation, setValidation] = useState<WiringValidation | null>(null);

  function toggleComp(id: string) {
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  async function handleRecommend() {
    const res = await fetch(`${apiBase}/api/wiring/recommend`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ board_id: boardId, component_ids: selected }),
    });
    if (res.ok) {
      const data = (await res.json()) as { ok: boolean; allocations: PinAllocation[]; notes: string[] };
      if (data.ok) {
        setAllocations(data.allocations);
        setNotes(data.notes);
      }
    }
  }

  async function handleValidateHazardDemo() {
    const connections = selected.map((cid, idx) => ({
      pin: idx === 0 ? 'GPIO21' : 'GPIO4',
      component_id: cid,
      signal_voltage_v: cid === 'hc-sr04' ? 5.0 : 3.3,
    }));
    const res = await fetch(`${apiBase}/api/wiring/validate`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ board_id: boardId, connections, wifi_enabled: true }),
    });
    if (res.ok) {
      setValidation((await res.json()) as WiringValidation);
    }
  }

  return (
    <div className="control-stack">
      <section className="card">
        <div className="section-title">Wiring Guardrail & Pin Allocator</div>
        <div className="control-stack">
          <select value={boardId} onChange={(e) => setBoardId(e.target.value)}>
            {kbBoards.map((b) => (
              <option key={b} value={b}>
                {b}
              </option>
            ))}
          </select>
          <div className="comp-grid">
            {kbComponents.map((c) => (
              <label key={c} className="check-row">
                <input
                  type="checkbox"
                  checked={selected.includes(c)}
                  onChange={() => toggleComp(c)}
                />
                <span>{c}</span>
              </label>
            ))}
          </div>
          <div className="btn-row">
            <button type="button" onClick={() => void handleRecommend()}>
              Recommend Pins
            </button>
            <button type="button" onClick={() => void handleValidateHazardDemo()}>
              Validate Safety
            </button>
          </div>
        </div>
      </section>

      {allocations.length > 0 && (
        <section className="card">
          <div className="section-title">Interactive Wiring Canvas</div>
          <WiringCanvasSvg
            boardId={boardId}
            allocations={allocations}
            hasHazard={Boolean(validation && !validation.valid)}
          />
          <div className="pinout-list mono" style={{ marginTop: '6px' }}>
            {allocations.map((a) => (
              <div key={a.component_id} className="lib-item">
                <strong>{a.component_id}</strong> ({a.protocol})
                <div className="lib-desc">
                  {a.sda ? `SDA=${a.sda}, SCL=${a.scl} (${a.i2c_address ?? 'I2C'})` : `Pins: ${(a.pins ?? []).join(', ')}`}
                </div>
              </div>
            ))}
            {notes.map((n, i) => (
              <div key={i} className="status-note">
                {n}
              </div>
            ))}
          </div>
        </section>
      )}

      {validation && (
        <section className={`card ${validation.valid ? '' : 'card-danger'}`}>
          <div className="section-title">
            Safety Result: {validation.valid ? 'SAFE' : 'HAZARD DETECTED'} ({validation.total_estimated_ma} mA)
          </div>
          <ul className="list-plain">
            {validation.hazards.map((h, i) => (
              <li key={`h-${i}`}>{h}</li>
            ))}
            {validation.warnings.map((w, i) => (
              <li key={`w-${i}`}>{w}</li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
