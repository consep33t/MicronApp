import { useMemo, useState } from 'react';
import type { SerialLine } from '../types';

interface SerialPlotterProps {
  lines: SerialLine[];
}

const METRIC_RE = /\b([a-zA-Z_][a-zA-Z0-9_]*)\s*[:=]\s*([-+]?\d+(?:\.\d+)?)\b/g;
const IGNORED_KEYS = new Set(['uptime_ms', 'boot', 'rev', 'cores', 'cpu_mhz', 'flash_mb', 'ts', 'v']);
const COLORS = ['#38bdf8', '#34d399', '#f59e0b', '#f472b6', '#a78bfa', '#fb7185'];

function extractMetricsFromLine(line: string): [string, number][] {
  const out: [string, number][] = [];
  const trimmed = line.trim();
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;
      if (obj.ml === 'vpin' && typeof obj.val === 'number' && Number.isFinite(obj.val)) {
        if (typeof obj.pin === 'string' && obj.pin) {
          out.push([obj.pin, obj.val]);
          return out;
        }
        if (typeof obj.v === 'number') {
          out.push([`V${obj.v}`, obj.val]);
          return out;
        }
      }
      for (const [k, v] of Object.entries(obj)) {
        if (IGNORED_KEYS.has(k)) continue;
        if (typeof v === 'number' && Number.isFinite(v)) {
          out.push([k, v]);
        }
      }
      if (out.length > 0) return out;
    } catch {
      // fall through to regex parser
    }
  }
  for (const m of trimmed.matchAll(METRIC_RE)) {
    const key = m[1];
    if (IGNORED_KEYS.has(key)) continue;
    const val = Number(m[2]);
    if (Number.isFinite(val)) out.push([key, val]);
  }
  return out;
}

export function SerialPlotter({ lines }: SerialPlotterProps) {
  const [paused, setPaused] = useState(false);
  const [windowSize, setWindowSize] = useState<number>(120);
  const [hiddenChannels, setHiddenChannels] = useState<Set<string>>(() => new Set());
  const [frozenLines, setFrozenLines] = useState<SerialLine[]>([]);

  const activeLines = paused ? frozenLines : lines;

  const series = useMemo(() => {
    const map = new Map<string, number[]>();
    const recent = activeLines.slice(-Math.max(windowSize * 2, 200));
    for (const item of recent) {
      for (const [key, val] of extractMetricsFromLine(item.line)) {
        const arr = map.get(key) ?? [];
        arr.push(val);
        if (arr.length > windowSize) arr.shift();
        map.set(key, arr);
      }
    }
    return Array.from(map.entries()).slice(0, 6);
  }, [activeLines, windowSize]);

  const togglePause = () => {
    if (!paused) {
      setFrozenLines(lines);
      setPaused(true);
    } else {
      setPaused(false);
    }
  };

  const toggleChannel = (key: string) => {
    setHiddenChannels((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const exportCsv = () => {
    if (series.length === 0) return;
    const maxLen = Math.max(...series.map(([, vals]) => vals.length));
    const header = ['sample', ...series.map(([k]) => k)].join(',');
    const rows = [header];
    for (let i = 0; i < maxLen; i++) {
      rows.push([String(i), ...series.map(([, vals]) => (i < vals.length ? String(vals[i]) : ''))].join(','));
    }
    const blob = new Blob([rows.join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `serial-plotter-${Date.now()}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="serial-pane" data-testid="serial-plotter-pane" style={{ overflowY: 'auto' }}>
      <div className="agent-toolbar" style={{ flexWrap: 'wrap', gap: 6 }}>
        <div className="btn-row" style={{ flexWrap: 'wrap', gap: 6 }}>
          <button
            type="button"
            className={paused ? 'btn-sm tab-active' : 'btn-sm'}
            data-testid="plotter-pause-btn"
            onClick={togglePause}
          >
            {paused ? 'Resume Plot' : 'Pause Plot'}
          </button>
          <select
            className="select-input"
            aria-label="Plotter Window Samples"
            style={{ width: 132 }}
            value={windowSize}
            onChange={(e) => setWindowSize(Number(e.target.value))}
          >
            <option value={50}>50 samples</option>
            <option value={120}>120 samples</option>
            <option value={300}>300 samples</option>
          </select>
          {series.map(([key, vals], idx) => {
            const hidden = hiddenChannels.has(key);
            return (
              <button
                key={key}
                type="button"
                className="btn-sm mono tabular-nums"
                onClick={() => toggleChannel(key)}
                style={{
                  opacity: hidden ? 0.4 : 1,
                  borderColor: COLORS[idx % COLORS.length],
                }}
              >
                <span style={{ color: COLORS[idx % COLORS.length] }}>●</span> {key}:{' '}
                {vals[vals.length - 1]?.toFixed(2)}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          className="btn-sm"
          data-testid="plotter-export-csv"
          onClick={exportCsv}
          disabled={series.length === 0}
        >
          Export Plot .csv
        </button>
      </div>

      {series.length === 0 ? (
        <div className="empty-state" style={{ padding: '14px' }}>
          Serial Plotter siap — kirim data <code>temp=28.4</code>, <code>adc:1024</code>, JSON{' '}
          <code>{`{"bus_v":5.01}`}</code>, atau paket MicronLink <code>{`{"ml":"vpin","v":0,"val":42}`}</code>{' '}
          untuk grafik &amp; statistik Min/Avg/Max real-time.
        </div>
      ) : (
        <div className="plotter-wrap" style={{ padding: '8px 10px' }}>
          <div className="plotter-charts">
            {series
              .filter(([key]) => !hiddenChannels.has(key))
              .map(([key, vals], idx) => {
                const min = Math.min(...vals);
                const max = Math.max(...vals);
                const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
                const last = vals[vals.length - 1];
                const span = max - min || 1;
                const pts = vals
                  .map((v, i) => {
                    const x = vals.length > 1 ? (i / (vals.length - 1)) * 280 : 140;
                    const y = 55 - ((v - min) / span) * 45;
                    return `${x.toFixed(1)},${y.toFixed(1)}`;
                  })
                  .join(' ');
                return (
                  <div key={key} className="plotter-card">
                    <div className="plotter-label mono tabular-nums">
                      <strong>{key}</strong> | last {last.toFixed(2)} | min {min.toFixed(2)} | avg {avg.toFixed(2)} | max{' '}
                      {max.toFixed(2)}
                    </div>
                    <svg viewBox="0 0 280 60" className="plotter-svg">
                      <line x1="0" y1="10" x2="280" y2="10" stroke="#1e293b" strokeDasharray="3 3" />
                      <line x1="0" y1="32.5" x2="280" y2="32.5" stroke="#1e293b" strokeDasharray="3 3" />
                      <line x1="0" y1="55" x2="280" y2="55" stroke="#1e293b" strokeDasharray="3 3" />
                      <polyline
                        fill="none"
                        stroke={COLORS[idx % COLORS.length]}
                        strokeWidth="2"
                        points={pts}
                      />
                    </svg>
                  </div>
                );
              })}
          </div>
        </div>
      )}
    </div>
  );
}
