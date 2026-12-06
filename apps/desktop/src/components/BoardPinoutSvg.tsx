import { useState } from 'react';
import type { BoardPinMeta } from '../types';

interface BoardPinoutSvgProps {
  boardName: string;
  pins: Record<string, BoardPinMeta>;
}

function pinColor(meta: BoardPinMeta): string {
  if (meta.input_only) return '#ef4444';
  if (meta.strapping) return '#f59e0b';
  if (meta.power_rail) return '#3b82f6';
  if (meta.safe_general_use) return '#10b981';
  return '#64748b';
}

function pinBadge(meta: BoardPinMeta): string {
  if (meta.input_only) return 'INPUT-ONLY';
  if (meta.strapping) return 'STRAPPING';
  if (meta.power_rail) return 'POWER';
  if (meta.safe_general_use) return 'SAFE GPIO';
  return 'SYSTEM';
}

export function BoardPinoutSvg({ boardName, pins }: BoardPinoutSvgProps) {
  const entries = Object.entries(pins);
  const [selectedPin, setSelectedPin] = useState<string | null>(null);

  if (entries.length === 0) {
    return <div className="empty-state">Memuat pinout board dari Knowledge Base...</div>;
  }

  const half = Math.ceil(entries.length / 2);
  const leftPins = entries.slice(0, half);
  const rightPins = entries.slice(half);
  const rowHeight = 18;
  const svgHeight = Math.max(half * rowHeight + 48, 160);

  const activeName = selectedPin && pins[selectedPin] ? selectedPin : entries[0][0];
  const activeMeta = pins[activeName];

  return (
    <div className="pinout-svg-wrap">
      <div className="pinout-legend">
        <span><i style={{ background: '#10b981' }} />SAFE</span>
        <span><i style={{ background: '#f59e0b' }} />STRAP</span>
        <span><i style={{ background: '#ef4444' }} />IN-ONLY</span>
        <span><i style={{ background: '#3b82f6' }} />PWR</span>
      </div>

      <svg
        viewBox={`0 0 240 ${svgHeight}`}
        className="board-svg"
        role="img"
        aria-label={`Interactive Pinout Diagram for ${boardName}`}
      >
        {/* USB Connector */}
        <rect x="98" y="4" width="44" height="14" rx="2" fill="#94a3b8" />
        {/* PCB Body */}
        <rect x="64" y="16" width="112" height={svgHeight - 24} rx="6" fill="#0f172a" stroke="#334155" strokeWidth="1.5" />
        {/* MCU Package */}
        <rect x="86" y="40" width="68" height="54" rx="3" fill="#1e293b" stroke="#475569" />
        <text x="120" y="64" textAnchor="middle" fill="#cbd5e1" fontSize="8" fontFamily="monospace">
          {boardName.slice(0, 14)}
        </text>
        <text x="120" y="76" textAnchor="middle" fill="#64748b" fontSize="7" fontFamily="monospace">
          {entries.length} PINS
        </text>

        {/* Left Header Pins */}
        {leftPins.map(([name, meta], idx) => {
          const y = 30 + idx * rowHeight;
          const color = pinColor(meta);
          const isSelected = name === activeName;
          return (
            <g
              key={name}
              onClick={() => setSelectedPin(name)}
              style={{ cursor: 'pointer' }}
            >
              <circle
                cx="74"
                cy={y}
                r={isSelected ? 5.5 : 4}
                fill={color}
                stroke={isSelected ? '#ffffff' : '#020617'}
                strokeWidth={isSelected ? 1.5 : 1}
              />
              <text
                x="60"
                y={y + 3}
                textAnchor="end"
                fill={isSelected ? '#ffffff' : '#cbd5e1'}
                fontSize="8.5"
                fontFamily="monospace"
                fontWeight={isSelected ? '700' : '400'}
              >
                {name}
              </text>
            </g>
          );
        })}

        {/* Right Header Pins */}
        {rightPins.map(([name, meta], idx) => {
          const y = 30 + idx * rowHeight;
          const color = pinColor(meta);
          const isSelected = name === activeName;
          return (
            <g
              key={name}
              onClick={() => setSelectedPin(name)}
              style={{ cursor: 'pointer' }}
            >
              <circle
                cx="166"
                cy={y}
                r={isSelected ? 5.5 : 4}
                fill={color}
                stroke={isSelected ? '#ffffff' : '#020617'}
                strokeWidth={isSelected ? 1.5 : 1}
              />
              <text
                x="180"
                y={y + 3}
                textAnchor="start"
                fill={isSelected ? '#ffffff' : '#cbd5e1'}
                fontSize="8.5"
                fontFamily="monospace"
                fontWeight={isSelected ? '700' : '400'}
              >
                {name}
              </text>
            </g>
          );
        })}
      </svg>

      {activeMeta && (
        <div className="pin-detail-box mono">
          <div className="pin-detail-head">
            <strong>{activeName}</strong>
            <span className="pill" style={{ background: pinColor(activeMeta), color: '#020617', fontWeight: 700 }}>
              {pinBadge(activeMeta)}
            </span>
          </div>
          <div className="lib-desc">Functions: {activeMeta.functions.join(', ')}</div>
          {activeMeta.note && <div className="status-note">{activeMeta.note}</div>}
        </div>
      )}
    </div>
  );
}
