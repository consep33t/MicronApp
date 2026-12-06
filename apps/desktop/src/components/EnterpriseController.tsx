import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useWorkbenchLayout } from '../hooks/useWorkbenchLayout';
import type { ConnectedDevice, TelemetrySnapshot } from '../types';
import { GRID_COLS, resolveGridCollisions } from '../utils/gridLayout';

type WidgetKind =
  | 'switch'
  | 'button'
  | 'slider'
  | 'gauge'
  | 'stat'
  | 'led'
  | 'rgb'
  | 'joystick'
  | 'chart'
  | 'terminal';

interface ControllerWidget {
  id: string;
  title: string;
  kind: WidgetKind;
  vpin: string;
  topic: string;
  x: number; // 1..12
  y: number; // 1..24
  w: number; // 2..12
  h: number; // 1..4
  accent?: string;
  min?: number;
  max?: number;
  unit?: string;
  calProfileId?: number | null;
  value: string | number;
}

interface AutomationRule {
  id: number;
  name: string;
  metric: string;
  operator: string;
  threshold: number;
  action_type: string;
  action_target: string;
  action_payload: string;
  enabled: boolean;
  triggered_count: number;
}

interface CalProfile {
  id: number;
  sensor_name: string;
  unit: string;
  slope: number;
  offset: number;
  r_squared: number;
}

interface DashboardMeta {
  name: string;
  updated_at: string;
}

interface EnterpriseControllerProps {
  apiBase: string;
  sessionToken: string;
  projectPath: string;
  activePort: string;
  baudrate: number;
  devices: ConnectedDevice[];
  telemetry: TelemetrySnapshot;
  serialLines: string[];
  onOpenPort: (port: string, baud: number) => void;
  onClosePort: (port: string) => void;
  onResetBoard: (port: string) => void;
  onSendSerial: (port: string, payload: string) => void;
  onFilesUpdated: () => void;
}

const ROW_STEP_PX = 124; // 112px row + 12px gap

const ACCENT_PRESETS = ['#38bdf8', '#10b981', '#f59e0b', '#a855f7', '#ef4444', '#ec4899'];
const RGB_PRESETS = ['#ef4444', '#f59e0b', '#10b981', '#38bdf8', '#6366f1', '#ec4899', '#ffffff'];

const DEFAULT_WIDGETS: ControllerWidget[] = [
  {
    id: 'w-led',
    title: 'Onboard LED / Relay',
    kind: 'switch',
    vpin: 'V0',
    topic: 'iot/micronlink/node/V0',
    x: 1,
    y: 1,
    w: 4,
    h: 1,
    accent: '#10b981',
    value: 0,
  },
  {
    id: 'w-pwm',
    title: 'PWM Dimmer / Servo',
    kind: 'slider',
    vpin: 'V1',
    topic: 'iot/micronlink/node/V1',
    x: 5,
    y: 1,
    w: 4,
    h: 2,
    accent: '#38bdf8',
    min: 0,
    max: 255,
    unit: 'PWM',
    value: 128,
  },
  {
    id: 'w-gauge',
    title: 'Sensor Gauge',
    kind: 'gauge',
    vpin: 'V2',
    topic: 'iot/micronlink/node/V2',
    x: 9,
    y: 1,
    w: 4,
    h: 2,
    accent: '#38bdf8',
    min: 0,
    max: 100,
    unit: '°C',
    value: 0,
  },
  {
    id: 'w-stat',
    title: 'Bus / ADC Readout',
    kind: 'stat',
    vpin: 'V1',
    topic: 'iot/micronlink/node/V1',
    x: 1,
    y: 2,
    w: 4,
    h: 1,
    accent: '#f59e0b',
    unit: 'V',
    value: 0,
  },
  {
    id: 'w-rgb',
    title: 'RGB LED Color',
    kind: 'rgb',
    vpin: 'V3',
    topic: 'iot/micronlink/node/V3',
    x: 1,
    y: 3,
    w: 4,
    h: 2,
    accent: '#a855f7',
    value: '#38bdf8',
  },
  {
    id: 'w-joy',
    title: 'Motor / Servo D-Pad',
    kind: 'joystick',
    vpin: 'V4',
    topic: 'iot/micronlink/node/V4',
    x: 5,
    y: 3,
    w: 4,
    h: 2,
    accent: '#10b981',
    value: 'STOP',
  },
  {
    id: 'w-term',
    title: 'Device Command Console',
    kind: 'terminal',
    vpin: 'V9',
    topic: 'iot/micronlink/node/cmd',
    x: 9,
    y: 3,
    w: 4,
    h: 2,
    accent: '#38bdf8',
    value: '',
  },
  {
    id: 'w-chart',
    title: 'Live Signal Trend',
    kind: 'chart',
    vpin: 'V2',
    topic: 'iot/micronlink/node/V2',
    x: 1,
    y: 5,
    w: 12,
    h: 2,
    accent: '#38bdf8',
    unit: 'val',
    value: 0,
  },
];

const PALETTE_ITEMS: { kind: WidgetKind; label: string; hint: string; w: number; h: number }[] = [
  { kind: 'switch', label: 'Toggle Switch', hint: 'Digital 0/1', w: 4, h: 1 },
  { kind: 'button', label: 'Push Button', hint: 'Momentary', w: 3, h: 1 },
  { kind: 'slider', label: 'PWM Slider', hint: '0..255 / Servo', w: 4, h: 2 },
  { kind: 'gauge', label: 'Arc Gauge', hint: 'Live Sensor', w: 4, h: 2 },
  { kind: 'stat', label: 'Numeric Stat', hint: 'Calibrated Value', w: 3, h: 1 },
  { kind: 'led', label: 'Status LED', hint: 'State Orb', w: 3, h: 1 },
  { kind: 'rgb', label: 'RGB Picker', hint: 'Hex / NeoPixel', w: 4, h: 2 },
  { kind: 'joystick', label: 'Motor D-Pad', hint: '4-Way Control', w: 4, h: 2 },
  { kind: 'chart', label: 'Signal Chart', hint: 'Live Trend', w: 8, h: 2 },
  { kind: 'terminal', label: 'Mini Console', hint: 'Send Raw Line', w: 4, h: 2 },
];

function normalizeWidgetLayout(rawWidgets: Partial<ControllerWidget>[]): ControllerWidget[] {
  let cursorX = 1;
  let cursorY = 1;
  return resolveGridCollisions(
    rawWidgets.map((raw, idx) => {
      const kind = (raw.kind ?? 'switch') as WidgetKind;
      const defMeta = PALETTE_ITEMS.find((p) => p.kind === kind);
      const w = Math.max(2, Math.min(GRID_COLS, Number(raw.w ?? defMeta?.w ?? 4)));
      const h = Math.max(1, Math.min(4, Number(raw.h ?? defMeta?.h ?? 2)));
      let x = Number(raw.x);
      let y = Number(raw.y);
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < 1 || y < 1) {
        if (cursorX + w - 1 > GRID_COLS) {
          cursorX = 1;
          cursorY += 2;
        }
        x = cursorX;
        y = cursorY;
        cursorX += w;
      }
      x = Math.max(1, Math.min(GRID_COLS - w + 1, Math.round(x)));
      y = Math.max(1, Math.round(y));
      return {
        id: raw.id ?? `w-${idx}-${Date.now()}`,
        title: raw.title ?? `Widget ${idx + 1}`,
        kind,
        vpin: raw.vpin ?? `V${idx}`,
        topic: raw.topic ?? `iot/micronlink/node/V${idx}`,
        x,
        y,
        w,
        h,
        accent: raw.accent ?? '#38bdf8',
        min: raw.min ?? 0,
        max: raw.max ?? (kind === 'slider' ? 255 : 100),
        unit: raw.unit ?? '',
        calProfileId: raw.calProfileId ?? null,
        value: raw.value ?? 0,
      };
    }),
  );
}

