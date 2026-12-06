interface AllocationItem {
  component_id: string;
  protocol: string;
  sda?: string;
  scl?: string;
  pins?: string[];
  i2c_address?: string;
}

interface WiringCanvasSvgProps {
  boardId: string;
  allocations: AllocationItem[];
  hasHazard: boolean;
}

const WIRE_COLORS = ['#10b981', '#38bdf8', '#a78bfa', '#f59e0b'];

export function WiringCanvasSvg({ boardId, allocations, hasHazard }: WiringCanvasSvgProps) {
  if (allocations.length === 0) return null;

  const rowH = 38;
  const svgH = Math.max(allocations.length * rowH + 34, 96);

  return (
    <div className="pinout-svg-wrap">
      <svg
        viewBox={`0 0 240 ${svgH}`}
        className="board-svg"
        role="img"
        aria-label={`Interactive Wiring Canvas for ${boardId}`}
      >
        {/* MCU Box (Left) */}
        <rect x="6" y="10" width="76" height={svgH - 20} rx="5" fill="#1e293b" stroke="#38bdf8" strokeWidth="1.2" />
        <text x="44" y="24" textAnchor="middle" fill="#e2e8f0" fontSize="7.5" fontFamily="monospace" fontWeight="700">
          {boardId.slice(0, 11)}
        </text>

        {allocations.map((alloc, idx) => {
          const y = 36 + idx * rowH;
          const pinLabel = alloc.sda
            ? `${alloc.sda}/${alloc.scl}`
            : (alloc.pins ?? []).join('/');
          const isHazardWire = hasHazard && alloc.component_id === 'hc-sr04';
          const wireColor = isHazardWire ? '#ef4444' : WIRE_COLORS[idx % WIRE_COLORS.length];

          return (
            <g key={alloc.component_id}>
              {/* MCU Pin Dot */}
              <circle cx="82" cy={y} r="3.2" fill={wireColor} />
              <text x="77" y={y + 2.5} textAnchor="end" fill="#93c5fd" fontSize="6.5" fontFamily="monospace">
                {pinLabel.slice(0, 11)}
              </text>

              {/* Wire Path */}
              <path
                d={`M 85 ${y} C 112 ${y}, 126 ${y}, 152 ${y}`}
                fill="none"
                stroke={wireColor}
                strokeWidth="2"
                strokeDasharray={isHazardWire ? '4 2' : undefined}
              />

              {/* Component Box (Right) */}
              <rect
                x="154"
                y={y - 13}
                width="80"
                height="26"
                rx="4"
                fill="#0f172a"
                stroke={wireColor}
                strokeWidth="1.2"
              />
              <text x="194" y={y - 2} textAnchor="middle" fill="#f8fafc" fontSize="7.5" fontFamily="monospace" fontWeight="700">
                {alloc.component_id}
              </text>
              <text x="194" y={y + 8} textAnchor="middle" fill="#94a3b8" fontSize="6.5" fontFamily="monospace">
                {alloc.i2c_address ? `I2C ${alloc.i2c_address}` : alloc.protocol.slice(0, 12)}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
