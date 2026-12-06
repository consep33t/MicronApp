import { useCallback, useEffect, useRef, useState } from 'react';
import Editor, { DiffEditor } from '@monaco-editor/react';
import './monacoWorker';
import { AgentTerminalPanel } from './components/AgentTerminalPanel';
import { BoardPinoutSvg } from './components/BoardPinoutSvg';
import { BoardProjectManager } from './components/BoardProjectManager';
import { CalibrationExperimentLab } from './components/CalibrationExperimentLab';
import { EnterpriseController } from './components/EnterpriseController';
import { IotStackStudio } from './components/IotStackStudio';
import { LibraryManager } from './components/LibraryManager';
import { MemoryPartitionStudio } from './components/MemoryPartitionStudio';
import { SerialMonitor } from './components/SerialMonitor';
import { SerialPlotter } from './components/SerialPlotter';
import { TelemetryPanel } from './components/TelemetryPanel';
import { TopologyCanvas } from './components/TopologyCanvas';
import { WiringAssistant } from './components/WiringAssistant';
import { useEngineSocket } from './hooks/useEngineSocket';
import { useWorkbenchLayout } from './hooks/useWorkbenchLayout';
import type { BoardPinMeta, ChipDetectInfo, ConnectedDevice } from './types';

type ConsoleTab = 'serial' | 'plotter' | 'build' | 'memory' | 'agent';
type SidebarTab = 'explorer' | 'libraries' | 'boards' | 'wiring';

const STANDARD_BAUDRATES = [
  300, 1200, 2400, 4800, 9600, 19200, 38400, 57600, 74880, 115200, 230400, 250000, 460800, 500000,
  921600, 1000000, 1500000, 2000000,
];

const API_BASE = 'http://127.0.0.1:8765';
const DEFAULT_PROJECT = 'workspaces/esp32-selftest';
const LAYOUT_STORAGE_KEY = 'micron_ide_layout_v1';

interface LayoutPrefs {
  leftWidth: number;
  rightWidth: number;
  consoleHeight: number;
  showLeft: boolean;
  showRight: boolean;
  consoleExpanded: boolean;
}

function loadLayoutPrefs(): LayoutPrefs {
  try {
    const raw = localStorage.getItem(LAYOUT_STORAGE_KEY);
    if (raw) return { ...defaultLayoutPrefs(), ...(JSON.parse(raw) as Partial<LayoutPrefs>) };
  } catch {
    // ignore storage errors
  }
  return defaultLayoutPrefs();
}

function defaultLayoutPrefs(): LayoutPrefs {
  return {
    leftWidth: 270,
    rightWidth: 290,
    consoleHeight: 280,
    showLeft: true,
    showRight: true,
    consoleExpanded: false,
  };
}

