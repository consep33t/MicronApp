import { useMemo } from 'react';
import type { SerialLine } from '../types';

interface SerialPlotterProps {
  lines: SerialLine[];
}

const METRIC_RE = /\b([a-zA-Z_][a-zA-Z0-9_]*)=([-+]?\d+(?:\.\d+)?)\b/g;
const IGNORED_KEYS = new Set(['uptime_ms', 'boot', 'rev', 'cores', 'cpu_mhz', 'flash_mb']);
const COLORS = ['#38bdf8', '#34d399', '#f59e0b', '#f472b6'];

export function SerialPlotter({ lines }: SerialPlotterProps) {
  const series = useMemo(() => {
    const map = new Map<string, number[]>();
    const recent = lines.slice(-120);
    for (const item of recent) {
      for (const m of item.line.matchAll(METRIC_RE)) {
        const key = m[1];
        if (IGNORED_KEYS.has(key)) continue;
        const val = Number(m[2]);
        if (!Number.isFinite(val)) continue;
        const arr = map.get(key) ?? [];
        arr.push(val);
        if (arr.length > 60) arr.shift();
        map.set(key, arr);
      }
    }
    return Array.from(map.entries()).slice(0, 4);
  }, [lines]);

  if (series.length === 0) {
    return (
      <div className="empty-state" style={{ padding: '12px' }}>
        Serial Plotter aktif — kirim data numerik seperti <code>adc1_mv=142</code> dari ESP32 untuk melihat grafik real-time.
      </div>
    );
  }

  return (
    <div className="plotter-wrap">
      <div className="plotter-legend">
        {series.map(([key, vals], idx) => (
          <span key={key} style={{ color: COLORS[idx % COLORS.length] }}>
            ● {key}: {vals[vals.length - 1]}
          </span>
        ))}
      </div>
      <div className="plotter-charts">
        {series.map(([key, vals], idx) => {
          const min = Math.min(...vals);
          const max = Math.max(...vals);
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
              <div className="plotter-label mono">
                {key} (min {min} / max {max})
              </div>
              <svg viewBox="0 0 280 60" className="plotter-svg">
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
  );
}
