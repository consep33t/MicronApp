import { useCallback, useEffect, useState } from 'react';

interface PartitionEntry {
  name: string;
  type: string;
  subtype: string;
  offset: number;
  offset_hex: string;
  size: number;
  size_hex: string;
  size_kb: number;
  end_hex: string;
  pct_of_flash: number;
  flags: string;
}

interface PartitionValidation {
  ok: boolean;
  valid: boolean;
  flash_size_mb: number;
  flash_bytes: number;
  reserved_boot_bytes: number;
  total_used_bytes: number;
  free_bytes: number;
  partitions: PartitionEntry[];
  errors: string[];
  warnings: string[];
}

interface ElfSection {
  name: string;
  size_bytes: number;
  size_kb: number;
  addr_hex: string;
  region: string;
}

interface ElfSymbol {
  symbol: string;
  type: string;
  region: string;
  size_bytes: number;
  size_kb: number;
}

interface MemoryMapResponse {
  ok: boolean;
  error?: string;
  elf_status?: 'OK' | 'ELF_NOT_FOUND' | 'TOOL_NOT_FOUND';
  elf_path?: string | null;
  tool_used?: string | null;
  summary?: {
    flash_bytes: number;
    flash_kb: number;
    app_partition_bytes: number;
    flash_pct: number;
    ram_bytes: number;
    ram_kb: number;
  } | null;
  sections?: ElfSection[];
  top_symbols?: ElfSymbol[];
  partition_source?: string;
  partition_csv?: string;
  partitions?: PartitionValidation;
}

const PART_COLORS: Record<string, string> = {
  app: '#2563eb',
  nvs: '#059669',
  ota: '#7c3aed',
  spiffs: '#d97706',
  littlefs: '#d97706',
  fat: '#ea580c',
  coredump: '#dc2626',
};

function colorForPartition(p: PartitionEntry): string {
  if (p.type.toLowerCase() === 'app') return PART_COLORS.app;
  return PART_COLORS[p.subtype.toLowerCase()] ?? '#475569';
}

interface MemoryPartitionStudioProps {
  apiBase: string;
  sessionToken: string;
  projectPath: string;
  activeEnv: string;
  onFilesUpdated: () => void;
}