export function App() {
  const [layout, setLayout] = useState<LayoutPrefs>(loadLayoutPrefs);
  const labSplitRef = useRef<HTMLDivElement | null>(null);
  const {
    layout: labLayout,
    startResizeSplit: startLabSplitResize,
    toggleLeft: toggleLabLeft,
    toggleRight: toggleLabRight,
  } = useWorkbenchLayout('micron_lab_layout_v1');
  const [diffCandidate, setDiffCandidate] = useState<string | null>(null);
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>('explorer');
  const [projects, setProjects] = useState<string[]>([DEFAULT_PROJECT]);
  const [projectPath, setProjectPath] = useState(DEFAULT_PROJECT);
  const [projectEnvs, setProjectEnvs] = useState<string[]>(['esp32-devkit-v1']);
  const [activeEnv, setActiveEnv] = useState('esp32-devkit-v1');
  const [files, setFiles] = useState<string[]>([]);
  const [activeFile, setActiveFile] = useState('src/main.cpp');
  const [code, setCode] = useState('// Loading file from micronApp engine...');
  const [saveStatus, setSaveStatus] = useState<string | null>(null);

  const [kbBoards, setKbBoards] = useState<string[]>(['esp32-devkit-v1']);
  const [kbComponents, setKbComponents] = useState<string[]>([]);
  const [devices, setDevices] = useState<ConnectedDevice[]>([]);
  const [activePort, setActivePort] = useState('COM3');
  const [baudrate, setBaudrate] = useState(115200);
  const [chipInfo, setChipInfo] = useState<ChipDetectInfo | null>(null);
  const [activeBoardId, setActiveBoardId] = useState('esp32-devkit-v1');
  const [pins, setPins] = useState<Record<string, BoardPinMeta>>({});
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<ConsoleTab>('serial');
  const [cmdOpen, setCmdOpen] = useState(false);
  const [cmdQuery, setCmdQuery] = useState('');
  const [diagOpen, setDiagOpen] = useState(false);
  const [diagBusy, setDiagBusy] = useState(false);
  const [diagMarkdown, setDiagMarkdown] = useState<string>('');
  const [diagCopied, setDiagCopied] = useState(false);

  const sessionToken = new URLSearchParams(window.location.search).get('token') ?? '';
  const wsUrl = sessionToken
    ? `ws://127.0.0.1:8765/ws/events?token=${encodeURIComponent(sessionToken)}`
    : 'ws://127.0.0.1:8765/ws/events';

  const {
    connState,
    serialLines,
    pausedPort,
    telemetry,
    hazards,
    activities,
    mqttMessages,
    buildLog,
    lastChangedFile,
    sendCommand,
    clearSerial,
  } = useEngineSocket(wsUrl);

  const authHeaders = useCallback(
    (): HeadersInit => ({
      Authorization: `Bearer ${sessionToken}`,
      'Content-Type': 'application/json',
    }),
    [sessionToken],
  );

  const loadFile = useCallback(
    async (relPath: string, projOverride?: string) => {
      if (!sessionToken) return;
      const targetProj = projOverride ?? projectPath;
      const url = `${API_BASE}/api/file?project_path=${encodeURIComponent(targetProj)}&rel_path=${encodeURIComponent(relPath)}`;
      const res = await fetch(url, { headers: authHeaders() });
      if (res.ok) {
        const data = (await res.json()) as { ok: boolean; content?: string };
        if (data.ok && typeof data.content === 'string') {
          setActiveFile(relPath);
          setCode(data.content);
          setSaveStatus(null);
        }
      }
    },
    [authHeaders, projectPath, sessionToken],
  );

  const loadProjectFiles = useCallback(
    async (projOverride?: string) => {
      if (!sessionToken) return;
      const targetProj = projOverride ?? projectPath;
      const [fRes, eRes] = await Promise.all([
        fetch(`${API_BASE}/api/files?project_path=${encodeURIComponent(targetProj)}`, {
          headers: authHeaders(),
        }),
        fetch(`${API_BASE}/api/project/envs?project_path=${encodeURIComponent(targetProj)}`, {
          headers: authHeaders(),
        }),
      ]);
      if (fRes.ok) {
        const fData = (await fRes.json()) as { ok: boolean; files: string[] };
        if (fData.ok) setFiles(fData.files);
      }
      if (eRes.ok) {
        const eData = (await eRes.json()) as { ok: boolean; envs: string[] };
        if (eData.ok && eData.envs.length > 0) {
          setProjectEnvs(eData.envs);
          setActiveEnv((prev) => (eData.envs.includes(prev) ? prev : eData.envs[0]));
        }
      }
    },
    [authHeaders, projectPath, sessionToken],
  );

  const refreshProjects = useCallback(async () => {
    if (!sessionToken) return;
    const res = await fetch(`${API_BASE}/api/projects`, { headers: authHeaders() });
    if (res.ok) {
      const data = (await res.json()) as { projects: string[] };
      if (data.projects.length > 0) setProjects(data.projects);
    }
  }, [authHeaders, sessionToken]);

  const handleSelectProject = useCallback(
    async (nextProj: string) => {
      setProjectPath(nextProj);
      await loadProjectFiles(nextProj);
      await loadFile('src/main.cpp', nextProj);
    },
    [loadFile, loadProjectFiles],
  );

  const scanDevices = useCallback(async () => {
    if (!sessionToken) return;
    const res = await fetch(`${API_BASE}/api/devices`, { headers: authHeaders() });
    if (res.ok) {
      const data = (await res.json()) as { devices: ConnectedDevice[] };
      setDevices(data.devices);
      setActivePort((prev) => {
        if (data.devices.some((d) => d.port === prev)) return prev;
        return data.devices[0]?.port ?? prev;
      });
    }
  }, [authHeaders, sessionToken]);

  const loadPinout = useCallback(
    async (boardId: string) => {
      if (!sessionToken) return;
      const res = await fetch(`${API_BASE}/api/kb/board/${encodeURIComponent(boardId)}`, {
        headers: authHeaders(),
      });
      if (res.ok) {
        const data = (await res.json()) as { ok: boolean; board?: { pins: Record<string, BoardPinMeta> } };
        if (data.ok && data.board) {
          setActiveBoardId(boardId);
          setPins(data.board.pins);
        }
      }
    },
    [authHeaders, sessionToken],
  );

  useEffect(() => {
    if (!sessionToken) return;
    void (async () => {
      const catRes = await fetch(`${API_BASE}/api/kb/catalog`, { headers: authHeaders() });
      if (catRes.ok) {
        const cat = (await catRes.json()) as { boards: string[]; components: string[] };
        if (cat.boards.length > 0) setKbBoards(cat.boards);
        setKbComponents(cat.components);
      }
      await refreshProjects();
      await loadProjectFiles(DEFAULT_PROJECT);
      await loadFile('src/main.cpp', DEFAULT_PROJECT);
      await scanDevices();
      await loadPinout('esp32-devkit-v1');
    })();
  }, [authHeaders, loadFile, loadPinout, loadProjectFiles, refreshProjects, scanDevices, sessionToken]);

  useEffect(() => {
    if (!sessionToken) return;
    const timer = window.setInterval(() => {
      void scanDevices();
    }, 4000);
    return () => window.clearInterval(timer);
  }, [scanDevices, sessionToken]);

  useEffect(() => {
    try {
      localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(layout));
    } catch {
      // ignore storage errors
    }
  }, [layout]);

  // Automatic responsive sidebar minimize on narrow viewports for main IDE
  useEffect(() => {
    const onWinResize = () => {
      const vw = window.innerWidth;
      setLayout((prev) => {
        if (vw < 960 && (prev.showLeft || prev.showRight)) {
          return { ...prev, showLeft: false, showRight: false };
        }
        if (vw < 1200 && prev.showRight) {
          return { ...prev, showRight: false };
        }
        return prev;
      });
    };
    window.addEventListener('resize', onWinResize);
    return () => window.removeEventListener('resize', onWinResize);
  }, []);

  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'k') {
        ev.preventDefault();
        setCmdOpen((prev) => !prev);
      } else if (ev.key === 'Escape') {
        setCmdOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  function startHorizontalResize(side: 'left' | 'right', startX: number) {
    const initWidth = side === 'left' ? layout.leftWidth : layout.rightWidth;
    function onMove(ev: MouseEvent) {
      const delta = side === 'left' ? ev.clientX - startX : startX - ev.clientX;
      const next = Math.min(540, Math.max(180, initWidth + delta));
      setLayout((prev) => (side === 'left' ? { ...prev, leftWidth: next } : { ...prev, rightWidth: next }));
    }
    function onUp() {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    }
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  function startConsoleResize(startY: number) {
    const initHeight = layout.consoleHeight;
    function onMove(ev: MouseEvent) {
      const delta = startY - ev.clientY;
      const maxH = Math.floor(window.innerHeight * 0.82);
      const next = Math.min(maxH, Math.max(150, initHeight + delta));
      setLayout((prev) => ({ ...prev, consoleHeight: next, consoleExpanded: false }));
    }
    function onUp() {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    }
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  async function handleSave() {
    setBusyAction('Saving...');
    try {
      const res = await fetch(`${API_BASE}/api/file`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ project_path: projectPath, rel_path: activeFile, content: code }),
      });
      setSaveStatus(res.ok ? 'Saved' : 'Save failed');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleDetectChip() {
    setBusyAction('Detecting chip...');
    try {
      const res = await fetch(`${API_BASE}/api/detect-chip`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ port: activePort }),
      });
      if (res.ok) {
        const info = (await res.json()) as ChipDetectInfo;
        setChipInfo(info);
        if (info.recommended_kb_board && info.recommended_kb_board !== 'unknown') {
          await loadPinout(info.recommended_kb_board);
        }
      }
    } finally {
      setBusyAction(null);
    }
  }

  async function handleCompile() {
    setBusyAction('Compiling...');
    setActiveTab('build');
    try {
      await fetch(`${API_BASE}/api/compile`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ project_path: projectPath, env: activeEnv }),
      });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleFlash() {
    setBusyAction('Flashing...');
    try {
      await fetch(`${API_BASE}/api/flash`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ project_path: projectPath, env: activeEnv, port: activePort }),
      });
    } finally {
      setBusyAction(null);
    }
  }

  const editorLang = activeFile.endsWith('.ini')
    ? 'ini'
    : activeFile.endsWith('.json')
      ? 'json'
      : 'cpp';

  const pageRoute = window.location.pathname.replace(/\/+$/, '') || '/';
  const buildTabUrl = (routePath: string) =>
    `${routePath}${sessionToken ? `?token=${encodeURIComponent(sessionToken)}` : ''}`;

  if (pageRoute === '/controller' || pageRoute === '/topology' || pageRoute === '/lab') {
    const pageTitle =
      pageRoute === '/controller'
        ? 'MicronLink Controller'
        : pageRoute === '/topology'
          ? 'Live Hardware Topology'
          : 'IoT Stack & Calibration Lab';
    return (
      <div className="ide-shell standalone-page">
        <header className="topbar">
          <div className="brand">micronApp — {pageTitle}</div>
          <nav className="topbar-actions" aria-label="Workspace Tabs">
            <a className="nav-tab-link" href={buildTabUrl('/')}>
              IDE
            </a>
            <a
              className={`nav-tab-link ${pageRoute === '/controller' ? 'nav-tab-active' : ''}`}
              href={buildTabUrl('/controller')}
            >
              Controller
            </a>
            <a
              className={`nav-tab-link ${pageRoute === '/topology' ? 'nav-tab-active' : ''}`}
              href={buildTabUrl('/topology')}
            >
              Topology
            </a>
            <a
              className={`nav-tab-link ${pageRoute === '/lab' ? 'nav-tab-active' : ''}`}
              href={buildTabUrl('/lab')}
            >
              IoT &amp; Lab
            </a>
          </nav>
          <div className="topbar-meta">
            <span>Port: {activePort}</span>
            <span>Board: {activeBoardId}</span>
            <span>Engine WS: {connState}</span>
          </div>
        </header>

        <main className="standalone-main">
          {pageRoute === '/controller' && (
            <EnterpriseController
              apiBase={API_BASE}
              sessionToken={sessionToken}
              projectPath={projectPath}
              activePort={activePort}
              baudrate={baudrate}
              devices={devices}
              telemetry={telemetry}
              serialLines={serialLines.map((s) => s.line)}
              onOpenPort={(port, baud) => sendCommand({ action: 'SERIAL_OPEN', port, baudrate: baud })}
              onClosePort={(port) => sendCommand({ action: 'SERIAL_CLOSE', port })}
              onResetBoard={(port) => sendCommand({ action: 'BOARD_RESET', port, mode: 'normal' })}
              onSendSerial={(port, payload) =>
                sendCommand({ action: 'SERIAL_SEND', port, payload, append_newline: true })
              }
              onFilesUpdated={() => void loadProjectFiles()}
            />
          )}

          {pageRoute === '/topology' && (
            <TopologyCanvas
              apiBase={API_BASE}
              sessionToken={sessionToken}
              projectPath={projectPath}
              activeBoardId={activeBoardId}
              activePort={activePort}
              baudrate={baudrate}
              kbBoards={kbBoards}
              kbComponents={kbComponents}
              pins={pins}
              devices={devices}
              telemetry={telemetry}
              serialLines={serialLines.map((s) => s.line)}
              mqttCount={mqttMessages.length}
              onSelectBoard={(boardId) => void loadPinout(boardId)}
              onOpenPort={(port, baud) => sendCommand({ action: 'SERIAL_OPEN', port, baudrate: baud })}
              onClosePort={(port) => sendCommand({ action: 'SERIAL_CLOSE', port })}
              onSendSerial={(port, payload) =>
                sendCommand({ action: 'SERIAL_SEND', port, payload, append_newline: true })
              }
              onFilesUpdated={() => void loadProjectFiles()}
            />
          )}

          {pageRoute === '/lab' && (
            <div className="lab-resizable-split" ref={labSplitRef} data-testid="lab-split">
              {labLayout.leftCollapsed ? (
                <div className="collapsed-rail collapsed-rail-left" data-testid="lab-left-collapsed">
                  <button
                    type="button"
                    className="collapsed-rail-btn"
                    aria-label="Expand IoT Studio"
                    onClick={toggleLabLeft}
                  >
                    »
                  </button>
                  <span className="collapsed-rail-label">IoT Studio</span>
                </div>
              ) : (
                <div
                  className="lab-split-pane"
                  data-testid="lab-left-pane"
                  style={{
                    width: labLayout.rightCollapsed ? '100%' : `${labLayout.splitPct}%`,
                    flexShrink: 0,
                  }}
                >
                  <div className="rail-top-bar" style={{ marginBottom: 8 }}>
                    <span>IoT Stack Studio (MQTT / Blynk / SQLite)</span>
                    <button
                      type="button"
                      className="collapsed-rail-btn"
                      aria-label="Minimize IoT Studio"
                      onClick={toggleLabLeft}
                    >
                      «
                    </button>
                  </div>
                  <IotStackStudio
                    apiBase={API_BASE}
                    sessionToken={sessionToken}
                    projectPath={projectPath}
                    activeBoardId={activeBoardId}
                    mqttMessages={mqttMessages}
                    onFilesUpdated={() => void loadProjectFiles()}
                  />
                </div>
              )}

              {!labLayout.leftCollapsed && !labLayout.rightCollapsed && (
                <div
                  className="lab-split-resizer"
                  data-testid="lab-center-resizer"
                  role="separator"
                  aria-orientation="vertical"
                  title="Drag to resize IoT Studio vs Calibration Lab"
                  onMouseDown={(ev) =>
                    startLabSplitResize(ev.clientX, labSplitRef.current?.clientWidth ?? 1200)
                  }
                />
              )}

              {labLayout.rightCollapsed ? (
                <div className="collapsed-rail collapsed-rail-right" data-testid="lab-right-collapsed">
                  <button
                    type="button"
                    className="collapsed-rail-btn"
                    aria-label="Expand Calibration Lab"
                    onClick={toggleLabRight}
                  >
                    «
                  </button>
                  <span className="collapsed-rail-label">Calibration</span>
                </div>
              ) : (
                <div className="lab-split-pane" data-testid="lab-right-pane" style={{ flex: 1 }}>
                  <div className="rail-top-bar" style={{ marginBottom: 8 }}>
                    <span>Sensor Calibration &amp; Trial-Error Lab</span>
                    <button
                      type="button"
                      className="collapsed-rail-btn"
                      aria-label="Minimize Calibration Lab"
                      onClick={toggleLabRight}
                    >
                      »
                    </button>
                  </div>
                  <CalibrationExperimentLab
                    apiBase={API_BASE}
                    sessionToken={sessionToken}
                    projectPath={projectPath}
                    activeBoardId={activeBoardId}
                    activePort={activePort}
                    serialLines={serialLines.map((s) => s.line)}
                    onFilesUpdated={() => void loadProjectFiles()}
                  />
                </div>
              )}
            </div>
          )}
        </main>
      </div>
    );
  }

  return (
    <div className="ide-shell">
      <header className="topbar">
        <div className="brand">micronApp — AI IoT Desktop IDE</div>
        <div className="topbar-actions">
          <a
            className="nav-tab-link"
            href={buildTabUrl('/controller')}
            target="_blank"
            rel="noopener noreferrer"
            title="Open MicronLink Controller in a new full-screen browser tab"
          >
            ↗ Controller
          </a>
          <a
            className="nav-tab-link"
            href={buildTabUrl('/topology')}
            target="_blank"
            rel="noopener noreferrer"
            title="Open Live Topology in a new full-screen browser tab"
          >
            ↗ Topology
          </a>
          <a
            className="nav-tab-link"
            href={buildTabUrl('/lab')}
            target="_blank"
            rel="noopener noreferrer"
            title="Open IoT Stack & Calibration Lab in a new full-screen browser tab"
          >
            ↗ IoT &amp; Lab
          </a>
          <span className="topbar-sep" aria-hidden="true" />
          <button type="button" onClick={() => void handleSave()} disabled={Boolean(busyAction)}>
            Save
          </button>
          <select
            aria-label="Active Build Environment"
            className="topbar-env-select"
            value={activeEnv}
            onChange={(e) => setActiveEnv(e.target.value)}
          >
            {projectEnvs.map((envName) => (
              <option key={envName} value={envName}>
                env:{envName}
              </option>
            ))}
          </select>
          <button type="button" onClick={() => void handleCompile()} disabled={Boolean(busyAction)}>
            Compile
          </button>
          <button type="button" onClick={() => void handleFlash()} disabled={Boolean(busyAction)}>
            Flash ({activePort})
          </button>
          <span className="topbar-sep" aria-hidden="true" />
          <button
            type="button"
            className="btn-ghost"
            onClick={() => setLayout((p) => ({ ...p, showLeft: !p.showLeft }))}
          >
            {layout.showLeft ? 'Hide Left' : 'Show Left'}
          </button>
          <button
            type="button"
            className="btn-ghost"
            onClick={() => setLayout((p) => ({ ...p, showRight: !p.showRight }))}
          >
            {layout.showRight ? 'Hide Right' : 'Show Right'}
          </button>
          <button
            type="button"
            className="btn-ghost"
            onClick={() => setLayout(defaultLayoutPrefs())}
          >
            Reset Layout
          </button>
          <button
            type="button"
            className="btn-ghost"
            data-testid="topbar-diag-btn"
            title="Generate secret-sanitized Markdown diagnostics bundle"
            onClick={() =>
              void (async () => {
                setDiagOpen(true);
                setDiagBusy(true);
                try {
                  const res = await fetch(`${API_BASE}/api/diagnostics/bundle`, {
                    method: 'POST',
                    headers: authHeaders(),
                    body: JSON.stringify({
                      project_path: projectPath,
                      env: activeEnv,
                      board_id: activeBoardId,
                      port: activePort,
                      serial_tail: serialLines.slice(-30).map((s) => s.line),
                    }),
                  });
                  if (res.ok) {
                    const data = (await res.json()) as { ok: boolean; markdown?: string };
                    setDiagMarkdown(data.markdown ?? '');
                  }
                } finally {
                  setDiagBusy(false);
                }
              })()
            }
          >
            Diag Report
          </button>
        </div>
        <div className="topbar-meta">
          {busyAction && <span>{busyAction}</span>}
          {saveStatus && <span>{saveStatus}</span>}
          <span>Engine WS: {connState}</span>
          {lastChangedFile && <span>Updated: {lastChangedFile}</span>}
        </div>
      </header>

      <div className="workspace-flex">
        {/* Panel 1: Sidebar Kiri (Resizable & Collapsible to 34px Strip) */}
        {!layout.showLeft ? (
          <div className="collapsed-rail collapsed-rail-left" data-testid="ide-left-collapsed">
            <button
              type="button"
              className="collapsed-rail-btn"
              aria-label="Expand Left Explorer"
              title="Expand Explorer Sidebar"
              onClick={() => setLayout((p) => ({ ...p, showLeft: true }))}
            >
              »
            </button>
            <span className="collapsed-rail-label">Explorer</span>
          </div>
        ) : (
          <>
            <aside className="panel-left" data-testid="ide-left-rail" style={{ width: `${layout.leftWidth}px` }}>
              <div className="rail-top-bar">
                <span>Workspace</span>
                <button
                  type="button"
                  className="collapsed-rail-btn"
                  aria-label="Minimize Left Explorer"
                  title="Minimize Explorer Sidebar"
                  onClick={() => setLayout((p) => ({ ...p, showLeft: false }))}
                >
                  «
                </button>
              </div>
          <div className="sidebar-tabs">
            <button
              type="button"
              className={sidebarTab === 'explorer' ? 'tab-active' : ''}
              onClick={() => setSidebarTab('explorer')}
            >
              Explorer
            </button>
            <button
              type="button"
              className={sidebarTab === 'libraries' ? 'tab-active' : ''}
              onClick={() => setSidebarTab('libraries')}
            >
              Libraries
            </button>
            <button
              type="button"
              className={sidebarTab === 'boards' ? 'tab-active' : ''}
              onClick={() => setSidebarTab('boards')}
            >
              Boards
            </button>
            <button
              type="button"
              className={sidebarTab === 'wiring' ? 'tab-active' : ''}
              onClick={() => setSidebarTab('wiring')}
            >
              Wiring
            </button>
          </div>

          {sidebarTab === 'explorer' && (
            <>
              <section className="card">
                <div className="section-title">Project Explorer ({projectPath})</div>
                <ul className="list-plain mono">
                  {files.map((f) => (
                    <li key={f}>
                      <button
                        type="button"
                        className={`file-item ${f === activeFile ? 'file-active' : ''}`}
                        onClick={() => void loadFile(f)}
                      >
                        {f}
                      </button>
                    </li>
                  ))}
                </ul>
              </section>

              <section className="card">
                <div className="section-title">Connected Devices</div>
                <div className="control-stack">
                  <div className="btn-row">
                    <button type="button" onClick={() => void scanDevices()}>
                      Scan Ports
                    </button>
                    <button type="button" onClick={() => void handleDetectChip()} disabled={Boolean(busyAction)}>
                      Detect Chip
                    </button>
                  </div>
                  {devices.length > 0 && (
                    <div className="device-summary mono">
                      {devices.map((d) => (
                        <button
                          key={d.port}
                          type="button"
                          className={`file-item ${d.port === activePort ? 'file-active' : ''}`}
                          onClick={() => {
                            setActivePort(d.port);
                            if (d.detected_board && d.detected_board !== 'unknown') {
                              void loadPinout(d.detected_board);
                            }
                          }}
                        >
                          {d.port}: {d.detected_board} ({d.vid}:{d.pid})
                        </button>
                      ))}
                    </div>
                  )}
                  {chipInfo && chipInfo.success && (
                    <div className="chip-badge mono">
                      <div>{chipInfo.chip_model}</div>
                      <div>
                        Flash: {chipInfo.flash_size} | {chipInfo.crystal}
                      </div>
                      <div>KB: {chipInfo.recommended_kb_board}</div>
                    </div>
                  )}
                  <label>
                    Port ({devices.length} terdeteksi)
                    <select
                      value={activePort}
                      onChange={(e) => {
                        const next = e.target.value;
                        setActivePort(next);
                        const found = devices.find((d) => d.port === next);
                        if (found?.detected_board && found.detected_board !== 'unknown') {
                          void loadPinout(found.detected_board);
                        }
                      }}
                    >
                      {devices.length === 0 ? (
                        <option value={activePort}>{activePort} (manual)</option>
                      ) : (
                        devices.map((d) => (
                          <option key={d.port} value={d.port}>
                            {d.port} — {d.detected_board}
                          </option>
                        ))
                      )}
                    </select>
                  </label>
                  <label>
                    Baudrate
                    <select value={baudrate} onChange={(e) => setBaudrate(Number(e.target.value))}>
                      {STANDARD_BAUDRATES.map((b) => (
                        <option key={b} value={b}>
                          {b === 74880 ? '74880 (ESP Boot)' : b}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="btn-row">
                    <button
                      type="button"
                      onClick={() => sendCommand({ action: 'SERIAL_OPEN', port: activePort, baudrate })}
                    >
                      Open
                    </button>
                    <button
                      type="button"
                      onClick={() => sendCommand({ action: 'SERIAL_CLOSE', port: activePort })}
                    >
                      Close
                    </button>
                    <button
                      type="button"
                      onClick={() => sendCommand({ action: 'BOARD_RESET', port: activePort, mode: 'normal' })}
                    >
                      Reset
                    </button>
                  </div>
                </div>
              </section>

              <section className="card">
                <div className="section-title">
                  Interactive Pinout ({activeBoardId})
                </div>
                <BoardPinoutSvg boardName={activeBoardId} pins={pins} />
              </section>
            </>
          )}

          {sidebarTab === 'libraries' && (
            <LibraryManager
              apiBase={API_BASE}
              projectPath={projectPath}
              authHeaders={authHeaders}
              onFilesChanged={async () => loadProjectFiles()}
            />
          )}

          {sidebarTab === 'boards' && (
            <BoardProjectManager
              apiBase={API_BASE}
              projects={projects}
              activeProject={projectPath}
              activeEnv={activeEnv}
              kbBoards={kbBoards}
              activePort={activePort}
              authHeaders={authHeaders}
              onSelectProject={handleSelectProject}
              onRefreshProjects={refreshProjects}
              onFilesChanged={async () => loadProjectFiles()}
            />
          )}

          {sidebarTab === 'wiring' && (
            <WiringAssistant
              apiBase={API_BASE}
              kbBoards={kbBoards}
              kbComponents={kbComponents}
              authHeaders={authHeaders}
            />
          )}
            </aside>
            <div
              className="resizer-v"
              role="separator"
              aria-orientation="vertical"
              title="Drag to resize left sidebar"
              onMouseDown={(e) => startHorizontalResize('left', e.clientX)}
            />
          </>
        )}

        {/* Panel 2 & 3: Center (Monaco Editor / DiffEditor + Resizable Console) */}
        <main className="panel-center">
          {!layout.consoleExpanded && (
            <div className="editor-pane">
              {diffCandidate !== null ? (
                <div className="diff-wrap">
                  <div className="diff-toolbar">
                    <span>Monaco Diff Preview ({activeFile})</span>
                    <div className="btn-row">
                      <button
                        type="button"
                        onClick={() => {
                          setCode(diffCandidate);
                          setDiffCandidate(null);
                        }}
                      >
                        Apply to Editor
                      </button>
                      <button type="button" onClick={() => setDiffCandidate(null)}>
                        Close Diff
                      </button>
                    </div>
                  </div>
                  <div style={{ flex: 1, minHeight: 0 }}>
                    <DiffEditor
                      height="100%"
                      language={editorLang}
                      original={code}
                      modified={diffCandidate}
                      theme="vs-dark"
                      options={{ readOnly: true, renderSideBySide: true, automaticLayout: true }}
                    />
                  </div>
                </div>
              ) : (
                <Editor
                  height="100%"
                  language={editorLang}
                  value={code}
                  onChange={(val) => setCode(val ?? '')}
                  theme="vs-dark"
                  options={{
                    minimap: { enabled: false },
                    fontSize: 13.5,
                    lineHeight: 22,
                    fontFamily: "'JetBrains Mono', ui-monospace, Consolas, monospace",
                    fontLigatures: true,
                    automaticLayout: true,
                  }}
                />
              )}
            </div>
          )}

          {!layout.consoleExpanded && (
            <div
              className="resizer-h"
              role="separator"
              aria-orientation="horizontal"
              title="Drag to resize console height"
              onMouseDown={(e) => startConsoleResize(e.clientY)}
            />
          )}

          <section
            className="console-pane"
            style={{
              height: layout.consoleExpanded ? '100%' : `${layout.consoleHeight}px`,
              flex: layout.consoleExpanded ? 1 : undefined,
            }}
          >
            <div className="tab-bar">
              <button
                type="button"
                className={activeTab === 'serial' ? 'tab-active' : ''}
                onClick={() => setActiveTab('serial')}
              >
                Serial Monitor
              </button>
              <button
                type="button"
                className={activeTab === 'plotter' ? 'tab-active' : ''}
                onClick={() => setActiveTab('plotter')}
              >
                Serial Plotter
              </button>
              <button
                type="button"
                className={activeTab === 'build' ? 'tab-active' : ''}
                onClick={() => setActiveTab('build')}
              >
                Build Output {buildLog ? (buildLog.success ? '(OK)' : '(FAIL)') : ''}
              </button>
              <button
                type="button"
                data-testid="tab-memory-partitions"
                className={activeTab === 'memory' ? 'tab-active' : ''}
                onClick={() => setActiveTab('memory')}
              >
                Memory &amp; Partitions
              </button>
              <button
                type="button"
                className={activeTab === 'agent' ? 'tab-active' : ''}
                onClick={() => setActiveTab('agent')}
              >
                AI Chat &amp; Terminal
              </button>
              <div style={{ flex: 1 }} />
              <button type="button" title="Quick Command Palette (Ctrl+K)" onClick={() => setCmdOpen(true)}>
                Ctrl+K
              </button>
              <button
                type="button"
                onClick={() => setLayout((p) => ({ ...p, consoleExpanded: !p.consoleExpanded }))}
              >
                {layout.consoleExpanded ? 'Restore Split' : 'Expand Console'}
              </button>
            </div>

            {activeTab === 'serial' && (
              <SerialMonitor
                apiBase={API_BASE}
                sessionToken={sessionToken}
                projectPath={projectPath}
                activeEnv={activeEnv}
                lines={serialLines}
                pausedPort={pausedPort}
                activePort={activePort}
                availablePorts={devices.map((d) => d.port)}
                onSend={(port, payload) =>
                  sendCommand({
                    action: 'SERIAL_SEND',
                    port,
                    payload,
                    append_newline: true,
                  })
                }
                onOpenAll={() => {
                  for (const d of devices) {
                    sendCommand({ action: 'SERIAL_OPEN', port: d.port, baudrate });
                  }
                }}
                onClear={clearSerial}
              />
            )}

            {activeTab === 'plotter' && <SerialPlotter lines={serialLines} />}

            {activeTab === 'build' && (
              <div className="serial-log-viewport">
                {!buildLog ? (
                  <div className="empty-state">
                    Klik Compile atau Flash untuk melihat log asli PlatformIO (`pio run`).
                  </div>
                ) : (
                  <pre className="build-pre">{buildLog.raw_log}</pre>
                )}
              </div>
            )}

            {activeTab === 'memory' && (
              <MemoryPartitionStudio
                apiBase={API_BASE}
                sessionToken={sessionToken}
                projectPath={projectPath}
                activeEnv={activeEnv}
                onFilesUpdated={() => void loadProjectFiles()}
              />
            )}

            {activeTab === 'agent' && (
              <AgentTerminalPanel
                apiBase={API_BASE}
                projectPath={projectPath}
                activePort={activePort}
                authHeaders={authHeaders}
                sessionToken={sessionToken}
                onPreviewDiff={(suggested) => {
                  setDiffCandidate(suggested);
                  setLayout((p) => ({ ...p, consoleExpanded: false }));
                }}
              />
            )}
          </section>
        </main>

        {/* Panel 4: Right Telemetry & Agent Feed (Resizable & Collapsible to 34px Strip) */}
        {!layout.showRight ? (
          <div className="collapsed-rail collapsed-rail-right" data-testid="ide-right-collapsed">
            <button
              type="button"
              className="collapsed-rail-btn"
              aria-label="Expand Right Telemetry"
              title="Expand Telemetry Sidebar"
              onClick={() => setLayout((p) => ({ ...p, showRight: true }))}
            >
              «
            </button>
            <span className="collapsed-rail-label">Telemetry</span>
          </div>
        ) : (
          <>
            <div
              className="resizer-v"
              data-testid="ide-right-resizer"
              role="separator"
              aria-orientation="vertical"
              title="Drag to resize right panel"
              onMouseDown={(e) => startHorizontalResize('right', e.clientX)}
            />
            <div
              data-testid="ide-right-rail"
              style={{ width: `${layout.rightWidth}px`, display: 'flex', flexDirection: 'column', minHeight: 0 }}
            >
              <div className="rail-top-bar" style={{ padding: '8px 10px', background: '#0f172a', borderLeft: '1px solid #1e293b' }}>
                <span>Telemetry &amp; Feed</span>
                <button
                  type="button"
                  className="collapsed-rail-btn"
                  aria-label="Minimize Right Telemetry"
                  title="Minimize Telemetry Sidebar"
                  onClick={() => setLayout((p) => ({ ...p, showRight: false }))}
                >
                  »
                </button>
              </div>
              <TelemetryPanel
                apiBase={API_BASE}
                sessionToken={sessionToken}
                activePort={activePort}
                activeBoardId={activeBoardId}
                telemetry={telemetry}
                hazards={hazards}
                activities={activities}
              />
            </div>
          </>
        )}
      </div>

      {cmdOpen && (
        <div className="cmd-palette-backdrop" role="dialog" aria-label="Command Palette" onClick={() => setCmdOpen(false)}>
          <div className="cmd-palette-box" onClick={(e) => e.stopPropagation()}>
            <input
              className="text-input"
              style={{ width: '100%' }}
              autoFocus
              value={cmdQuery}
              onChange={(e) => setCmdQuery(e.target.value)}
              placeholder="Jump to panel (Topology, Controller, Blynk, Calibration, Serial, AI Chat)..."
            />
            <div className="cmd-palette-list">
              {[
                {
                  label: 'Open Live Hardware Topology (New Tab)',
                  run: () => window.open(buildTabUrl('/topology'), '_blank', 'noopener,noreferrer'),
                },
                {
                  label: 'Open MicronLink Controller Dashboard (New Tab)',
                  run: () => window.open(buildTabUrl('/controller'), '_blank', 'noopener,noreferrer'),
                },
                {
                  label: 'Open IoT Stack, Calibration & Trial-Error Lab (New Tab)',
                  run: () => window.open(buildTabUrl('/lab'), '_blank', 'noopener,noreferrer'),
                },
                { label: 'AI Chat & Terminal', run: () => setActiveTab('agent') },
                { label: 'Memory & Partition Map Analyzer', run: () => setActiveTab('memory') },
                { label: 'Serial Monitor', run: () => setActiveTab('serial') },
                { label: 'Serial Plotter', run: () => setActiveTab('plotter') },
                { label: 'Wiring Assistant (SVG Schematic)', run: () => setSidebarTab('wiring') },
                { label: 'Board & Project Manager', run: () => setSidebarTab('boards') },
                { label: 'Library Manager', run: () => setSidebarTab('libraries') },
                {
                  label: 'Export Diagnostics Report (Sanitized Markdown)',
                  run: () => document.querySelector<HTMLButtonElement>('[data-testid="topbar-diag-btn"]')?.click(),
                },
              ]
                .filter((c) => c.label.toLowerCase().includes(cmdQuery.toLowerCase()))
                .map((c) => (
                  <button
                    key={c.label}
                    className="cmd-item"
                    onClick={() => {
                      c.run();
                      setCmdOpen(false);
                      setCmdQuery('');
                    }}
                  >
                    {c.label}
                  </button>
                ))}
            </div>
          </div>
        </div>
      )}

      {diagOpen && (
        <div
          className="cmd-palette-backdrop"
          style={{ paddingTop: 40 }}
          role="dialog"
          aria-label="Sanitized Diagnostics Bundle"
          data-testid="diag-bundle-modal"
          onClick={() => setDiagOpen(false)}
        >
          <div
            className="cmd-palette-box"
            style={{ width: 'min(780px, 94vw)', maxHeight: '86vh', overflowY: 'auto' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="wb-section-title" style={{ marginBottom: 8 }}>
              <strong>Sanitized Diagnostics Report (Markdown)</strong>
              <button type="button" className="btn-sm" onClick={() => setDiagOpen(false)}>
                Close
              </button>
            </div>
            <div className="hint-text" style={{ marginBottom: 8 }}>
              Session tokens, API keys, and local user paths are automatically redacted prior to export.
            </div>
            <div className="inline-row" style={{ gap: 8, marginBottom: 8 }}>
              <button
                type="button"
                className="btn-accent"
                disabled={diagBusy || !diagMarkdown}
                onClick={() => {
                  const blob = new Blob([diagMarkdown], { type: 'text/markdown;charset=utf-8' });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement('a');
                  a.href = url;
                  a.download = `micronapp-diagnostics-${Date.now()}.md`;
                  document.body.appendChild(a);
                  a.click();
                  document.body.removeChild(a);
                  URL.revokeObjectURL(url);
                }}
              >
                Download .md
              </button>
              <button
                type="button"
                className="btn-sm"
                disabled={diagBusy || !diagMarkdown}
                onClick={() => {
                  if (navigator.clipboard) {
                    void navigator.clipboard.writeText(diagMarkdown);
                    setDiagCopied(true);
                    setTimeout(() => setDiagCopied(false), 1800);
                  }
                }}
              >
                {diagCopied ? 'Copied!' : 'Copy Markdown'}
              </button>
            </div>
            {diagBusy ? (
              <div className="hint-text">Collecting diagnostics...</div>
            ) : (
              <pre
                className="build-pre"
                data-testid="diag-bundle-preview"
                style={{
                  maxHeight: 380,
                  overflow: 'auto',
                  margin: 0,
                  padding: '10px 12px',
                  background: '#070d19',
                  border: '1px solid #1e293b',
                  borderRadius: 6,
                }}
              >
                {diagMarkdown}
              </pre>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
