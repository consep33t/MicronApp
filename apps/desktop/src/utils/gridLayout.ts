export interface GridItemRect {
  id: string;
  x: number; // 1-based column (1..12)
  y: number; // 1-based row (1..N)
  w: number; // column span (2..12)
  h: number; // row span (1..4)
}

export const GRID_COLS = 12;

export function rectsOverlap(a: GridItemRect, b: GridItemRect): boolean {
  if (a.id === b.id) return false;
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

export function hasAnyOverlap(items: GridItemRect[]): boolean {
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      if (rectsOverlap(items[i], items[j])) return true;
    }
  }
  return false;
}

/**
 * Deterministic collision resolution: keeps `priorityId` anchored at its requested
 * (x, y, w, h) and pushes any overlapping widgets vertically downward in topological
 * order until zero pairs overlap.
 */
export function resolveGridCollisions<T extends GridItemRect>(
  items: T[],
  priorityId?: string,
): T[] {
  const list = items.map((item) => {
    const w = Math.max(2, Math.min(GRID_COLS, Math.round(item.w)));
    const h = Math.max(1, Math.min(4, Math.round(item.h)));
    const x = Math.max(1, Math.min(GRID_COLS - w + 1, Math.round(item.x)));
    const y = Math.max(1, Math.round(item.y));
    return { ...item, x, y, w, h };
  });

  // Sort by y then x, keeping priorityId strictly immovable during initial pass
  const maxPasses = list.length * list.length + 20;
  for (let pass = 0; pass < maxPasses; pass++) {
    let movedAny = false;
    // Order so priorityId always wins first, then higher (smaller y) items push lower items down
    const ordered = [...list].sort((a, b) => {
      if (a.id === priorityId) return -1;
      if (b.id === priorityId) return 1;
      if (a.y !== b.y) return a.y - b.y;
      return a.x - b.x;
    });

    for (let i = 0; i < ordered.length; i++) {
      const upper = ordered[i];
      for (let j = i + 1; j < ordered.length; j++) {
        const lower = ordered[j];
        if (rectsOverlap(upper, lower)) {
          // Never push priorityId if it collides with another item; push the other item below it
          if (lower.id === priorityId) {
            upper.y = lower.y + lower.h;
          } else {
            lower.y = upper.y + upper.h;
          }
          movedAny = true;
        }
      }
    }

    if (!movedAny) break;
  }

  // Preserve original array ordering by id for stable React keys
  const byId = new Map(list.map((it) => [it.id, it]));
  return items.map((orig) => byId.get(orig.id) ?? orig);
}
