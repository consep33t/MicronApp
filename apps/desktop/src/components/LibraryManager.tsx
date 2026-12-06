import { useState } from 'react';

interface LibraryItem {
  name?: string;
  owner?: { username?: string };
  version?: { name?: string };
  description?: string;
}

interface LibraryManagerProps {
  apiBase: string;
  projectPath: string;
  authHeaders: () => HeadersInit;
  onFilesChanged: () => Promise<void>;
}

export function LibraryManager({
  apiBase,
  projectPath,
  authHeaders,
  onFilesChanged,
}: LibraryManagerProps) {
  const [query, setQuery] = useState('ArduinoJson');
  const [results, setResults] = useState<LibraryItem[]>([]);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [customName, setCustomName] = useState('MyCustomDriver');

  async function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    if (!query.trim()) return;
    setBusy(true);
    setStatus('Searching PlatformIO Registry...');
    try {
      const res = await fetch(`${apiBase}/api/libraries/search`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ query: query.trim(), framework: 'arduino' }),
      });
      if (res.ok) {
        const data = (await res.json()) as { ok: boolean; source: string; items: LibraryItem[] };
        setResults(data.items.slice(0, 12));
        setStatus(`Found ${data.items.length} libraries (${data.source})`);
      } else {
        setStatus('Search failed');
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleInstall(item: LibraryItem) {
    const owner = item.owner?.username;
    const pkgName = owner && item.name ? `${owner}/${item.name}` : (item.name ?? '');
    if (!pkgName) return;
    setBusy(true);
    setStatus(`Installing ${pkgName}...`);
    try {
      const res = await fetch(`${apiBase}/api/libraries/install`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ project_path: projectPath, library_name: pkgName }),
      });
      if (res.ok) {
        const data = (await res.json()) as { success: boolean };
        setStatus(data.success ? `Installed ${pkgName}` : `Install failed: ${pkgName}`);
        await onFilesChanged();
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleScaffoldCustom() {
    if (!customName.trim()) return;
    setBusy(true);
    setStatus(`Scaffolding lib/${customName}...`);
    try {
      const res = await fetch(`${apiBase}/api/libraries/scaffold`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          project_path: projectPath,
          lib_name: customName.trim(),
          header_code: `#pragma once\nint ${customName.trim()}_read();\n`,
          source_code: `#include "${customName.trim()}.h"\nint ${customName.trim()}_read() { return 0; }\n`,
        }),
      });
      if (res.ok) {
        setStatus(`Created lib/${customName.trim()}/`);
        await onFilesChanged();
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="control-stack">
      <section className="card">
        <div className="section-title">Library Manager (PlatformIO)</div>
        <form className="control-stack" onSubmit={(e) => void handleSearch(e)}>
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Cari library (misal: INA219, PubSubClient)..."
          />
          <button type="submit" disabled={busy}>
            Search Libraries
          </button>
        </form>
        {status && <div className="status-note">{status}</div>}
        <div className="lib-results">
          {results.map((item, idx) => {
            const label = item.owner?.username
              ? `${item.owner.username}/${item.name ?? ''}`
              : (item.name ?? 'unknown');
            return (
              <div key={`${label}-${idx}`} className="lib-item">
                <div className="lib-header">
                  <strong className="mono">{label}</strong>
                  <button type="button" disabled={busy} onClick={() => void handleInstall(item)}>
                    Install
                  </button>
                </div>
                {item.description && <div className="lib-desc">{item.description}</div>}
              </div>
            );
          })}
        </div>
      </section>

      <section className="card">
        <div className="section-title">Custom Library Fallback (lib/)</div>
        <div className="control-stack">
          <input
            type="text"
            value={customName}
            onChange={(e) => setCustomName(e.target.value)}
            placeholder="Nama custom library"
          />
          <button type="button" disabled={busy} onClick={() => void handleScaffoldCustom()}>
            Scaffold Custom Lib
          </button>
        </div>
      </section>
    </div>
  );
}
