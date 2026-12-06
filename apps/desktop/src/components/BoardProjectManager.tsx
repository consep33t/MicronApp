import { useEffect, useState } from 'react';

interface PioBoardResult {
  id: string;
  name: string;
  platform: string;
  mcu: string;
  fcpu: number;
}

interface PartitionPreset {
  label: string;
  app_pct: number;
  fs_pct: number;
  nvs_pct: number;
  csv: string;
}

interface FirmwareTemplate {
  id: string;
  name: string;
  description: string;
  boards: string[];
  tags: string[];
  include_micronlink: boolean;
  main_cpp: string;
  platformio_ini: string;
}

interface BoardProjectManagerProps {
  apiBase: string;
  projects: string[];
  activeProject: string;
  activeEnv: string;
  kbBoards: string[];
  activePort: string;
  authHeaders: () => HeadersInit;
  onSelectProject: (proj: string) => Promise<void>;
  onRefreshProjects: () => Promise<void>;
  onFilesChanged: () => Promise<void>;
}

export function BoardProjectManager({
  apiBase,
  projects,
  activeProject,
  activeEnv,
  kbBoards,
  activePort,
  authHeaders,
  onSelectProject,
  onRefreshProjects,
  onFilesChanged,
}: BoardProjectManagerProps) {
  const [newProjName, setNewProjName] = useState('esp32-demo');
  const [newProjBoard, setNewProjBoard] = useState(kbBoards[0] ?? 'esp32-devkit-v1');
  const [boardQuery, setBoardQuery] = useState('esp32');
  const [pioBoards, setPioBoards] = useState<PioBoardResult[]>([]);
  const [otaHost, setOtaHost] = useState('192.168.1.50');
  const [otaPort, setOtaPort] = useState(3232);
  const [otaAuth, setOtaAuth] = useState('');
  const [presets, setPresets] = useState<Record<string, PartitionPreset>>({});
  const [selectedPreset, setSelectedPreset] = useState('default_4mb');
  const [templates, setTemplates] = useState<FirmwareTemplate[]>([]);
  const [selectedTplId, setSelectedTplId] = useState('micronlink-telemetry');
  const [tplProjName, setTplProjName] = useState('my-esp32-node');
  const [showTplPreview, setShowTplPreview] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void (async () => {
      const [pRes, tRes] = await Promise.all([
        fetch(`${apiBase}/api/partitions/presets`, { headers: authHeaders() }),
        fetch(`${apiBase}/api/templates`, { headers: authHeaders() }),
      ]);
      if (pRes.ok) {
        const data = (await pRes.json()) as { presets: Record<string, PartitionPreset> };
        setPresets(data.presets);
      }
      if (tRes.ok) {
        const tData = (await tRes.json()) as { ok: boolean; templates?: FirmwareTemplate[] };
        if (tData.ok && tData.templates && tData.templates.length > 0) {
          setTemplates(tData.templates);
          setSelectedTplId(tData.templates[0].id);
        }
      }
    })();
  }, [apiBase, authHeaders]);

  async function handleApplyTemplate(e: React.FormEvent) {
    e.preventDefault();
    if (!tplProjName.trim()) return;
    setBusy(true);
    setStatus(`Scaffolding ${selectedTplId} -> workspaces/${tplProjName.trim()}...`);
    try {
      const res = await fetch(`${apiBase}/api/templates/apply`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          template_id: selectedTplId,
          project_name: tplProjName.trim(),
          board_id: newProjBoard,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as { ok: boolean; project_path?: string; error?: string };
        if (data.ok && data.project_path) {
          setStatus(`Created ${data.project_path} from template ${selectedTplId}`);
          await onRefreshProjects();
          await onSelectProject(data.project_path);
          await onFilesChanged();
        } else {
          setStatus(data.error ?? 'Template apply failed');
        }
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateProject(e: React.FormEvent) {
    e.preventDefault();
    if (!newProjName.trim()) return;
    setBusy(true);
    setStatus(`Creating ${newProjName}...`);
    try {
      const res = await fetch(`${apiBase}/api/projects/create`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          name: newProjName.trim(),
          board_id: newProjBoard,
          framework: 'arduino',
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as { ok: boolean; project_path?: string; error?: string };
        if (data.ok && data.project_path) {
          setStatus(`Created ${data.project_path}`);
          await onRefreshProjects();
          await onSelectProject(data.project_path);
        } else {
          setStatus(data.error ?? 'Create failed');
        }
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleSearchBoards(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setStatus(`Searching PlatformIO boards for "${boardQuery}"...`);
    try {
      const res = await fetch(
        `${apiBase}/api/boards/search?q=${encodeURIComponent(boardQuery.trim())}`,
        { headers: authHeaders() },
      );
      if (res.ok) {
        const data = (await res.json()) as { ok: boolean; boards: PioBoardResult[] };
        setPioBoards(data.boards.slice(0, 12));
        setStatus(`Found ${data.boards.length} PlatformIO boards`);
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleTask(target: 'clean' | 'buildfs' | 'uploadfs' | 'erase') {
    setBusy(true);
    setStatus(`Running pio task: ${target}...`);
    try {
      const res = await fetch(`${apiBase}/api/task`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          project_path: activeProject,
          env: activeEnv,
          target,
          port: activePort,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as { success: boolean };
        setStatus(`Task ${target}: ${data.success ? 'SUCCESS' : 'FAILED'}`);
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleOtaFlash(e: React.FormEvent) {
    e.preventDefault();
    if (!otaHost.trim()) return;
    setBusy(true);
    setStatus(`Flashing OTA to ${otaHost}:${otaPort}...`);
    try {
      const res = await fetch(`${apiBase}/api/flash/ota`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          project_path: activeProject,
          env: activeEnv,
          host: otaHost.trim(),
          ota_port: otaPort,
          auth_password: otaAuth,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as { success: boolean; status: string };
        setStatus(`OTA Flash: ${data.success ? 'SUCCESS' : data.status}`);
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleApplyPartition() {
    setBusy(true);
    setStatus(`Applying ${selectedPreset}...`);
    try {
      const res = await fetch(`${apiBase}/api/partitions/apply`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ project_path: activeProject, preset_id: selectedPreset }),
      });
      if (res.ok) {
        setStatus(`Applied partitions.csv (${selectedPreset}) & updated platformio.ini`);
        await onFilesChanged();
      }
    } finally {
      setBusy(false);
    }
  }

  const activePreset = presets[selectedPreset];
  const activeTemplate = templates.find((t) => t.id === selectedTplId) ?? templates[0] ?? null;

  return (
    <div className="control-stack">
      <section className="card">
        <div className="section-title">Active Project</div>
        <select value={activeProject} onChange={(e) => void onSelectProject(e.target.value)}>
          {projects.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
      </section>

      <section className="card" data-testid="firmware-template-gallery">
        <div className="section-title">Firmware Starter Templates</div>
        <form className="control-stack" onSubmit={(e) => void handleApplyTemplate(e)}>
          <select
            aria-label="Firmware Starter Template"
            data-testid="template-select"
            value={selectedTplId}
            onChange={(e) => setSelectedTplId(e.target.value)}
          >
            {templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
          {activeTemplate && (
            <>
              <div className="hint-text">{activeTemplate.description}</div>
              <div className="inline-row" style={{ flexWrap: 'wrap', gap: 4 }}>
                {activeTemplate.tags.map((tag) => (
                  <span key={tag} className="badge-muted">
                    {tag}
                  </span>
                ))}
              </div>
            </>
          )}
          <input
            type="text"
            data-testid="template-project-name"
            value={tplProjName}
            onChange={(e) => setTplProjName(e.target.value)}
            placeholder="Project folder (e.g. sensor-node)"
          />
          <div className="btn-row">
            <button type="submit" disabled={busy || !activeTemplate} data-testid="template-create-btn">
              Create from Template
            </button>
            <button
              type="button"
              onClick={() => setShowTplPreview((v) => !v)}
              disabled={!activeTemplate}
            >
              {showTplPreview ? 'Hide Code' : 'Preview'}
            </button>
          </div>
          {showTplPreview && activeTemplate && (
            <pre
              className="build-pre"
              style={{
                maxHeight: 160,
                overflow: 'auto',
                margin: 0,
                padding: '6px 8px',
                background: '#070d19',
                border: '1px solid #1e293b',
                borderRadius: 6,
                fontSize: 10.5,
              }}
            >
              {activeTemplate.main_cpp}
            </pre>
          )}
        </form>
      </section>

      <section className="card">
        <div className="section-title">ESP32 Partition Table Editor</div>
        <div className="control-stack">
          <select value={selectedPreset} onChange={(e) => setSelectedPreset(e.target.value)}>
            {Object.entries(presets).map(([id, p]) => (
              <option key={id} value={id}>
                {p.label}
              </option>
            ))}
          </select>
          {activePreset && (
            <div className="part-bar" title={activePreset.label}>
              <div style={{ width: `${activePreset.app_pct}%`, background: '#2563eb' }}>
                APP {activePreset.app_pct}%
              </div>
              <div style={{ width: `${activePreset.fs_pct}%`, background: '#059669' }}>
                FS {activePreset.fs_pct}%
              </div>
              <div style={{ width: `${activePreset.nvs_pct}%`, background: '#d97706' }} />
            </div>
          )}
          <button type="button" disabled={busy} onClick={() => void handleApplyPartition()}>
            Apply partitions.csv
          </button>
        </div>
      </section>

      <section className="card">
        <div className="section-title">OTA WiFi Flash (ArduinoOTA)</div>
        <form className="control-stack" onSubmit={(e) => void handleOtaFlash(e)}>
          <input
            type="text"
            value={otaHost}
            onChange={(e) => setOtaHost(e.target.value)}
            placeholder="IP / mDNS (misal: 192.168.1.50)"
          />
          <div className="btn-row">
            <input
              type="number"
              value={otaPort}
              onChange={(e) => setOtaPort(Number(e.target.value))}
              style={{ width: '90px' }}
            />
            <input
              type="password"
              value={otaAuth}
              onChange={(e) => setOtaAuth(e.target.value)}
              placeholder="OTA password (opsional)"
              style={{ flex: 1 }}
            />
          </div>
          <button type="submit" disabled={busy}>
            Flash OTA
          </button>
        </form>
      </section>

      <section className="card">
        <div className="section-title">Create New Project</div>
        <form className="control-stack" onSubmit={(e) => void handleCreateProject(e)}>
          <input
            type="text"
            value={newProjName}
            onChange={(e) => setNewProjName(e.target.value)}
            placeholder="Nama proyek (misal: smart-farm)"
          />
          <select value={newProjBoard} onChange={(e) => setNewProjBoard(e.target.value)}>
            {kbBoards.map((b) => (
              <option key={b} value={b}>
                {b}
              </option>
            ))}
          </select>
          <button type="submit" disabled={busy}>
            Create Project
          </button>
        </form>
      </section>

      <section className="card">
        <div className="section-title">Board Manager (PlatformIO)</div>
        <form className="control-stack" onSubmit={(e) => void handleSearchBoards(e)}>
          <input
            type="text"
            value={boardQuery}
            onChange={(e) => setBoardQuery(e.target.value)}
            placeholder="Cari board (esp32, uno, pico, stm32)..."
          />
          <button type="submit" disabled={busy}>
            Search Boards
          </button>
        </form>
        {status && <div className="status-note">{status}</div>}
        <div className="lib-results">
          {pioBoards.map((b) => (
            <div key={b.id} className="lib-item">
              <strong className="mono">{b.id}</strong>
              <div className="lib-desc">
                {b.name} ({b.mcu}, {Math.round(b.fcpu / 1_000_000)}MHz)
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className="card">
        <div className="section-title">Dual-Board Diagnostic Bridge</div>
        <div className="control-stack">
          <div className="empty-state">
            Jadikan board pada port aktif (<code>{activePort}</code>) sebagai Hardware Diagnostic Bridge (INA219 NDJSON v1.1).
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void (async () => {
                setBusy(true);
                setStatus(`Flashing Diagnostic Bridge ke ${activePort}...`);
                try {
                  const res = await fetch(`${apiBase}/api/flash`, {
                    method: 'POST',
                    headers: authHeaders(),
                    body: JSON.stringify({
                      project_path: 'firmware/diagnostic-bridge',
                      env: 'esp32-devkit-v1',
                      port: activePort,
                    }),
                  });
                  if (res.ok) {
                    const data = (await res.json()) as { success: boolean; status?: string };
                    setStatus(`Diagnostic Bridge Flash: ${data.success ? 'SUCCESS' : (data.status ?? 'FAILED')}`);
                  }
                } finally {
                  setBusy(false);
                }
              })()
            }
          >
            Flash Diagnostic Bridge ({activePort})
          </button>
        </div>
      </section>

      <section className="card">
        <div className="section-title">PlatformIO Tasks</div>
        <div className="btn-row">
          <button type="button" disabled={busy} onClick={() => void handleTask('clean')}>
            Clean
          </button>
          <button type="button" disabled={busy} onClick={() => void handleTask('buildfs')}>
            Build FS
          </button>
          <button type="button" disabled={busy} onClick={() => void handleTask('uploadfs')}>
            Upload FS
          </button>
        </div>
      </section>
    </div>
  );
}