export function EnterpriseController({
  apiBase,
  sessionToken,
  projectPath,
  activePort,
  baudrate,
  devices,
  telemetry,
  serialLines,
  onOpenPort,
  onClosePort,
  onResetBoard,
  onSendSerial,
  onFilesUpdated,
}: EnterpriseControllerProps) {
  const [subTab, setSubTab] = useState<'dashboard' | 'rules' | 'fleet'>('dashboard');
  const [editMode, setEditMode] = useState<boolean>(true);
  const {
    layout: panelLayout,
    startResizeLeft,
    startResizeRight,
    toggleLeft,
    toggleRight,
  } = useWorkbenchLayout('micron_ctrl_layout_v1');

  const [dashboardName, setDashboardName] = useState<string>('default');
  const [dashboards, setDashboards] = useState<DashboardMeta[]>([{ name: 'default', updated_at: '' }]);
  const [newDashName, setNewDashName] = useState<string>('');

  const [targetPort, setTargetPort] = useState<string>(activePort);
  const [localBaud, setLocalBaud] = useState<number>(baudrate);
  const [transport, setTransport] = useState<'hybrid' | 'serial' | 'mqtt'>('hybrid');
  const [widgets, setWidgets] = useState<ControllerWidget[]>(DEFAULT_WIDGETS);
  const [selectedId, setSelectedId] = useState<string | null>(DEFAULT_WIDGETS[0].id);
  const [calProfiles, setCalProfiles] = useState<CalProfile[]>([]);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);
  const [recStartedAt, setRecStartedAt] = useState<number>(0);
  const [recordedSamples, setRecordedSamples] = useState<
    { ts_iso: string; elapsed_ms: number; source: 'tx' | 'rx'; vpin: string; value: string }[]
  >([]);
  const lastRecSerialLenRef = useRef<number>(serialLines.length);
  const [importJsonText, setImportJsonText] = useState<string>('');
  const [termDrafts, setTermDrafts] = useState<Record<string, string>>({});

  // Real drag & resize state
  const gridRef = useRef<HTMLDivElement | null>(null);
  const [ghostRect, setGhostRect] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);

  // Automation Rules state
  const [rules, setRules] = useState<AutomationRule[]>([]);
  const [ruleName, setRuleName] = useState('High Temp Fan Trigger');
  const [ruleMetric, setRuleMetric] = useState('V2');
  const [ruleOp, setRuleOp] = useState('>');
  const [ruleThreshold, setRuleThreshold] = useState('35');
  const [ruleActionType, setRuleActionType] = useState<'mqtt_publish' | 'serial_cmd' | 'alert'>(
    'mqtt_publish',
  );
  const [ruleTarget, setRuleTarget] = useState('iot/micronlink/node/V0');
  const [rulePayload, setRulePayload] = useState('1');

  useEffect(() => {
    setTargetPort(activePort);
  }, [activePort]);

  const authHeaders = useCallback(
    (): HeadersInit => ({
      Authorization: `Bearer ${sessionToken}`,
      'Content-Type': 'application/json',
    }),
    [sessionToken],
  );

  const loadDashboardByName = useCallback(
    async (name: string) => {
      if (!sessionToken) return;
      const res = await fetch(
        `${apiBase}/api/enterprise/dashboard?name=${encodeURIComponent(name)}`,
        { headers: authHeaders() },
      );
      if (res.ok) {
        const dData = (await res.json()) as { ok: boolean; widgets?: Partial<ControllerWidget>[] | null };
        if (dData.ok && Array.isArray(dData.widgets) && dData.widgets.length > 0) {
          const norm = normalizeWidgetLayout(dData.widgets);
          setWidgets(norm);
          setSelectedId(norm[0]?.id ?? null);
        } else {
          setWidgets(DEFAULT_WIDGETS);
          setSelectedId(DEFAULT_WIDGETS[0].id);
        }
      }
    },
    [apiBase, authHeaders, sessionToken],
  );

  const loadPersisted = useCallback(async () => {
    if (!sessionToken) return;
    const [dlRes, rRes, cRes] = await Promise.all([
      fetch(`${apiBase}/api/enterprise/dashboards`, { headers: authHeaders() }),
      fetch(`${apiBase}/api/enterprise/rules`, { headers: authHeaders() }),
      fetch(`${apiBase}/api/calibration/list?limit=20`, { headers: authHeaders() }),
    ]);
    if (dlRes.ok) {
      const dl = (await dlRes.json()) as { ok: boolean; dashboards?: DashboardMeta[] };
      if (dl.ok && dl.dashboards && dl.dashboards.length > 0) {
        setDashboards(dl.dashboards);
      }
    }
    if (rRes.ok) {
      const rData = (await rRes.json()) as { ok: boolean; rules?: AutomationRule[] };
      if (rData.ok && rData.rules) setRules(rData.rules);
    }
    if (cRes.ok) {
      const cData = (await cRes.json()) as { ok: boolean; profiles?: CalProfile[] };
      if (cData.ok && cData.profiles) setCalProfiles(cData.profiles);
    }
    await loadDashboardByName(dashboardName);
  }, [apiBase, authHeaders, dashboardName, loadDashboardByName, sessionToken]);

  useEffect(() => {
    void loadPersisted();
  }, [loadPersisted]);

  // Parse live MicronLink Virtual Pin frames from serial stream
  const liveVpins = useMemo(() => {
    const latest: Record<string, number> = {};
    const series: Record<string, number[]> = {};
    for (const line of serialLines) {
      if (!line.includes('"ml":"vpin"')) continue;
      try {
        const parsed = JSON.parse(line.trim()) as { ml?: string; pin?: string; val?: number };
        if (parsed.ml === 'vpin' && parsed.pin && typeof parsed.val === 'number') {
          latest[parsed.pin] = parsed.val;
          if (!series[parsed.pin]) series[parsed.pin] = [];
          series[parsed.pin].push(parsed.val);
          if (series[parsed.pin].length > 50) series[parsed.pin].shift();
        }
      } catch {
        // ignore non-JSON
      }
    }
    return { latest, series };
  }, [serialLines]);

  const applyWidgetCalibration = (
    widget: ControllerWidget,
    raw: number | undefined,
  ): number | undefined => {
    if (raw === undefined) return undefined;
    if (!widget.calProfileId) return raw;
    const prof = calProfiles.find((p) => p.id === widget.calProfileId);
    if (!prof) return raw;
    return prof.slope * raw + prof.offset;
  };

  // Record real incoming MicronLink vpin frames whenever session recorder is active
  useEffect(() => {
    if (!recording) {
      lastRecSerialLenRef.current = serialLines.length;
      return;
    }
    const prevLen = lastRecSerialLenRef.current;
    if (serialLines.length <= prevLen) return;
    const newLines = serialLines.slice(prevLen);
    lastRecSerialLenRef.current = serialLines.length;
    const added: { ts_iso: string; elapsed_ms: number; source: 'tx' | 'rx'; vpin: string; value: string }[] = [];
    const now = Date.now();
    for (const line of newLines) {
      if (!line.includes('"ml":"vpin"')) continue;
      try {
        const parsed = JSON.parse(line.trim()) as { ml?: string; pin?: string; val?: number };
        if (parsed.ml === 'vpin' && parsed.pin && typeof parsed.val === 'number') {
          added.push({
            ts_iso: new Date(now).toISOString(),
            elapsed_ms: Math.max(0, now - recStartedAt),
            source: 'rx',
            vpin: parsed.pin,
            value: String(parsed.val),
          });
        }
      } catch {
        // ignore non-JSON
      }
    }
    if (added.length > 0) {
      setRecordedSamples((prev) => [...prev, ...added].slice(-5000));
    }
  }, [recStartedAt, recording, serialLines]);

  const exportRecordedCsv = () => {
    if (recordedSamples.length === 0) return;
    const rows = ['ts_iso,elapsed_ms,source,vpin,value'];
    for (const s of recordedSamples) {
      rows.push(`${s.ts_iso},${s.elapsed_ms},${s.source},${s.vpin},"${s.value.replace(/"/g, '""')}"`);
    }
    const blob = new Blob([rows.join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `micronlink-session-${dashboardName}-${Date.now()}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setStatusMsg(`Exported ${recordedSamples.length} recorded session samples to CSV.`);
  };

  const dispatchCommand = async (widget: ControllerWidget, nextVal: string | number) => {
    setWidgets((prev) => prev.map((w) => (w.id === widget.id ? { ...w, value: nextVal } : w)));
    if (recording) {
      const now = Date.now();
      setRecordedSamples((prev) =>
        [
          ...prev,
          {
            ts_iso: new Date(now).toISOString(),
            elapsed_ms: Math.max(0, now - recStartedAt),
            source: 'tx' as const,
            vpin: widget.vpin,
            value: String(nextVal),
          },
        ].slice(-5000),
      );
    }
    if ((transport === 'hybrid' || transport === 'serial') && targetPort) {
      onSendSerial(targetPort, `ML:${widget.vpin}=${nextVal}`);
    }
    if ((transport === 'hybrid' || transport === 'mqtt') && sessionToken) {
      await fetch(`${apiBase}/api/iot/mqtt/publish`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          topic: widget.topic,
          payload: String(nextVal),
          qos: 1,
        }),
      });
    }
    setStatusMsg(`Sent ${widget.vpin}=${nextVal} via ${transport.toUpperCase()} -> ${targetPort}`);
  };

  const createWidgetAt = (kind: WidgetKind, x?: number, y?: number) => {
    const meta = PALETTE_ITEMS.find((p) => p.kind === kind);
    const w = meta?.w ?? 4;
    const h = meta?.h ?? 2;
    const maxY = widgets.reduce((acc, item) => Math.max(acc, item.y + item.h), 1);
    const col = x !== undefined ? Math.max(1, Math.min(GRID_COLS - w + 1, x)) : 1;
    const row = y !== undefined ? Math.max(1, y) : maxY;
    const vpin = `V${Math.min(31, widgets.length)}`;
    const created: ControllerWidget = {
      id: `w-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      title: `${meta?.label ?? kind} ${vpin}`,
      kind,
      vpin,
      topic: `iot/micronlink/node/${vpin}`,
      x: col,
      y: row,
      w,
      h,
      accent: '#38bdf8',
      min: 0,
      max: kind === 'slider' ? 255 : 100,
      unit: kind === 'slider' ? 'PWM' : '',
      calProfileId: null,
      value: kind === 'rgb' ? '#38bdf8' : kind === 'joystick' ? 'STOP' : 0,
    };
    setWidgets((prev) => resolveGridCollisions([...prev, created], created.id));
    setSelectedId(created.id);
    setSubTab('dashboard');
    setStatusMsg(`Added ${created.title} at grid (${col}, ${row}) size ${w}x${h}.`);
  };

  // Convert pointer clientX/clientY to snapped 12-col grid coordinates
  const pointToGrid = (clientX: number, clientY: number) => {
    const rect = gridRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return { col: 1, row: 1, colPx: 80 };
    const colPx = rect.width / GRID_COLS;
    const col = Math.max(1, Math.min(GRID_COLS, Math.floor((clientX - rect.left) / colPx) + 1));
    const row = Math.max(1, Math.floor((clientY - rect.top) / ROW_STEP_PX) + 1);
    return { col, row, colPx };
  };

  // REAL Pointer Drag-to-Move with live real-time collision avoidance
  const startWidgetDrag = (ev: React.MouseEvent, widget: ControllerWidget) => {
    if (!editMode) return;
    ev.preventDefault();
    ev.stopPropagation();
    setSelectedId(widget.id);
    setDraggingId(widget.id);

    const startX = ev.clientX;
    const startY = ev.clientY;
    const initCol = widget.x;
    const initRow = widget.y;
    const rect = gridRef.current?.getBoundingClientRect();
    const colPx = rect && rect.width > 0 ? rect.width / GRID_COLS : 80;

    let latestX = initCol;
    let latestY = initRow;
    setGhostRect({ x: initCol, y: initRow, w: widget.w, h: widget.h });

    const onMove = (moveEv: MouseEvent) => {
      const dCols = Math.round((moveEv.clientX - startX) / colPx);
      const dRows = Math.round((moveEv.clientY - startY) / ROW_STEP_PX);
      const nextX = Math.max(1, Math.min(GRID_COLS - widget.w + 1, initCol + dCols));
      const nextY = Math.max(1, initRow + dRows);
      if (nextX !== latestX || nextY !== latestY) {
        latestX = nextX;
        latestY = nextY;
        setGhostRect({ x: latestX, y: latestY, w: widget.w, h: widget.h });
        setWidgets((prev) =>
          resolveGridCollisions(
            prev.map((w) => (w.id === widget.id ? { ...w, x: latestX, y: latestY } : w)),
            widget.id,
          ),
        );
      }
    };

    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      setDraggingId(null);
      setGhostRect(null);
      setWidgets((prev) =>
        resolveGridCollisions(
          prev.map((w) => (w.id === widget.id ? { ...w, x: latestX, y: latestY } : w)),
          widget.id,
        ),
      );
      setStatusMsg(`Moved "${widget.title}" -> col ${latestX}, row ${latestY}`);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // REAL 3-Edge Direct Resize (Right Edge 'e', Bottom Edge 's', Corner 'se') with live collision push
  const startWidgetResize = (
    ev: React.MouseEvent,
    widget: ControllerWidget,
    axis: 'e' | 's' | 'se',
  ) => {
    if (!editMode) return;
    ev.preventDefault();
    ev.stopPropagation();
    setSelectedId(widget.id);

    const startX = ev.clientX;
    const startY = ev.clientY;
    const initW = widget.w;
    const initH = widget.h;
    const rect = gridRef.current?.getBoundingClientRect();
    const colPx = rect && rect.width > 0 ? rect.width / GRID_COLS : 80;

    let latestW = initW;
    let latestH = initH;
    setGhostRect({ x: widget.x, y: widget.y, w: initW, h: initH });

    const onMove = (moveEv: MouseEvent) => {
      const dCols = axis === 's' ? 0 : Math.round((moveEv.clientX - startX) / colPx);
      const dRows = axis === 'e' ? 0 : Math.round((moveEv.clientY - startY) / ROW_STEP_PX);
      const nextW = Math.max(2, Math.min(GRID_COLS - widget.x + 1, initW + dCols));
      const nextH = Math.max(1, Math.min(4, initH + dRows));
      if (nextW !== latestW || nextH !== latestH) {
        latestW = nextW;
        latestH = nextH;
        setGhostRect({ x: widget.x, y: widget.y, w: latestW, h: latestH });
        setWidgets((prev) =>
          resolveGridCollisions(
            prev.map((w) => (w.id === widget.id ? { ...w, w: latestW, h: latestH } : w)),
            widget.id,
          ),
        );
      }
    };

    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      setGhostRect(null);
      setWidgets((prev) =>
        resolveGridCollisions(
          prev.map((w) => (w.id === widget.id ? { ...w, w: latestW, h: latestH } : w)),
          widget.id,
        ),
      );
      setStatusMsg(`Resized "${widget.title}" -> ${latestW}x${latestH}`);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // HTML5 Drag & Drop from Left Palette directly onto Canvas cell
  const handlePaletteDragStart = (ev: React.DragEvent, kind: WidgetKind) => {
    ev.dataTransfer.setData('application/x-micron-widget', kind);
    ev.dataTransfer.effectAllowed = 'copy';
  };

  const handleCanvasDragOver = (ev: React.DragEvent) => {
    if (!editMode) return;
    ev.preventDefault();
    ev.dataTransfer.dropEffect = 'copy';
    const { col, row } = pointToGrid(ev.clientX, ev.clientY);
    setGhostRect({ x: Math.min(col, GRID_COLS - 3), y: row, w: 4, h: 2 });
  };

  const handleCanvasDrop = (ev: React.DragEvent) => {
    ev.preventDefault();
    setGhostRect(null);
    const kind = ev.dataTransfer.getData('application/x-micron-widget') as WidgetKind;
    if (!kind) return;
    const { col, row } = pointToGrid(ev.clientX, ev.clientY);
    createWidgetAt(kind, col, row);
  };

  const duplicateSelected = () => {
    if (!selectedWidget) return;
    const copy: ControllerWidget = {
      ...selectedWidget,
      id: `w-${Date.now()}`,
      title: `${selectedWidget.title} (Copy)`,
      y: selectedWidget.y + selectedWidget.h,
    };
    setWidgets((prev) => resolveGridCollisions([...prev, copy], copy.id));
    setSelectedId(copy.id);
    setStatusMsg(`Duplicated "${selectedWidget.title}".`);
  };

  const updateSelected = (patch: Partial<ControllerWidget>) => {
    if (!selectedId) return;
    const touchesGrid =
      patch.x !== undefined ||
      patch.y !== undefined ||
      patch.w !== undefined ||
      patch.h !== undefined;
    setWidgets((prev) => {
      const updated = prev.map((w) => (w.id === selectedId ? { ...w, ...patch } : w));
      return touchesGrid ? resolveGridCollisions(updated, selectedId) : updated;
    });
  };

  const removeWidget = (id: string) => {
    setWidgets((prev) => prev.filter((w) => w.id !== id));
    if (selectedId === id) setSelectedId(null);
  };

  const saveDashboard = async (overrideName?: string) => {
    const targetName = (overrideName ?? dashboardName).trim() || 'default';
    const res = await fetch(`${apiBase}/api/enterprise/dashboard`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ name: targetName, widgets }),
    });
    const data = (await res.json()) as { ok: boolean; widget_count?: number };
    if (data.ok) {
      setStatusMsg(`Saved dashboard "${targetName}" (${data.widget_count} widgets) to SQLite.`);
      const dlRes = await fetch(`${apiBase}/api/enterprise/dashboards`, { headers: authHeaders() });
      if (dlRes.ok) {
        const dl = (await dlRes.json()) as { ok: boolean; dashboards?: DashboardMeta[] };
        if (dl.ok && dl.dashboards) setDashboards(dl.dashboards);
      }
    }
  };

  const createNamedDashboard = async () => {
    const clean = newDashName.trim();
    if (!clean) return;
    setDashboardName(clean);
    setNewDashName('');
    await saveDashboard(clean);
  };

  const exportReport = () => {
    const report = [
      `# micronApp Controller Snapshot Report (${dashboardName})`,
      `- **Project**: ${projectPath}`,
      `- **Target Port**: ${targetPort}`,
      `- **Connected Devices**: ${devices.map((d) => `${d.port} (${d.detected_board})`).join(', ') || 'None'}`,
      `- **Power Telemetry**: ${telemetry.status} (${telemetry.bus_v ?? 'N/A'}V, ${telemetry.current_ma ?? 'N/A'}mA)`,
      `- **Widgets**: ${widgets.length}`,
      `- **Automation Rules**: ${rules.length}`,
      ``,
      `## Live Virtual Pin Readings`,
      ...Object.entries(liveVpins.latest).map(([k, v]) => `- \`${k}\`: ${v}`),
    ].join('\n');
    const blob = new Blob([report], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `micronlink-${dashboardName}-${Date.now()}.md`;
    a.click();
    URL.revokeObjectURL(url);
    setStatusMsg('Exported Controller Markdown Snapshot Report.');
  };

  const installLib = async () => {
    const res = await fetch(`${apiBase}/api/libs/install-micronlink`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ project_path: projectPath }),
    });
    const data = (await res.json()) as { ok: boolean; installed_path?: string; error?: string };
    if (data.ok) {
      setStatusMsg(`Installed MicronLink C++ library to ${projectPath}/${data.installed_path}`);
      onFilesUpdated();
    } else {
      setStatusMsg(`Error: ${data.error ?? 'install failed'}`);
    }
  };

  const createRule = async () => {
    const res = await fetch(`${apiBase}/api/enterprise/rules`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        name: ruleName,
        metric: ruleMetric,
        operator: ruleOp,
        threshold: Number(ruleThreshold),
        action_type: ruleActionType,
        action_target: ruleTarget,
        action_payload: rulePayload,
      }),
    });
    const data = (await res.json()) as { ok: boolean; id?: number; error?: string };
    setStatusMsg(data.ok ? `Created Rule #${data.id}` : `Error: ${data.error ?? 'failed'}`);
    await loadPersisted();
  };

  const deleteRule = async (id: number) => {
    await fetch(`${apiBase}/api/enterprise/rules/delete`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ id }),
    });
    await loadPersisted();
  };

  const testEvaluateRule = async (metric: string, val: number) => {
    const res = await fetch(`${apiBase}/api/enterprise/rules/evaluate`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ metric, value: val }),
    });
    const data = (await res.json()) as { ok: boolean; triggered?: AutomationRule[] };
    setStatusMsg(
      data.ok
        ? `Evaluated ${metric}=${val}: ${data.triggered?.length ?? 0} rule(s) triggered.`
        : 'Eval failed',
    );
    await loadPersisted();
  };

  const selectedWidget = widgets.find((w) => w.id === selectedId) ?? null;
  const activeDev = devices.find((d) => d.port === targetPort);

  return (
    <div className="wb-shell">
      {/* Left Workbench Rail (Resizable & Collapsible to 34px Strip) */}
      {panelLayout.leftCollapsed ? (
        <div className="collapsed-rail collapsed-rail-left" data-testid="ctrl-left-collapsed">
          <button
            type="button"
            className="collapsed-rail-btn"
            aria-label="Expand Left Palette"
            title="Expand Palette Rail"
            onClick={toggleLeft}
          >
            »
          </button>
          <span className="collapsed-rail-label">Palette</span>
        </div>
      ) : (
        <>
          <aside className="wb-rail" data-testid="ctrl-left-rail" style={{ width: `${panelLayout.leftWidth}px` }}>
            <div className="rail-top-bar">
              <span>Hardware &amp; Palette</span>
              <button
                type="button"
                className="collapsed-rail-btn"
                aria-label="Minimize Left Palette"
                title="Minimize Left Rail"
                onClick={toggleLeft}
              >
                «
              </button>
            </div>
          <div className="wb-section">
            <div className="wb-section-title">
              <span>Hardware Link</span>
              <span className={activeDev?.is_open ? 'badge-ok' : 'badge-muted'}>
                {activeDev?.is_open ? 'OPEN' : 'IDLE'}
              </span>
            </div>
            <label className="field-label">
              Target Device
              <select
                className="select-input"
                aria-label="Target Hardware Port"
                value={targetPort}
                onChange={(e) => setTargetPort(e.target.value)}
              >
                {devices.length === 0 ? (
                  <option value={targetPort}>{targetPort} (manual)</option>
                ) : (
                  devices.map((d) => (
                    <option key={d.port} value={d.port}>
                      {d.port} — {d.detected_board}
                    </option>
                  ))
                )}
              </select>
            </label>
            <label className="field-label">
              Baudrate
              <select
                className="select-input"
                aria-label="Controller Baudrate"
                value={localBaud}
                onChange={(e) => setLocalBaud(Number(e.target.value))}
              >
                {[9600, 57600, 115200, 230400, 460800, 921600].map((b) => (
                  <option key={b} value={b}>
                    {b} bps
                  </option>
                ))}
              </select>
            </label>
            <div className="inline-row">
              <button
                className="btn-accent flex-grow"
                onClick={() => onOpenPort(targetPort, localBaud)}
              >
                Open
              </button>
              <button className="btn-sm" onClick={() => onClosePort(targetPort)}>
                Close
              </button>
              <button className="btn-sm" onClick={() => onResetBoard(targetPort)}>
                Reset
              </button>
            </div>
            <label className="field-label">
              Command Transport
              <select
                className="select-input"
                aria-label="Controller Transport Mode"
                value={transport}
                onChange={(e) => setTransport(e.target.value as 'hybrid' | 'serial' | 'mqtt')}
              >
                <option value="hybrid">Hybrid (Serial + MQTT)</option>
                <option value="serial">Serial Direct (Local)</option>
                <option value="mqtt">Local MQTT Only</option>
              </select>
            </label>
          </div>

          <div className="wb-section">
            <div className="wb-section-title">
              <span>Widget Palette</span>
              <span className="hint-text">Drag / Click</span>
            </div>
            <div className="palette-grid">
              {PALETTE_ITEMS.map((item) => (
                <button
                  key={item.kind}
                  type="button"
                  draggable
                  onDragStart={(ev) => handlePaletteDragStart(ev, item.kind)}
                  className="palette-btn"
                  onClick={() => createWidgetAt(item.kind)}
                  title="Drag onto the grid canvas or click to append"
                >
                  <strong>+ {item.label}</strong>
                  <span>{item.hint}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="wb-section">
            <div className="wb-section-title">
              <span>Firmware Library</span>
              <span className="badge-muted">v1.0.0</span>
            </div>
            <div className="hint-text">
              Install <code>MicronLink</code> into <code>{projectPath}/lib/MicronLink</code>.
            </div>
            <button className="btn-sm" onClick={() => void installLib()}>
              Install MicronLink C++ Lib
            </button>
          </div>
          </aside>
          <div
            className="resizer-v"
            data-testid="ctrl-left-resizer"
            role="separator"
            aria-orientation="vertical"
            title="Drag to resize left rail"
            onMouseDown={(ev) => startResizeLeft(ev.clientX)}
          />
        </>
      )}

      {/* Center Drag-and-Drop 12-Column Blueprint Canvas */}
      <section className="wb-canvas-area">
        <div className="wb-canvas-header">
          <div className="inline-row">
            <button
              className="btn-sm"
              onClick={toggleLeft}
              title="Toggle Left Rail"
            >
              {panelLayout.leftCollapsed ? '» Palette' : '« Palette'}
            </button>
            <select
              className="select-input"
              aria-label="Active Dashboard Profile"
              value={dashboardName}
              onChange={(e) => {
                const next = e.target.value;
                setDashboardName(next);
                void loadDashboardByName(next);
              }}
            >
              {Array.from(new Set([dashboardName, ...dashboards.map((d) => d.name)])).map((nm) => (
                <option key={nm} value={nm}>
                  Board: {nm}
                </option>
              ))}
            </select>
            <div className="subtab-bar" style={{ borderBottom: 'none', paddingBottom: 0 }}>
              <button
                className={subTab === 'dashboard' ? 'subtab active' : 'subtab'}
                onClick={() => setSubTab('dashboard')}
              >
                Canvas ({widgets.length})
              </button>
              <button
                className={subTab === 'rules' ? 'subtab active' : 'subtab'}
                onClick={() => setSubTab('rules')}
              >
                Rules ({rules.length})
              </button>
              <button
                className={subTab === 'fleet' ? 'subtab active' : 'subtab'}
                onClick={() => setSubTab('fleet')}
              >
                Dashboards &amp; JSON
              </button>
            </div>
          </div>

          <div className="inline-row">
            <button
              type="button"
              className={recording ? 'btn-danger' : 'btn-sm'}
              data-testid="ctrl-record-btn"
              onClick={() => {
                if (!recording) {
                  setRecordedSamples([]);
                  setRecStartedAt(Date.now());
                  lastRecSerialLenRef.current = serialLines.length;
                  setRecording(true);
                  setStatusMsg('Session telemetry recorder started (capturing real TX/RX virtual pin events).');
                } else {
                  setRecording(false);
                  setStatusMsg(`Recorder stopped (${recordedSamples.length} samples captured).`);
                }
              }}
            >
              {recording ? `■ Stop (${recordedSamples.length})` : `● Record${recordedSamples.length > 0 ? ` (${recordedSamples.length})` : ''}`}
            </button>
            {recordedSamples.length > 0 && (
              <button
                type="button"
                className="btn-sm"
                data-testid="ctrl-export-rec-csv"
                onClick={exportRecordedCsv}
              >
                Export CSV
              </button>
            )}
            <button
              type="button"
              className={`btn-sm ${editMode ? 'mode-pill-edit' : 'mode-pill-live'}`}
              onClick={() => setEditMode((m) => !m)}
              title="Switch between Drag/Resize Layout Edit Mode and Locked Live Run Mode"
            >
              {editMode ? 'Edit Layout: ON' : 'Live Run: LOCKED'}
            </button>
            <button
              className="btn-sm"
              onClick={() => {
                setWidgets(DEFAULT_WIDGETS);
                setSelectedId(DEFAULT_WIDGETS[0].id);
                setStatusMsg('Restored default 8-widget layout.');
              }}
            >
              Default Kit
            </button>
            <button className="btn-accent" onClick={() => void saveDashboard()}>
              Save Layout
            </button>
            <button
              className="btn-sm"
              onClick={toggleRight}
              title="Toggle Right Inspector"
            >
              {panelLayout.rightCollapsed ? '« Inspector' : 'Inspector »'}
            </button>
          </div>
        </div>

        {statusMsg && (
          <div
            style={{
              padding: '6px 16px',
              background: '#0b1220',
              borderBottom: '1px solid #1b263b',
            }}
            className="hint-text"
          >
            {statusMsg}
          </div>
        )}

        <div className="wb-canvas-scroll">
          {subTab === 'dashboard' && (
            <div
              ref={gridRef}
              className={`ctrl-canvas-grid ${editMode ? 'is-editing' : ''}`}
              onDragOver={handleCanvasDragOver}
              onDragLeave={() => setGhostRect(null)}
              onDrop={handleCanvasDrop}
            >
              {ghostRect && (
                <div
                  className="ctrl-drop-ghost"
                  style={{
                    gridColumn: `${ghostRect.x} / span ${ghostRect.w}`,
                    gridRow: `${ghostRect.y} / span ${ghostRect.h}`,
                  }}
                >
                  col {ghostRect.x}, row {ghostRect.y} ({ghostRect.w}×{ghostRect.h})
                </div>
              )}

              {widgets.map((w) => {
                const rawLive = liveVpins.latest[w.vpin];
                const calLive = applyWidgetCalibration(w, rawLive);
                const chartPts = (liveVpins.series[w.vpin] ?? []).map(
                  (v) => applyWidgetCalibration(w, v) ?? v,
                );
                const isSelected = w.id === selectedId;
                const linkedCal = w.calProfileId
                  ? calProfiles.find((p) => p.id === w.calProfileId)
                  : null;

                return (
                  <div
                    key={w.id}
                    data-widget-id={w.id}
                    data-grid-pos={`${w.x},${w.y},${w.w},${w.h}`}
                    className={`ctrl-card-free ${isSelected ? 'is-selected' : ''} ${draggingId === w.id ? 'is-dragging' : ''}`}
                    style={
                      {
                        gridColumn: `${w.x} / span ${w.w}`,
                        gridRow: `${w.y} / span ${w.h}`,
                        '--card-accent': w.accent ?? '#38bdf8',
                      } as React.CSSProperties
                    }
                    onClick={() => setSelectedId(w.id)}
                  >
                    <div className="ctrl-card-head">
                      {editMode && (
                        <span
                          className="ctrl-drag-handle"
                          role="button"
                          aria-label={`Drag ${w.title}`}
                          title="Drag to move widget on grid"
                          onMouseDown={(ev) => startWidgetDrag(ev, w)}
                        >
                          ⋮⋮
                        </span>
                      )}
                      <span className="ctrl-card-title">{w.title}</span>
                      {linkedCal && <span className="badge-ok">CAL</span>}
                      {editMode && (
                        <span className="ctrl-size-tag">
                          {w.w}×{w.h}
                        </span>
                      )}
                      <span className="vpin-tag">{w.vpin}</span>
                    </div>

                    <div className="ctrl-card-body">
                      {w.kind === 'switch' && (
                        <button
                          type="button"
                          className={`wb-toggle ${Number(w.value) === 1 ? 'is-on' : ''}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            void dispatchCommand(w, Number(w.value) === 1 ? 0 : 1);
                          }}
                        >
                          <span>{Number(w.value) === 1 ? 'ACTIVE (1)' : 'OFF (0)'}</span>
                          <span className="wb-toggle-pill">
                            <span className="wb-toggle-knob" />
                          </span>
                        </button>
                      )}

                      {w.kind === 'button' && (
                        <button
                          type="button"
                          className="btn-accent"
                          style={{ minHeight: 42, width: '100%' }}
                          onMouseDown={(e) => {
                            e.stopPropagation();
                            void dispatchCommand(w, 1);
                          }}
                          onMouseUp={(e) => {
                            e.stopPropagation();
                            void dispatchCommand(w, 0);
                          }}
                        >
                          Press &amp; Hold ({w.vpin})
                        </button>
                      )}

                      {w.kind === 'slider' && (
                        <div className="stack-col" onClick={(e) => e.stopPropagation()}>
                          <div className="inline-row" style={{ justifyContent: 'space-between' }}>
                            <span className="hint-text">
                              Range {w.min ?? 0}–{w.max ?? 255}
                            </span>
                            <strong className="tabular-nums" style={{ fontSize: 16 }}>
                              {w.value} {w.unit}
                            </strong>
                          </div>
                          <input
                            type="range"
                            className="wb-slider"
                            aria-label={w.title}
                            min={w.min ?? 0}
                            max={w.max ?? 255}
                            value={Number(w.value)}
                            onChange={(e) => void dispatchCommand(w, Number(e.target.value))}
                          />
                          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 4 }}>
                            {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
                              const val = Math.round(
                                (w.min ?? 0) + frac * ((w.max ?? 255) - (w.min ?? 0)),
                              );
                              return (
                                <button
                                  key={frac}
                                  className="btn-sm"
                                  style={{ padding: '0 4px', fontSize: 11 }}
                                  onClick={() => void dispatchCommand(w, val)}
                                >
                                  {Math.round(frac * 100)}%
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {w.kind === 'gauge' && (
                        <div className="gauge-wrap">
                          <svg viewBox="0 0 160 90" width="160" height="90" aria-label={w.title}>
                            <path
                              d="M 18 76 A 62 62 0 0 1 142 76"
                              fill="none"
                              stroke="#1e293b"
                              strokeWidth="12"
                              strokeLinecap="round"
                            />
                            <path
                              d="M 18 76 A 62 62 0 0 1 142 76"
                              fill="none"
                              stroke={calLive !== undefined ? w.accent ?? '#38bdf8' : '#334155'}
                              strokeWidth="12"
                              strokeLinecap="round"
                              strokeDasharray={`${Math.min(
                                195,
                                Math.max(
                                  0,
                                  (((calLive ?? 0) - (w.min ?? 0)) /
                                    ((w.max ?? 100) - (w.min ?? 0) || 1)) *
                                    195,
                                ),
                              )} 195`}
                            />
                            <text
                              x="80"
                              y="66"
                              textAnchor="middle"
                              fill="#f8fafc"
                              fontSize="16"
                              fontWeight="700"
                            >
                              {calLive !== undefined ? `${calLive.toFixed(2)} ${w.unit ?? ''}` : 'NO DATA'}
                            </text>
                          </svg>
                          <span className="hint-text">
                            {linkedCal
                              ? `Calibrated: ${linkedCal.sensor_name}`
                              : `Listening on ${w.vpin}`}
                          </span>
                        </div>
                      )}

                      {w.kind === 'stat' && (
                        <div className="inline-row" style={{ justifyContent: 'space-between' }}>
                          <div className="stat-value">
                            {calLive !== undefined ? `${calLive.toFixed(3)} ${w.unit ?? ''}` : '—'}
                          </div>
                          <span className="hint-text">{w.vpin}</span>
                        </div>
                      )}

                      {w.kind === 'led' && (
                        <div className="inline-row">
                          <div className={`led-orb ${(calLive ?? Number(w.value)) > 0 ? 'is-lit' : ''}`} />
                          <strong>{(calLive ?? Number(w.value)) > 0 ? 'HIGH' : 'LOW'}</strong>
                        </div>
                      )}

                      {w.kind === 'rgb' && (
                        <div className="stack-col" onClick={(e) => e.stopPropagation()}>
                          <div className="inline-row">
                            <input
                              type="color"
                              aria-label={`${w.title} color`}
                              value={String(w.value)}
                              style={{ width: 42, height: 30, background: 'transparent', border: 'none' }}
                              onChange={(e) => void dispatchCommand(w, e.target.value)}
                            />
                            <code className="vpin-tag">{String(w.value).toUpperCase()}</code>
                          </div>
                          <div className="rgb-swatches">
                            {RGB_PRESETS.map((hex) => (
                              <button
                                key={hex}
                                type="button"
                                aria-label={`Set color ${hex}`}
                                className={`rgb-swatch ${w.value === hex ? 'active' : ''}`}
                                style={{ background: hex }}
                                onClick={() => void dispatchCommand(w, hex)}
                              />
                            ))}
                          </div>
                        </div>
                      )}

                      {w.kind === 'joystick' && (
                        <div className="stack-col" onClick={(e) => e.stopPropagation()}>
                          <div className="dpad-grid">
                            <span />
                            <button
                              className={`dpad-btn ${w.value === 'FWD' ? 'active' : ''}`}
                              onClick={() => void dispatchCommand(w, 'FWD')}
                            >
                              ▲
                            </button>
                            <span />
                            <button
                              className={`dpad-btn ${w.value === 'LEFT' ? 'active' : ''}`}
                              onClick={() => void dispatchCommand(w, 'LEFT')}
                            >
                              ◀
                            </button>
                            <button
                              className={`dpad-btn ${w.value === 'STOP' ? 'active' : ''}`}
                              onClick={() => void dispatchCommand(w, 'STOP')}
                            >
                              ■
                            </button>
                            <button
                              className={`dpad-btn ${w.value === 'RIGHT' ? 'active' : ''}`}
                              onClick={() => void dispatchCommand(w, 'RIGHT')}
                            >
                              ▶
                            </button>
                            <span />
                            <button
                              className={`dpad-btn ${w.value === 'REV' ? 'active' : ''}`}
                              onClick={() => void dispatchCommand(w, 'REV')}
                            >
                              ▼
                            </button>
                            <span />
                          </div>
                          <div className="hint-text" style={{ textAlign: 'center' }}>
                            State: <code>{String(w.value)}</code>
                          </div>
                        </div>
                      )}

                      {w.kind === 'chart' && (
                        <div>
                          {chartPts.length < 2 ? (
                            <div className="hint-text">
                              Waiting for live numeric samples on <code>{w.vpin}</code> (emit via{' '}
                              <code>MicronLink.virtualWrite()</code>).
                            </div>
                          ) : (
                            <svg viewBox="0 0 600 110" className="telemetry-spark" style={{ height: 110 }}>
                              <polyline
                                fill="none"
                                stroke={w.accent ?? '#38bdf8'}
                                strokeWidth="2.2"
                                points={chartPts
                                  .map((val, i) => {
                                    const minV = Math.min(...chartPts);
                                    const maxV = Math.max(...chartPts);
                                    const span = maxV - minV || 1;
                                    const px = (i / (chartPts.length - 1)) * 592 + 4;
                                    const py = 102 - ((val - minV) / span) * 92;
                                    return `${px.toFixed(1)},${py.toFixed(1)}`;
                                  })
                                  .join(' ')}
                              />
                            </svg>
                          )}
                        </div>
                      )}

                      {w.kind === 'terminal' && (
                        <div className="inline-row" onClick={(e) => e.stopPropagation()}>
                          <input
                            className="text-input flex-grow"
                            value={termDrafts[w.id] ?? ''}
                            onChange={(e) =>
                              setTermDrafts((prev) => ({ ...prev, [w.id]: e.target.value }))
                            }
                            placeholder={`Command for ${w.vpin}...`}
                          />
                          <button
                            className="btn-accent"
                            onClick={() => {
                              const cmd = (termDrafts[w.id] ?? '').trim();
                              if (!cmd) return;
                              void dispatchCommand(w, cmd);
                              setTermDrafts((prev) => ({ ...prev, [w.id]: '' }));
                            }}
                          >
                            Send
                          </button>
                        </div>
                      )}
                    </div>

                    {editMode && (
                      <>
                        <div
                          className="ctrl-resize-e"
                          role="separator"
                          aria-label={`Resize width of ${w.title}`}
                          title="Drag right edge to resize width"
                          onMouseDown={(ev) => startWidgetResize(ev, w, 'e')}
                        />
                        <div
                          className="ctrl-resize-s"
                          role="separator"
                          aria-label={`Resize height of ${w.title}`}
                          title="Drag bottom edge to resize height"
                          onMouseDown={(ev) => startWidgetResize(ev, w, 's')}
                        />
                        <div
                          className="ctrl-resize-se"
                          role="button"
                          aria-label={`Resize ${w.title}`}
                          title="Drag corner to resize width & height"
                          onMouseDown={(ev) => startWidgetResize(ev, w, 'se')}
                        >
                          ↘
                        </div>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {subTab === 'rules' && (
            <div className="stack-col">
              <div className="wb-section">
                <div className="wb-section-title">
                  <span>Create Automation Rule (SQLite Persisted)</span>
                </div>
                <div className="inline-row">
                  <input
                    className="text-input flex-grow"
                    value={ruleName}
                    onChange={(e) => setRuleName(e.target.value)}
                    placeholder="Rule Name"
                  />
                  <input
                    className="text-input"
                    style={{ width: 68 }}
                    value={ruleMetric}
                    onChange={(e) => setRuleMetric(e.target.value)}
                    placeholder="V2"
                  />
                  <select
                    className="select-input"
                    aria-label="Rule Comparison Operator"
                    value={ruleOp}
                    onChange={(e) => setRuleOp(e.target.value)}
                  >
                    <option value=">">&gt;</option>
                    <option value=">=">&gt;=</option>
                    <option value="<">&lt;</option>
                    <option value="<=">&lt;=</option>
                    <option value="==">==</option>
                  </select>
                  <input
                    className="text-input"
                    style={{ width: 76 }}
                    value={ruleThreshold}
                    onChange={(e) => setRuleThreshold(e.target.value)}
                    placeholder="35"
                  />
                  <select
                    className="select-input"
                    aria-label="Rule Action Type"
                    value={ruleActionType}
                    onChange={(e) =>
                      setRuleActionType(e.target.value as 'mqtt_publish' | 'serial_cmd' | 'alert')
                    }
                  >
                    <option value="mqtt_publish">MQTT Publish</option>
                    <option value="serial_cmd">Serial Command</option>
                    <option value="alert">Local Alert</option>
                  </select>
                  <input
                    className="text-input"
                    style={{ width: 170 }}
                    value={ruleTarget}
                    onChange={(e) => setRuleTarget(e.target.value)}
                    placeholder="topic / COM3"
                  />
                  <input
                    className="text-input"
                    style={{ width: 96 }}
                    value={rulePayload}
                    onChange={(e) => setRulePayload(e.target.value)}
                    placeholder="payload"
                  />
                  <button className="btn-accent" onClick={() => void createRule()}>
                    + Add Rule
                  </button>
                </div>
              </div>

              <div className="data-table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Rule</th>
                      <th>Condition</th>
                      <th>Action</th>
                      <th>Fired</th>
                      <th>Controls</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rules.length === 0 ? (
                      <tr>
                        <td colSpan={5}>No automation rules configured yet.</td>
                      </tr>
                    ) : (
                      rules.map((r) => (
                        <tr key={r.id}>
                          <td>{r.name}</td>
                          <td>
                            {r.metric} {r.operator} {r.threshold}
                          </td>
                          <td>
                            {r.action_type} -&gt; {r.action_target} ({r.action_payload})
                          </td>
                          <td>{r.triggered_count}</td>
                          <td>
                            <div className="inline-row">
                              <button
                                className="btn-sm"
                                onClick={() => void testEvaluateRule(r.metric, r.threshold + 1)}
                              >
                                Test Trigger
                              </button>
                              <button className="btn-danger" onClick={() => void deleteRule(r.id)}>
                                Delete
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {subTab === 'fleet' && (
            <div className="stack-col">
              <div className="wb-section">
                <div className="wb-section-title">
                  <span>Multi-Dashboard Profiles (SQLite)</span>
                </div>
                <div className="inline-row">
                  <input
                    className="text-input flex-grow"
                    value={newDashName}
                    onChange={(e) => setNewDashName(e.target.value)}
                    placeholder="New dashboard name (e.g. greenhouse-bench, motor-lab)..."
                  />
                  <button className="btn-accent" onClick={() => void createNamedDashboard()}>
                    + Save As New Dashboard
                  </button>
                </div>
                <div className="table-chips">
                  {dashboards.map((d) => (
                    <span key={d.name} className="table-chip">
                      <button
                        className="btn-sm"
                        onClick={() => {
                          setDashboardName(d.name);
                          void loadDashboardByName(d.name);
                          setSubTab('dashboard');
                        }}
                      >
                        {d.name}
                      </button>
                      {d.name !== 'default' && (
                        <button
                          className="btn-sm"
                          onClick={async () => {
                            await fetch(`${apiBase}/api/enterprise/dashboard/delete`, {
                              method: 'POST',
                              headers: authHeaders(),
                              body: JSON.stringify({ name: d.name }),
                            });
                            await loadPersisted();
                          }}
                        >
                          x
                        </button>
                      )}
                    </span>
                  ))}
                </div>
              </div>

              <div className="wb-section">
                <div className="wb-section-title">
                  <span>JSON Layout Export / Import &amp; Report</span>
                </div>
                <div className="inline-row">
                  <button className="btn-accent" onClick={exportReport}>
                    Export Snapshot Report (.md)
                  </button>
                  <button
                    className="btn-sm"
                    onClick={() => {
                      const blob = new Blob([JSON.stringify(widgets, null, 2)], {
                        type: 'application/json',
                      });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement('a');
                      a.href = url;
                      a.download = `micronlink-${dashboardName}.json`;
                      a.click();
                      URL.revokeObjectURL(url);
                      setStatusMsg('Exported Dashboard JSON.');
                    }}
                  >
                    Export Dashboard JSON
                  </button>
                </div>
                <div className="inline-row">
                  <input
                    className="text-input flex-grow"
                    value={importJsonText}
                    onChange={(e) => setImportJsonText(e.target.value)}
                    placeholder="Paste Dashboard JSON array here to import..."
                  />
                  <button
                    className="btn-sm"
                    onClick={() => {
                      try {
                        const parsed = JSON.parse(importJsonText) as Partial<ControllerWidget>[];
                        if (Array.isArray(parsed) && parsed.length > 0) {
                          const norm = normalizeWidgetLayout(parsed);
                          setWidgets(norm);
                          setSelectedId(norm[0].id);
                          setImportJsonText('');
                          setStatusMsg(`Imported ${norm.length} widgets from JSON.`);
                        }
                      } catch {
                        setStatusMsg('Invalid Dashboard JSON format.');
                      }
                    }}
                  >
                    Import JSON
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Right Properties Inspector Drawer (Resizable & Collapsible to 34px Strip) */}
      {panelLayout.rightCollapsed ? (
        <div className="collapsed-rail collapsed-rail-right" data-testid="ctrl-right-collapsed">
          <button
            type="button"
            className="collapsed-rail-btn"
            aria-label="Expand Right Inspector"
            title="Expand Inspector Rail"
            onClick={toggleRight}
          >
            «
          </button>
          <span className="collapsed-rail-label">Inspector</span>
        </div>
      ) : (
        <>
          <div
            className="resizer-v"
            data-testid="ctrl-right-resizer"
            role="separator"
            aria-orientation="vertical"
            title="Drag to resize right inspector"
            onMouseDown={(ev) => startResizeRight(ev.clientX)}
          />
          <aside className="wb-inspector" data-testid="ctrl-right-rail" style={{ width: `${panelLayout.rightWidth}px` }}>
            <div className="rail-top-bar">
              <span>Inspector</span>
              <button
                type="button"
                className="collapsed-rail-btn"
                aria-label="Minimize Right Inspector"
                title="Minimize Right Rail"
                onClick={toggleRight}
              >
                »
              </button>
            </div>
          <div className="wb-section">
            <div className="wb-section-title">
              <span>Widget Inspector</span>
              {selectedWidget && <span className="vpin-tag">{selectedWidget.kind}</span>}
            </div>
            {!selectedWidget ? (
              <div className="hint-text">Click any widget on the canvas to configure its properties.</div>
            ) : (
              <div className="stack-col">
                <label className="field-label">
                  Title
                  <input
                    className="text-input"
                    value={selectedWidget.title}
                    onChange={(e) => updateSelected({ title: e.target.value })}
                  />
                </label>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                  <label className="field-label">
                    Virtual Pin
                    <input
                      className="text-input"
                      style={{ width: '100%' }}
                      value={selectedWidget.vpin}
                      onChange={(e) => updateSelected({ vpin: e.target.value.toUpperCase() })}
                    />
                  </label>
                  <label className="field-label">
                    Accent Color
                    <div className="rgb-swatches" style={{ paddingTop: 3 }}>
                      {ACCENT_PRESETS.map((hex) => (
                        <button
                          key={hex}
                          type="button"
                          aria-label={`Accent ${hex}`}
                          className={`rgb-swatch ${selectedWidget.accent === hex ? 'active' : ''}`}
                          style={{ background: hex, width: 20, height: 20 }}
                          onClick={() => updateSelected({ accent: hex })}
                        />
                      ))}
                    </div>
                  </label>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 6 }}>
                  <label className="field-label">
                    Col X
                    <input
                      className="text-input"
                      style={{ width: '100%', padding: '4px 6px' }}
                      type="number"
                      min={1}
                      max={GRID_COLS - selectedWidget.w + 1}
                      value={selectedWidget.x}
                      onChange={(e) =>
                        updateSelected({
                          x: Math.max(1, Math.min(GRID_COLS - selectedWidget.w + 1, Number(e.target.value))),
                        })
                      }
                    />
                  </label>
                  <label className="field-label">
                    Row Y
                    <input
                      className="text-input"
                      style={{ width: '100%', padding: '4px 6px' }}
                      type="number"
                      min={1}
                      value={selectedWidget.y}
                      onChange={(e) => updateSelected({ y: Math.max(1, Number(e.target.value)) })}
                    />
                  </label>
                  <label className="field-label">
                    W
                    <input
                      className="text-input"
                      style={{ width: '100%', padding: '4px 6px' }}
                      type="number"
                      min={2}
                      max={GRID_COLS - selectedWidget.x + 1}
                      value={selectedWidget.w}
                      onChange={(e) =>
                        updateSelected({
                          w: Math.max(2, Math.min(GRID_COLS - selectedWidget.x + 1, Number(e.target.value))),
                        })
                      }
                    />
                  </label>
                  <label className="field-label">
                    H
                    <input
                      className="text-input"
                      style={{ width: '100%', padding: '4px 6px' }}
                      type="number"
                      min={1}
                      max={4}
                      value={selectedWidget.h}
                      onChange={(e) => updateSelected({ h: Math.max(1, Math.min(4, Number(e.target.value))) })}
                    />
                  </label>
                </div>

                <label className="field-label">
                  MQTT Topic
                  <input
                    className="text-input"
                    value={selectedWidget.topic}
                    onChange={(e) => updateSelected({ topic: e.target.value })}
                  />
                </label>

                {(selectedWidget.kind === 'slider' ||
                  selectedWidget.kind === 'gauge' ||
                  selectedWidget.kind === 'stat') && (
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
                    <label className="field-label">
                      Min
                      <input
                        className="text-input"
                        style={{ width: '100%' }}
                        type="number"
                        value={selectedWidget.min ?? 0}
                        onChange={(e) => updateSelected({ min: Number(e.target.value) })}
                      />
                    </label>
                    <label className="field-label">
                      Max
                      <input
                        className="text-input"
                        style={{ width: '100%' }}
                        type="number"
                        value={selectedWidget.max ?? 100}
                        onChange={(e) => updateSelected({ max: Number(e.target.value) })}
                      />
                    </label>
                    <label className="field-label">
                      Unit
                      <input
                        className="text-input"
                        style={{ width: '100%' }}
                        value={selectedWidget.unit ?? ''}
                        onChange={(e) => updateSelected({ unit: e.target.value })}
                      />
                    </label>
                  </div>
                )}

                <label className="field-label">
                  Calibration Profile Binding
                  <select
                    className="select-input"
                    aria-label="Widget Calibration Profile"
                    value={selectedWidget.calProfileId ?? ''}
                    onChange={(e) =>
                      updateSelected({
                        calProfileId: e.target.value ? Number(e.target.value) : null,
                      })
                    }
                  >
                    <option value="">None (Raw Value)</option>
                    {calProfiles.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.sensor_name} (m={p.slope.toFixed(4)}, b={p.offset.toFixed(4)})
                      </option>
                    ))}
                  </select>
                </label>

                <div className="inline-row">
                  <button className="btn-sm flex-grow" onClick={duplicateSelected}>
                    Duplicate
                  </button>
                  <button
                    className="btn-danger flex-grow"
                    onClick={() => removeWidget(selectedWidget.id)}
                  >
                    Delete
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="wb-section flex-grow">
            <div className="wb-section-title">
              <span>Live Serial / Packet Tail</span>
              <span className="badge-muted">{serialLines.length}</span>
            </div>
            <div className="serial-viewport" style={{ maxHeight: 220 }}>
              {serialLines.length === 0 ? (
                <div className="hint-text">Open serial port on the left rail to observe live frames.</div>
              ) : (
                serialLines.slice(-15).map((line, i) => (
                  <div key={i} className="serial-line">
                    {line}
                  </div>
                ))
              )}
            </div>
          </div>
          </aside>
        </>
      )}
    </div>
  );
}