export function MemoryPartitionStudio({
  apiBase,
  sessionToken,
  projectPath,
  activeEnv,
  onFilesUpdated,
}: MemoryPartitionStudioProps) {
  const [flashMb, setFlashMb] = useState<number>(4);
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<MemoryMapResponse | null>(null);
  const [csvText, setCsvText] = useState('');
  const [validation, setValidation] = useState<PartitionValidation | null>(null);
  const [presets, setPresets] = useState<Record<string, string>>({});
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [elfSubTab, setElfSubTab] = useState<'symbols' | 'sections'>('symbols');

  const authHeaders = useCallback(
    (): HeadersInit => ({
      Authorization: `Bearer ${sessionToken}`,
      'Content-Type': 'application/json',
    }),
    [sessionToken],
  );

  const loadAll = useCallback(async () => {
    if (!sessionToken) return;
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        project_path: projectPath,
        env: activeEnv,
        flash_size_mb: String(flashMb),
      });
      const [memRes, preRes] = await Promise.all([
        fetch(`${apiBase}/api/debug/memory-map?${qs.toString()}`, { headers: authHeaders() }),
        fetch(`${apiBase}/api/partitions/csv-presets`, { headers: authHeaders() }),
      ]);
      if (memRes.ok) {
        const memData = (await memRes.json()) as MemoryMapResponse;
        setData(memData);
        if (memData.partition_csv) setCsvText(memData.partition_csv);
        if (memData.partitions) setValidation(memData.partitions);
      }
      if (preRes.ok) {
        const preData = (await preRes.json()) as { ok: boolean; presets?: Record<string, string> };
        if (preData.ok && preData.presets) setPresets(preData.presets);
      }
    } finally {
      setLoading(false);
    }
  }, [activeEnv, apiBase, authHeaders, flashMb, projectPath, sessionToken]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const validateCsv = async (overrideCsv?: string, overrideFlash?: number) => {
    const res = await fetch(`${apiBase}/api/partitions/parse`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        csv_text: overrideCsv ?? csvText,
        flash_size_mb: overrideFlash ?? flashMb,
      }),
    });
    if (res.ok) {
      const parsed = (await res.json()) as PartitionValidation;
      setValidation(parsed);
      setStatusMsg(parsed.valid ? 'Partition table valid.' : `${parsed.errors.length} validation error(s).`);
    }
  };

  const handleSave = async () => {
    const res = await fetch(`${apiBase}/api/partitions/save`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        project_path: projectPath,
        csv_text: csvText,
        flash_size_mb: flashMb,
      }),
    });
    const out = (await res.json()) as { ok: boolean; written_path?: string; error?: string; validation?: PartitionValidation };
    if (out.validation) setValidation(out.validation);
    if (out.ok) {
      setStatusMsg(`Saved ${projectPath}/${out.written_path}`);
      onFilesUpdated();
    } else {
      setStatusMsg(out.error ?? 'Save failed');
    }
  };

  return (
    <div
      className="serial-pane"
      data-testid="memory-partition-studio"
      style={{ overflowY: 'auto', padding: '8px 10px', gap: 10 }}
    >
      {/* Top Action Bar */}
      <div className="inline-row" style={{ flexWrap: 'wrap', justifyContent: 'space-between', gap: 8 }}>
        <div className="inline-row" style={{ flexWrap: 'wrap', gap: 6 }}>
          <strong style={{ fontSize: 12.5 }}>Flash Map &amp; ELF Analyzer</strong>
          <select
            className="select-input"
            aria-label="Flash Size MB"
            style={{ width: 116 }}
            value={flashMb}
            onChange={(e) => {
              const next = Number(e.target.value);
              setFlashMb(next);
              void validateCsv(csvText, next);
            }}
          >
            <option value={4}>4 MB Flash</option>
            <option value={8}>8 MB Flash</option>
            <option value={16}>16 MB Flash</option>
          </select>
          {Object.keys(presets).map((name) => (
            <button
              key={name}
              type="button"
              className="btn-sm"
              data-testid={`part-preset-${name}`}
              onClick={() => {
                const nextCsv = presets[name];
                setCsvText(nextCsv);
                void validateCsv(nextCsv, flashMb);
              }}
            >
              {name}
            </button>
          ))}
        </div>
        <div className="inline-row" style={{ gap: 6 }}>
          {statusMsg && <span className="hint-text">{statusMsg}</span>}
          <button type="button" className="btn-sm" onClick={() => void validateCsv()}>
            Validate CSV
          </button>
          <button
            type="button"
            className="btn-accent"
            data-testid="part-save-btn"
            disabled={!validation?.valid}
            onClick={() => void handleSave()}
          >
            Save partitions.csv
          </button>
          <button type="button" className="btn-sm" onClick={() => void loadAll()} disabled={loading}>
            {loading ? 'Scanning...' : 'Refresh'}
          </button>
        </div>
      </div>

      {/* Visual Stacked Flash Bar */}
      {validation && (
        <div className="wb-section" style={{ padding: '8px 10px' }}>
          <div className="wb-section-title" style={{ marginBottom: 6 }}>
            <span>Flash Partition Layout ({validation.flash_size_mb} MB)</span>
            <div className="inline-row" style={{ gap: 6 }}>
              <span className={validation.valid ? 'badge-ok' : 'badge-danger'}>
                {validation.valid ? 'VALID' : `${validation.errors.length} ERRORS`}
              </span>
              <span className="badge-muted tabular-nums">
                Used {(validation.total_used_bytes / 1024).toFixed(0)} KB / Free{' '}
                {(validation.free_bytes / 1024).toFixed(0)} KB
              </span>
            </div>
          </div>
          <div
            data-testid="partition-visual-bar"
            style={{
              display: 'flex',
              width: '100%',
              height: 24,
              borderRadius: 5,
              overflow: 'hidden',
              background: '#0b1220',
              border: '1px solid #1e293b',
            }}
          >
            <div
              title="Bootloader & Partition Table (36 KB)"
              style={{
                width: `${Math.max(1.2, (validation.reserved_boot_bytes / validation.flash_bytes) * 100)}%`,
                background: '#334155',
              }}
            />
            {validation.partitions.map((p) => (
              <div
                key={`${p.name}-${p.offset}`}
                title={`${p.name} (${p.type}/${p.subtype}): ${p.offset_hex}..${p.end_hex} (${p.size_kb} KB, ${p.pct_of_flash}%)`}
                style={{
                  width: `${Math.max(1.5, p.pct_of_flash)}%`,
                  background: colorForPartition(p),
                  borderLeft: '1px solid #020617',
                  fontSize: 10.5,
                  fontWeight: 600,
                  color: '#f8fafc',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  overflow: 'hidden',
                  whiteSpace: 'nowrap',
                  padding: '0 4px',
                }}
              >
                {p.pct_of_flash >= 9 ? `${p.name} (${Math.round(p.size_kb)}K)` : p.pct_of_flash >= 5 ? p.name : ''}
              </div>
            ))}
          </div>
          <div className="inline-row" style={{ flexWrap: 'wrap', gap: 10, marginTop: 6, fontSize: 11 }}>
            <span className="hint-text" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <span style={{ width: 8, height: 8, borderRadius: 2, background: '#334155', display: 'inline-block' }} />
              boot (36K)
            </span>
            {validation.partitions.map((p) => (
              <span
                key={`leg-${p.name}-${p.offset}`}
                className="hint-text tabular-nums"
                style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
              >
                <span
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: 2,
                    background: colorForPartition(p),
                    display: 'inline-block',
                  }}
                />
                {p.name} ({Math.round(p.size_kb)}K)
              </span>
            ))}
          </div>
          {validation.errors.map((err, i) => (
            <div key={i} className="diag-item" style={{ marginTop: 6 }}>
              {err}
            </div>
          ))}
          {validation.warnings.map((w, i) => (
            <div key={i} className="hint-text" style={{ marginTop: 4, color: '#fbbf24' }}>
              [WARN] {w}
            </div>
          ))}
        </div>
      )}

      {/* Two-Column Detail Grid */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 10 }}>
        {/* Left: Partition CSV Editor + Parsed Table */}
        <div className="wb-section" style={{ padding: '8px 10px' }}>
          <div className="wb-section-title" style={{ marginBottom: 6 }}>
            <span>partitions.csv ({data?.partition_source ?? 'project'})</span>
          </div>
          <textarea
            className="text-input mono"
            data-testid="partition-csv-editor"
            rows={7}
            style={{
              width: '100%',
              height: 'auto',
              minHeight: 120,
              padding: '6px 8px',
              fontSize: 11.5,
              lineHeight: 1.45,
              resize: 'vertical',
            }}
            value={csvText}
            onChange={(e) => setCsvText(e.target.value)}
          />
          {validation && validation.partitions.length > 0 && (
            <div className="data-table-wrap" style={{ maxHeight: 160, marginTop: 8 }}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Type</th>
                    <th>Offset</th>
                    <th>Size</th>
                  </tr>
                </thead>
                <tbody>
                  {validation.partitions.map((p) => (
                    <tr key={`${p.name}-${p.offset}`}>
                      <td className="mono">{p.name}</td>
                      <td>
                        {p.type}/{p.subtype}
                      </td>
                      <td className="mono tabular-nums">{p.offset_hex}</td>
                      <td className="mono tabular-nums">
                        {p.size_kb} KB ({p.pct_of_flash}%)
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Right: Real Compiled ELF Memory & Bloat Inspector */}
        <div className="wb-section" style={{ padding: '8px 10px' }} data-testid="elf-memory-panel">
          <div className="wb-section-title" style={{ marginBottom: 6 }}>
            <span>ELF Memory Map ({activeEnv})</span>
            <div className="inline-row" style={{ gap: 4 }}>
              <button
                type="button"
                className={elfSubTab === 'symbols' ? 'btn-sm tab-active' : 'btn-sm'}
                onClick={() => setElfSubTab('symbols')}
              >
                Top Symbols
              </button>
              <button
                type="button"
                className={elfSubTab === 'sections' ? 'btn-sm tab-active' : 'btn-sm'}
                onClick={() => setElfSubTab('sections')}
              >
                Sections
              </button>
            </div>
          </div>

          {!data || data.elf_status !== 'OK' ? (
            <div className="empty-state" style={{ padding: 14 }}>
              Status: <code>{data?.elf_status ?? 'LOADING'}</code> — Compile firmware first to inspect real{' '}
              <code>.pio/build/{activeEnv}/firmware.elf</code> section and symbol sizes (values are not simulated).
            </div>
          ) : (
            <>
              {data.summary && (
                <div className="inline-row mono tabular-nums" style={{ flexWrap: 'wrap', gap: 8, marginBottom: 8, fontSize: 12 }}>
                  <span className={data.summary.flash_pct > 85 ? 'badge-warn' : 'badge-ok'}>
                    Flash: {data.summary.flash_kb} KB ({data.summary.flash_pct}% of app0)
                  </span>
                  <span className="badge-muted">Static RAM: {data.summary.ram_kb} KB</span>
                  <span className="hint-text">{data.tool_used}</span>
                </div>
              )}

              {elfSubTab === 'symbols' ? (
                <div className="data-table-wrap" style={{ maxHeight: 230 }}>
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Symbol</th>
                        <th>Region</th>
                        <th>Size</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(data.top_symbols ?? []).map((sym, i) => (
                        <tr key={i}>
                          <td className="mono" style={{ maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={sym.symbol}>
                            {sym.symbol}
                          </td>
                          <td>{sym.region}</td>
                          <td className="mono tabular-nums">{sym.size_kb} KB</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="data-table-wrap" style={{ maxHeight: 230 }}>
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Section</th>
                        <th>Region</th>
                        <th>Address</th>
                        <th>Size</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(data.sections ?? []).map((sec, i) => (
                        <tr key={i}>
                          <td className="mono">{sec.name}</td>
                          <td>{sec.region}</td>
                          <td className="mono tabular-nums">{sec.addr_hex}</td>
                          <td className="mono tabular-nums">{sec.size_kb} KB</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
