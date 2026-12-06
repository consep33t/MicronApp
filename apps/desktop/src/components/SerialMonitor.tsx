import { useEffect, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import type { SerialLine } from '../types';

interface SerialPaneProps {
  lines: SerialLine[];
  pausedPort: string | null;
  port: string;
  availablePorts: string[];
  onPortChange?: (nextPort: string) => void;
  onSend: (port: string, payload: string) => void;
  onClear: () => void;
  compact?: boolean;
}

function SingleSerialPane({
  lines,
  pausedPort,
  port,
  availablePorts,
  onPortChange,
  onSend,
  onClear,
  compact = false,
}: SerialPaneProps) {
  const [input, setInput] = useState('');
  const parentRef = useRef<HTMLDivElement | null>(null);

  const filtered = useMemo(
    () => (port === 'ALL' ? lines : lines.filter((l) => l.port === port)),
    [lines, port],
  );

  const rowVirtualizer = useVirtualizer({
    count: filtered.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 22,
    overscan: 15,
  });

  useEffect(() => {
    const el = parentRef.current;
    if (el && filtered.length > 0) {
      el.scrollTop = el.scrollHeight;
    }
  }, [filtered.length]);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!input.trim() || port === 'ALL') return;
    onSend(port, input);
    setInput('');
  }

  const isPaused = pausedPort !== null && (pausedPort === port || port === 'ALL');

  return (
    <div className={`serial-pane ${compact ? 'serial-pane-split' : ''}`}>
      {onPortChange && (
        <div className="serial-pane-header">
          <select value={port} onChange={(e) => onPortChange(e.target.value)}>
            <option value="ALL">All Ports</option>
            {availablePorts.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
          <span className="mono" style={{ fontSize: '11px', color: '#94a3b8' }}>
            {filtered.length} lines
          </span>
        </div>
      )}

      {isPaused && (
        <div className="banner-warning" role="status">
          PORT_PAUSED_FOR_FLASH: {pausedPort} dilepas sementara untuk upload firmware.
        </div>
      )}

      <div ref={parentRef} className="serial-log-viewport">
        {filtered.length === 0 ? (
          <div className="empty-state">Belum ada output serial pada {port}.</div>
        ) : (
          <div style={{ height: `${rowVirtualizer.getTotalSize()}px`, position: 'relative', width: '100%' }}>
            {rowVirtualizer.getVirtualItems().map((vRow) => {
              const item = filtered[vRow.index];
              return (
                <div
                  key={item.id}
                  className="serial-line"
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    width: '100%',
                    transform: `translateY(${vRow.start}px)`,
                  }}
                >
                  <span className="serial-ts">[{item.port}]</span> {item.line}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <form className="serial-input-row" onSubmit={handleSubmit}>
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={port === 'ALL' ? 'Pilih port spesifik untuk mengirim...' : `Kirim perintah ke ${port}...`}
          disabled={isPaused || port === 'ALL'}
        />
        <button type="submit" disabled={isPaused || port === 'ALL'}>
          Send
        </button>
        {!compact && (
          <button type="button" onClick={onClear}>
            Clear
          </button>
        )}
      </form>
    </div>
  );
}

interface SerialMonitorProps {
  lines: SerialLine[];
  pausedPort: string | null;
  activePort: string;
  availablePorts: string[];
  onSend: (port: string, payload: string) => void;
  onOpenAll: () => void;
  onClear: () => void;
}

export function SerialMonitor({
  lines,
  pausedPort,
  activePort,
  availablePorts,
  onSend,
  onOpenAll,
  onClear,
}: SerialMonitorProps) {
  const [splitMode, setSplitMode] = useState(false);
  const [leftPort, setLeftPort] = useState(activePort);
  const [rightPort, setRightPort] = useState(
    availablePorts.find((p) => p !== activePort) ?? availablePorts[1] ?? 'COM4',
  );

  const ports = availablePorts.length > 0 ? availablePorts : [activePort];

  return (
    <div className="serial-pane">
      <div className="agent-toolbar">
        <div className="btn-row">
          <button
            type="button"
            className={!splitMode ? 'tab-active' : ''}
            onClick={() => setSplitMode(false)}
          >
            Single View
          </button>
          <button
            type="button"
            className={splitMode ? 'tab-active' : ''}
            onClick={() => {
              setLeftPort(ports[0] ?? activePort);
              setRightPort(ports[1] ?? ports[0] ?? activePort);
              setSplitMode(true);
            }}
          >
            Split Dual-COM ({ports.length})
          </button>
          {ports.length >= 2 && (
            <button type="button" onClick={onOpenAll}>
              Open All Ports
            </button>
          )}
        </div>
        <button type="button" onClick={onClear}>
          Clear Logs
        </button>
      </div>

      {!splitMode ? (
        <SingleSerialPane
          lines={lines}
          pausedPort={pausedPort}
          port={activePort}
          availablePorts={ports}
          onSend={onSend}
          onClear={onClear}
        />
      ) : (
        <div className="split-serial-grid">
          <SingleSerialPane
            lines={lines}
            pausedPort={pausedPort}
            port={leftPort}
            availablePorts={ports}
            onPortChange={setLeftPort}
            onSend={onSend}
            onClear={onClear}
            compact
          />
          <SingleSerialPane
            lines={lines}
            pausedPort={pausedPort}
            port={rightPort}
            availablePorts={ports}
            onPortChange={setRightPort}
            onSend={onSend}
            onClear={onClear}
            compact
          />
        </div>
      )}
    </div>
  );
}
