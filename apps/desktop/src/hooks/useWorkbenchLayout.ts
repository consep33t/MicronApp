import { useCallback, useEffect, useState } from 'react';

export interface WorkbenchLayoutState {
  leftWidth: number;
  rightWidth: number;
  leftCollapsed: boolean;
  rightCollapsed: boolean;
  splitPct: number; // for 2-pane split pages like /lab (25..75)
}

const DEFAULTS: WorkbenchLayoutState = {
  leftWidth: 276,
  rightWidth: 316,
  leftCollapsed: false,
  rightCollapsed: false,
  splitPct: 50,
};

function readInitial(
  storageKey: string,
  overrides?: Partial<WorkbenchLayoutState>,
): WorkbenchLayoutState {
  const base = { ...DEFAULTS, ...overrides };
  try {
    const raw = localStorage.getItem(storageKey);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<WorkbenchLayoutState>;
      return {
        ...base,
        leftWidth: typeof parsed.leftWidth === 'number' ? parsed.leftWidth : base.leftWidth,
        rightWidth: typeof parsed.rightWidth === 'number' ? parsed.rightWidth : base.rightWidth,
        splitPct: typeof parsed.splitPct === 'number' ? parsed.splitPct : base.splitPct,
        leftCollapsed: Boolean(parsed.leftCollapsed),
        rightCollapsed: Boolean(parsed.rightCollapsed),
      };
    }
  } catch {
    // ignore storage errors
  }
  return base;
}

export function useWorkbenchLayout(
  storageKey: string,
  overrides?: Partial<WorkbenchLayoutState>,
) {
  const [userLayout, setUserLayout] = useState<WorkbenchLayoutState>(() =>
    readInitial(storageKey, overrides),
  );
  const [vw, setVw] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1440,
  );

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(userLayout));
    } catch {
      // ignore storage errors
    }
  }, [userLayout, storageKey]);

  // Automatic responsive minimize when viewport shrinks; auto-restores cleanly when widened again
  useEffect(() => {
    const onResize = () => setVw(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const autoCollapseLeft = vw > 0 && vw < 960;
  const autoCollapseRight = vw > 0 && vw < 1200;

  const layout: WorkbenchLayoutState = {
    ...userLayout,
    leftCollapsed: userLayout.leftCollapsed || autoCollapseLeft,
    rightCollapsed: userLayout.rightCollapsed || autoCollapseRight,
  };

  const startResizeLeft = useCallback(
    (startX: number) => {
      const initW = userLayout.leftWidth;
      const onMove = (ev: MouseEvent) => {
        const next = Math.max(190, Math.min(520, Math.round(initW + (ev.clientX - startX))));
        setUserLayout((prev) => ({ ...prev, leftWidth: next, leftCollapsed: false }));
      };
      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    },
    [userLayout.leftWidth],
  );

  const startResizeRight = useCallback(
    (startX: number) => {
      const initW = userLayout.rightWidth;
      const onMove = (ev: MouseEvent) => {
        const next = Math.max(210, Math.min(540, Math.round(initW + (startX - ev.clientX))));
        setUserLayout((prev) => ({ ...prev, rightWidth: next, rightCollapsed: false }));
      };
      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    },
    [userLayout.rightWidth],
  );

  const startResizeSplit = useCallback(
    (startX: number, containerWidth: number) => {
      const initPct = userLayout.splitPct;
      const safeW = Math.max(300, containerWidth);
      const onMove = (ev: MouseEvent) => {
        const deltaPct = ((ev.clientX - startX) / safeW) * 100;
        const next = Math.max(25, Math.min(75, Math.round(initPct + deltaPct)));
        setUserLayout((prev) => ({ ...prev, splitPct: next }));
      };
      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    },
    [userLayout.splitPct],
  );

  const toggleLeft = useCallback(() => {
    setUserLayout((prev) => ({ ...prev, leftCollapsed: !prev.leftCollapsed }));
  }, []);

  const toggleRight = useCallback(() => {
    setUserLayout((prev) => ({ ...prev, rightCollapsed: !prev.rightCollapsed }));
  }, []);

  const resetLayout = useCallback(() => {
    setUserLayout({ ...DEFAULTS, ...overrides });
  }, [overrides]);

  return {
    layout,
    startResizeLeft,
    startResizeRight,
    startResizeSplit,
    toggleLeft,
    toggleRight,
    resetLayout,
  };
}
