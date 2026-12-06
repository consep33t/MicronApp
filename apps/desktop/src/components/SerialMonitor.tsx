import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import type { SerialLine } from '../types';

interface SerialMacro {
  id: number;
  name: string;
  payload: string;
  category: string;
  append_newline: boolean;
}

interface CrashDecodeResult {
  ok: boolean;
  detected?: boolean;
  error?: string;
  core?: number | null;
  exception?: string | null;
  severity?: string;
  summary?: string;
  actions?: string[];
  extra_notes?: string[];
  reset_code?: string | null;
  reset_reason?: string | null;
  reset_note?: string;
  registers?: { PC?: string | null; EXCVADDR?: string | null; A0?: string | null };
  backtrace_addresses?: string[];
  addr2line_status?: string;
  elf_path?: string | null;
  tool_used?: string | null;
  resolved_frames?: { address: string; function: string; location: string }[];
}

function formatTs(ts: number): string {
  const ms = ts > 1e12 ? ts : ts * 1000;
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  const frac = String(d.getMilliseconds()).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${frac}`;
}

function triggerDownload(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

const SAMPLE_ESP_CRASH = `rst:0x1 (POWERON_RST),boot:0x13 (SPI_FAST_FLASH_BOOT)
Guru Meditation Error: Core  1 panic'ed (LoadProhibited). Exception was unhandled.
Core  1 register dump:
PC      : 0x400d1428  PS      : 0x00060b30  A0      : 0x800d151c  A1      : 0x3ffb2240
EXCVADDR: 0x00000000  LBEG    : 0x40084691  LEND    : 0x4008469b  LCOUNT  : 0x00000000
Backtrace: 0x400d1425:0x3ffb2240 0x400d1519:0x3ffb2260 0x400d210a:0x3ffb2280`;

interface SerialPaneProps {
  lines: SerialLine[];
  pausedPort: string | null;
  port: string;
  availablePorts: string[];
  filterQuery: string;
  useRegex: boolean;
  showTimestamps: boolean;
  autoScroll: boolean;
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
  filterQuery,
  useRegex,
  showTimestamps,
  autoScroll,
  onPortChange,
  onSend,
  onClear,
  compact = false,
}: SerialPaneProps) {
  const [input, setInput] = useState('');
  const parentRef = useRef<HTMLDivElement | null>(null);

  const { filtered, regexError } = useMemo(() => {
    const portLines = port === 'ALL' ? lines : lines.filter((l) => l.port === port);
    const q = filterQuery.trim();
    if (!q) return { filtered: portLines, regexError: null as string | null };
    if (useRegex) {
      try {
        const re = new RegExp(q, 'i');
        return { filtered: portLines.filter((l) => re.test(l.line)), regexError: null };
      } catch (err) {
        return {
          filtered: portLines,
          regexError: err instanceof Error ? err.message : 'Invalid regex',
        };
      }
    }
    const low = q.toLowerCase();
    return {
      filtered: portLines.filter((l) => l.line.toLowerCase().includes(low)),
      regexError: null,
    };
  }, [filterQuery, lines, port, useRegex]);

  const rowVirtualizer = useVirtualizer({
    count: filtered.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 22,
    overscan: 15,
  });

  useEffect(() => {
    if (!autoScroll) return;
    const el = parentRef.current;
    if (el && filtered.length > 0) {
      el.scrollTop = el.scrollHeight;
    }
  }, [autoScroll, filtered.length]);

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
          <select className="select-input" value={port} onChange={(e) => onPortChange(e.target.value)}>
            <option value="ALL">All Ports</option>
            {availablePorts.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
          <span className="mono tabular-nums" style={{ fontSize: '11px', color: '#94a3b8' }}>
            {filtered.length} lines
          </span>
        </div>
      )}

      {regexError && (
        <div className="banner-warning" role="alert">
          Regex filter error: {regexError}
        </div>
      )}

      {isPaused && (
        <div className="banner-warning" role="status">
          PORT_PAUSED_FOR_FLASH: {pausedPort} dilepas sementara untuk upload firmware.
        </div>
      )}

      <div ref={parentRef} className="serial-log-viewport">
        {filtered.length === 0 ? (
          <div className="empty-state">
            {filterQuery.trim()
              ? `Tidak ada baris serial yang cocok dengan filter "${filterQuery}".`
              : `Belum ada output serial pada ${port}.`}
          </div>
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
                  {showTimestamps && <span className="serial-ts tabular-nums">{formatTs(item.ts)} </span>}
                  <span className="serial-ts">[{item.port}]</span> {item.line}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <form className="serial-input-row" onSubmit={handleSubmit}>
        <input
          className="text-input"
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={port === 'ALL' ? 'Pilih port spesifik untuk mengirim...' : `Kirim perintah ke ${port}...`}
          disabled={isPaused || port === 'ALL'}
        />
        <button className="btn-accent" type="submit" disabled={isPaused || port === 'ALL'}>
          Send
        </button>
        {!compact && (
          <button className="btn-sm" type="button" onClick={onClear}>
            Clear
          </button>
        )}
      </form>
    </div>
  );
}

interface SerialMonitorProps {
  apiBase: string;
  sessionToken: string;
  projectPath: string;
  activeEnv: string;
  lines: SerialLine[];
  pausedPort: string | null;
  activePort: string;
  availablePorts: string[];
  onSend: (port: string, payload: string) => void;
  onOpenAll: () => void;
  onClear: () => void;
}

export function SerialMonitor({
  apiBase,
  sessionToken,
  projectPath,
  activeEnv,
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
  const [filterQuery, setFilterQuery] = useState('');
  const [useRegex, setUseRegex] = useState(false);
  const [showTimestamps, setShowTimestamps] = useState(true);
  const [autoScroll, setAutoScroll] = useState(true);

  // Crash Decoder Drawer State
  const [crashOpen, setCrashOpen] = useState(false);
  const [crashInput, setCrashInput] = useState('');
  const [crashBusy, setCrashBusy] = useState(false);
  const [crashResult, setCrashResult] = useState<CrashDecodeResult | null>(null);

  // Quick-Send Serial Macros Deck (SQLite-persisted)
  const [macrosOpen, setMacrosOpen] = useState(false);
  const [macros, setMacros] = useState<SerialMacro[]>([]);
  const [newMacroName, setNewMacroName] = useState('');
  const [newMacroPayload, setNewMacroPayload] = useState('');

  const loadMacros = useCallback(async () => {
    if (!sessionToken) return;
    try {
      const res = await fetch(`${apiBase}/api/serial/macros`, {
        headers: { Authorization: `Bearer ${sessionToken}` },
      });
      if (res.ok) {
        const data = (await res.json()) as { ok: boolean; macros?: SerialMacro[] };
        if (data.ok && data.macros) setMacros(data.macros);
      }
    } catch {
      // ignore offline
    }
  }, [apiBase, sessionToken]);

  useEffect(() => {
    if (macrosOpen) {
      void loadMacros();
    }
  }, [loadMacros, macrosOpen]);

  const addMacro = async () => {
    if (!newMacroName.trim() || !newMacroPayload.trim()) return;
    const res = await fetch(`${apiBase}/api/serial/macros`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sessionToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: newMacroName.trim(),
        payload: newMacroPayload.trim(),
        category: 'custom',
        append_newline: true,
      }),
    });
    if (res.ok) {
      setNewMacroName('');
      setNewMacroPayload('');
      await loadMacros();
    }
  };

  const removeMacro = async (id: number) => {
    await fetch(`${apiBase}/api/serial/macros/delete`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sessionToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ id }),
    });
    await loadMacros();
  };

  const ports = availablePorts.length > 0 ? availablePorts : [activePort];

  const matchCount = useMemo(() => {
    const q = filterQuery.trim();
    if (!q) return lines.length;
    if (useRegex) {
      try {
        const re = new RegExp(q, 'i');
        return lines.filter((l) => re.test(l.line)).length;
      } catch {
        return lines.length;
      }
    }
    const low = q.toLowerCase();
    return lines.filter((l) => l.line.toLowerCase().includes(low)).length;
  }, [filterQuery, lines, useRegex]);

  const handleExportTxt = () => {
    const body = lines
      .map((l) => `${formatTs(l.ts)} [${l.port}] ${l.line}`)
      .join('\n');
    triggerDownload(`serial-${activePort}-${Date.now()}.log`, body, 'text/plain;charset=utf-8');
  };

  const handleExportCsv = () => {
    const esc = (s: string) => `"${s.replace(/"/g, '""')}"`;
    const rows = ['timestamp,port,encoding,line'];
    for (const l of lines) {
      rows.push(`${esc(formatTs(l.ts))},${esc(l.port)},${esc(l.encoding)},${esc(l.line)}`);
    }
    triggerDownload(`serial-${activePort}-${Date.now()}.csv`, rows.join('\n'), 'text/csv;charset=utf-8');
  };

  const openCrashDecoder = () => {
    if (!crashInput.trim() && lines.length > 0) {
      setCrashInput(lines.slice(-60).map((l) => l.line).join('\n'));
    }
    setCrashOpen(true);
  };

  const runDecodeCrash = async (rawOverride?: string) => {
    const payload = (rawOverride ?? crashInput).trim();
    if (!payload) return;
    setCrashBusy(true);
    try {
      const res = await fetch(`${apiBase}/api/debug/decode-crash`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${sessionToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          raw_log: payload,
          project_path: projectPath,
          env: activeEnv,
        }),
      });
      const data = (await res.json()) as CrashDecodeResult;
      setCrashResult(data);
    } catch (err) {
      setCrashResult({
        ok: false,
        error: err instanceof Error ? err.message : 'Request failed',
      });
    } finally {
      setCrashBusy(false);
    }
  };

  return (
    <div className="serial-pane">
      <div className="agent-toolbar" style={{ flexWrap: 'wrap', gap: 6 }}>
        <div className="btn-row" style={{ flexWrap: 'wrap', gap: 6 }}>
          <button
            type="button"
            className={!splitMode ? 'btn-sm tab-active' : 'btn-sm'}
            onClick={() => setSplitMode(false)}
          >
            Single
          </button>
          <button
            type="button"
            className={splitMode ? 'btn-sm tab-active' : 'btn-sm'}
            onClick={() => {
              setLeftPort(ports[0] ?? activePort);
              setRightPort(ports[1] ?? ports[0] ?? activePort);
              setSplitMode(true);
            }}
          >
            Dual-COM ({ports.length})
          </button>
          {ports.length >= 2 && (
            <button type="button" className="btn-sm" onClick={onOpenAll}>
              Open All
            </button>
          )}
          <input
            className="text-input"
            data-testid="serial-filter-input"
            style={{ width: 170, padding: '3px 8px', fontSize: 11.5 }}
            value={filterQuery}
            onChange={(e) => setFilterQuery(e.target.value)}
            placeholder="Filter logs..."
            aria-label="Filter serial output"
          />
          <button
            type="button"
            className={useRegex ? 'btn-sm tab-active' : 'btn-sm'}
            title="Toggle Regular Expression filter"
            onClick={() => setUseRegex((v) => !v)}
          >
            .*
          </button>
          {filterQuery.trim() && (
            <span className="badge-muted tabular-nums" data-testid="serial-match-count">
              {matchCount}/{lines.length}
            </span>
          )}
          <button
            type="button"
            className={showTimestamps ? 'btn-sm tab-active' : 'btn-sm'}
            title="Toggle Timestamps"
            onClick={() => setShowTimestamps((v) => !v)}
          >
            TS
          </button>
          <button
            type="button"
            className={autoScroll ? 'btn-sm tab-active' : 'btn-sm'}
            title="Toggle Auto-Scroll"
            onClick={() => setAutoScroll((v) => !v)}
          >
            {autoScroll ? 'Scroll: ON' : 'Scroll: PAUSED'}
          </button>
        </div>
        <div className="btn-row" style={{ gap: 6 }}>
          <button
            type="button"
            className={macrosOpen ? 'btn-sm tab-active' : 'btn-sm'}
            data-testid="serial-macros-toggle"
            onClick={() => setMacrosOpen((v) => !v)}
          >
            Macros
          </button>
          <button
            type="button"
            className="btn-sm"
            data-testid="serial-export-log"
            onClick={handleExportTxt}
            disabled={lines.length === 0}
          >
            Export .log
          </button>
          <button
            type="button"
            className="btn-sm"
            data-testid="serial-export-csv"
            onClick={handleExportCsv}
            disabled={lines.length === 0}
          >
            Export .csv
          </button>
          <button
            type="button"
            className="btn-accent"
            data-testid="serial-decode-crash-btn"
            onClick={openCrashDecoder}
          >
            Decode Crash
          </button>
          <button type="button" className="btn-sm" onClick={onClear}>
            Clear
          </button>
        </div>
      </div>

      {macrosOpen && (
        <div
          data-testid="serial-macros-deck"
          style={{
            padding: '6px 10px',
            background: '#0b1220',
            borderBottom: '1px solid #1e293b',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <div className="inline-row" style={{ flexWrap: 'wrap', gap: 6 }}>
            {macros.map((m) => (
              <div key={m.id} className="inline-row" style={{ gap: 2 }}>
                <button
                  type="button"
                  className="btn-sm mono"
                  title={`Send "${m.payload}" to ${activePort}`}
                  disabled={pausedPort === activePort}
                  onClick={() => onSend(activePort, m.payload)}
                >
                  ▶ {m.name}
                </button>
                <button
                  type="button"
                  className="btn-sm"
                  style={{ padding: '2px 5px', opacity: 0.7 }}
                  title={`Delete macro ${m.name}`}
                  onClick={() => void removeMacro(m.id)}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
          <div className="inline-row" style={{ gap: 6, flexWrap: 'wrap' }}>
            <input
              className="text-input"
              data-testid="macro-name-input"
              style={{ width: 135, padding: '3px 7px', fontSize: 11.5 }}
              placeholder="Macro label..."
              value={newMacroName}
              onChange={(e) => setNewMacroName(e.target.value)}
            />
            <input
              className="text-input mono flex-grow"
              data-testid="macro-payload-input"
              style={{ padding: '3px 7px', fontSize: 11.5 }}
              placeholder="Command payload (e.g. AT+CWJAP? or ML:V1=128)..."
              value={newMacroPayload}
              onChange={(e) => setNewMacroPayload(e.target.value)}
            />
            <button
              type="button"
              className="btn-accent"
              data-testid="macro-add-btn"
              onClick={() => void addMacro()}
              disabled={!newMacroName.trim() || !newMacroPayload.trim()}
            >
              + Save Macro
            </button>
          </div>
        </div>
      )}

      {!splitMode ? (
        <SingleSerialPane
          lines={lines}
          pausedPort={pausedPort}
          port={activePort}
          availablePorts={ports}
          filterQuery={filterQuery}
          useRegex={useRegex}
          showTimestamps={showTimestamps}
          autoScroll={autoScroll}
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
            filterQuery={filterQuery}
            useRegex={useRegex}
            showTimestamps={showTimestamps}
            autoScroll={autoScroll}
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
            filterQuery={filterQuery}
            useRegex={useRegex}
            showTimestamps={showTimestamps}
            autoScroll={autoScroll}
            onPortChange={setRightPort}
            onSend={onSend}
            onClear={onClear}
            compact
          />
        </div>
      )}

      {crashOpen && (
        <div
          className="cmd-palette-backdrop"
          style={{ paddingTop: 40 }}
          role="dialog"
          aria-label="ESP32 Crash and Backtrace Decoder"
          data-testid="crash-decoder-modal"
          onClick={() => setCrashOpen(false)}
        >
          <div
            className="cmd-palette-box"
            style={{ width: 'min(760px, 94vw)', maxHeight: '86vh', overflowY: 'auto' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="wb-section-title" style={{ marginBottom: 8 }}>
              <strong>ESP32 Crash &amp; Backtrace Decoder</strong>
              <button type="button" className="btn-sm" onClick={() => setCrashOpen(false)}>
                Close
              </button>
            </div>
            <div className="hint-text" style={{ marginBottom: 8 }}>
              Paste serial panic output (<code>Guru Meditation Error</code>, <code>rst:0x...</code>, or{' '}
              <code>Backtrace:</code>). Resolves ELF symbols via <code>addr2line</code> when{' '}
              <code>.pio/build/{activeEnv}/firmware.elf</code> exists in <code>{projectPath}</code>.
            </div>
            <textarea
              className="text-input mono"
              data-testid="crash-log-textarea"
              rows={6}
              style={{
                width: '100%',
                height: 'auto',
                minHeight: 118,
                padding: '8px 10px',
                fontSize: 12,
                lineHeight: 1.45,
                resize: 'vertical',
              }}
              value={crashInput}
              onChange={(e) => setCrashInput(e.target.value)}
              placeholder="Paste ESP32 Guru Meditation Error / Backtrace here..."
            />
            <div className="inline-row" style={{ marginTop: 8, marginBottom: 10 }}>
              <button
                type="button"
                className="btn-accent"
                data-testid="crash-decode-submit"
                disabled={crashBusy || !crashInput.trim()}
                onClick={() => void runDecodeCrash()}
              >
                {crashBusy ? 'Decoding...' : 'Analyze & Decode Backtrace'}
              </button>
              <button
                type="button"
                className="btn-sm"
                data-testid="crash-load-sample"
                onClick={() => {
                  setCrashInput(SAMPLE_ESP_CRASH);
                  void runDecodeCrash(SAMPLE_ESP_CRASH);
                }}
              >
                Load Sample Panic
              </button>
              <button
                type="button"
                className="btn-sm"
                onClick={() => {
                  setCrashInput('');
                  setCrashResult(null);
                }}
              >
                Clear
              </button>
            </div>

            {crashResult && (
              <div className="wb-section" data-testid="crash-decode-result">
                {!crashResult.ok ? (
                  <div className="diag-item">{crashResult.error ?? 'Decode failed'}</div>
                ) : (
                  <div className="stack-col" style={{ gap: 8 }}>
                    <div className="inline-row" style={{ flexWrap: 'wrap' }}>
                      <span
                        className={
                          crashResult.severity === 'critical'
                            ? 'badge-danger'
                            : crashResult.severity === 'warning'
                              ? 'badge-warn'
                              : 'badge-muted'
                        }
                      >
                        {crashResult.exception ?? 'UNKNOWN_EVENT'}
                      </span>
                      {crashResult.core !== null && crashResult.core !== undefined && (
                        <span className="badge-muted tabular-nums">Core {crashResult.core}</span>
                      )}
                      {crashResult.reset_reason && (
                        <span className="badge-warn mono">
                          {crashResult.reset_code} ({crashResult.reset_reason})
                        </span>
                      )}
                      <span className="badge-muted mono">
                        addr2line: {crashResult.addr2line_status ?? 'N/A'}
                      </span>
                    </div>

                    <div style={{ fontSize: 13 }}>{crashResult.summary}</div>
                    {crashResult.reset_note && (
                      <div className="hint-text">Reset Reason: {crashResult.reset_note}</div>
                    )}

                    {(crashResult.registers?.PC || crashResult.registers?.EXCVADDR) && (
                      <div className="inline-row mono tabular-nums" style={{ fontSize: 12, gap: 12 }}>
                        {crashResult.registers.PC && <span>PC: {crashResult.registers.PC}</span>}
                        {crashResult.registers.EXCVADDR && (
                          <span>EXCVADDR: {crashResult.registers.EXCVADDR}</span>
                        )}
                        {crashResult.registers.A0 && <span>A0: {crashResult.registers.A0}</span>}
                      </div>
                    )}

                    {(crashResult.extra_notes ?? []).map((n, i) => (
                      <div key={i} className="diag-item">
                        {n}
                      </div>
                    ))}

                    {(crashResult.actions ?? []).length > 0 && (
                      <div>
                        <strong style={{ fontSize: 12 }}>Recommended Fix Steps</strong>
                        <ul style={{ margin: '4px 0 0 18px', padding: 0, fontSize: 12, lineHeight: 1.55 }}>
                          {(crashResult.actions ?? []).map((act, i) => (
                            <li key={i}>{act}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {(crashResult.resolved_frames ?? []).length > 0 ? (
                      <div className="data-table-wrap">
                        <table className="data-table">
                          <thead>
                            <tr>
                              <th>Address</th>
                              <th>Function</th>
                              <th>Source Location</th>
                            </tr>
                          </thead>
                          <tbody>
                            {(crashResult.resolved_frames ?? []).map((f, i) => (
                              <tr key={i}>
                                <td className="mono">{f.address}</td>
                                <td className="mono">{f.function}</td>
                                <td className="mono">{f.location}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : (crashResult.backtrace_addresses ?? []).length > 0 ? (
                      <div className="hint-text mono">
                        Backtrace PCs ({crashResult.backtrace_addresses?.length}):{' '}
                        {crashResult.backtrace_addresses?.join(', ')}
                        {crashResult.addr2line_status === 'ELF_NOT_FOUND' &&
                          ' — Compile project first to generate firmware.elf for exact file:line symbols.'}
                      </div>
                    ) : null}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
