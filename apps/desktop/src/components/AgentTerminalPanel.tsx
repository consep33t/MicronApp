import { useEffect, useRef, useState } from 'react';

interface AgentStatus {
  installed: boolean;
  path: string | null;
}

interface CacheStats {
  library_cache_entries: number;
  chat_history_entries: number;
  mqtt_outbox_entries: number;
}

interface ChatEntry {
  id: number;
  role: 'user' | 'agent' | 'terminal';
  label: string;
  text: string;
  streaming?: boolean;
}

interface AgentTerminalPanelProps {
  apiBase: string;
  projectPath: string;
  activePort: string;
  authHeaders: () => HeadersInit;
  sessionToken: string;
  onPreviewDiff: (suggestedCode: string) => void;
}

interface ContentBlock {
  kind: 'text' | 'code';
  lang?: string;
  content: string;
}

function parseMarkdownBlocks(raw: string): ContentBlock[] {
  const blocks: ContentBlock[] = [];
  const regex = /```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g;
  let lastIndex = 0;
  let match = regex.exec(raw);
  while (match !== null) {
    if (match.index > lastIndex) {
      blocks.push({ kind: 'text', content: raw.slice(lastIndex, match.index) });
    }
    blocks.push({ kind: 'code', lang: match[1] || 'cpp', content: match[2].trimEnd() });
    lastIndex = regex.lastIndex;
    match = regex.exec(raw);
  }
  if (lastIndex < raw.length) {
    blocks.push({ kind: 'text', content: raw.slice(lastIndex) });
  }
  return blocks;
}

function renderInlineText(line: string) {
  const parts = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**')) {
      return <strong key={idx}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return (
        <code key={idx} className="inline-code">
          {part.slice(1, -1)}
        </code>
      );
    }
    return <span key={idx}>{part}</span>;
  });
}

export function AgentTerminalPanel({
  apiBase,
  projectPath,
  activePort,
  authHeaders,
  sessionToken,
  onPreviewDiff,
}: AgentTerminalPanelProps) {
  const [mode, setMode] = useState<'chat' | 'terminal' | 'context' | 'mcp'>('chat');
  const [agent, setAgent] = useState<'agy' | 'claude' | 'codex'>('agy');
  const [agentStatuses, setAgentStatuses] = useState<Record<string, AgentStatus>>({});
  const [mcpConfigJson, setMcpConfigJson] = useState<string>('');
  const [customRules, setCustomRules] = useState<string>('');
  const [cacheStats, setCacheStats] = useState<CacheStats | null>(null);
  const [ctxMsg, setCtxMsg] = useState<string | null>(null);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [entries, setEntries] = useState<ChatEntry[]>([]);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [entries]);

  useEffect(() => {
    if (!sessionToken) return;
    void (async () => {
      const [agRes, ctxRes] = await Promise.all([
        fetch(`${apiBase}/api/agents/status`, { headers: authHeaders() }),
        fetch(`${apiBase}/api/context`, { headers: authHeaders() }),
      ]);
      if (agRes.ok) {
        const data = (await agRes.json()) as {
          agents: Record<string, AgentStatus>;
          mcp_config: Record<string, unknown>;
        };
        setAgentStatuses(data.agents);
        setMcpConfigJson(JSON.stringify(data.mcp_config, null, 2));
      }
      if (ctxRes.ok) {
        const cData = (await ctxRes.json()) as {
          custom_rules: string;
          cache_stats: CacheStats;
        };
        setCustomRules(cData.custom_rules);
        setCacheStats(cData.cache_stats);
      }
    })();
  }, [apiBase, authHeaders, sessionToken]);

  async function handleSaveRules() {
    const res = await fetch(`${apiBase}/api/context/rules`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ custom_rules: customRules }),
    });
    setCtxMsg(res.ok ? 'Custom rules saved to SQLite local context!' : 'Save failed');
  }

  async function handleClearCache(scope: 'chat' | 'libraries' | 'all') {
    const res = await fetch(`${apiBase}/api/cache/clear`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ scope }),
    });
    if (res.ok) {
      const data = (await res.json()) as { stats: CacheStats };
      setCacheStats(data.stats);
      if (scope === 'chat' || scope === 'all') setEntries([]);
      setCtxMsg(`Cache cleared: ${scope}`);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const text = input.trim();
    if (!text || busy) return;
    setInput('');
    setBusy(true);

    if (mode === 'chat') {
      const userId = Date.now();
      const botId = userId + 1;
      setEntries((prev) => [
        ...prev,
        { id: userId, role: 'user', label: `You -> ${agent}`, text },
        { id: botId, role: 'agent', label: `${agent} (Streaming)`, text: '', streaming: true },
      ]);
      try {
        const res = await fetch(`${apiBase}/api/agent/chat/stream`, {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({
            agent,
            prompt: text,
            project_path: projectPath,
            port: activePort,
          }),
        });
        if (!res.ok || !res.body) {
          throw new Error(`HTTP ${res.status}`);
        }
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const parts = buffer.split('\n\n');
          buffer = parts.pop() ?? '';
          for (const frame of parts) {
            const line = frame.trim();
            if (!line.startsWith('data: ')) continue;
            const evt = JSON.parse(line.slice(6)) as {
              chunk?: string;
              error?: string;
              done?: boolean;
            };
            if (evt.chunk) {
              setEntries((prev) =>
                prev.map((item) =>
                  item.id === botId ? { ...item, text: item.text + evt.chunk } : item,
                ),
              );
            }
            if (evt.error) {
              setEntries((prev) =>
                prev.map((item) =>
                  item.id === botId
                    ? { ...item, text: item.text + evt.error, streaming: false }
                    : item,
                ),
              );
            }
            if (evt.done) {
              setEntries((prev) =>
                prev.map((item) =>
                  item.id === botId
                    ? { ...item, label: `${agent} (Zero-Setup Context)`, streaming: false }
                    : item,
                ),
              );
            }
          }
        }
      } catch (err) {
        setEntries((prev) =>
          prev.map((item) =>
            item.id === botId
              ? { ...item, text: `Stream error: ${String(err)}`, streaming: false }
              : item,
          ),
        );
      } finally {
        setEntries((prev) =>
          prev.map((item) => (item.id === botId ? { ...item, streaming: false } : item)),
        );
        setBusy(false);
      }
    } else if (mode === 'terminal') {
      setEntries((prev) => [...prev, { id: Date.now(), role: 'user', label: `$ ${projectPath}`, text }]);
      try {
        const res = await fetch(`${apiBase}/api/terminal/run`, {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({ command: text, project_path: projectPath }),
        });
        const data = (await res.json()) as { ok: boolean; exit_code: number; output: string };
        setEntries((prev) => [
          ...prev,
          {
            id: Date.now() + 1,
            role: 'terminal',
            label: `exit ${data.exit_code}`,
            text: data.output || '(empty output)',
          },
        ]);
      } finally {
        setBusy(false);
      }
    }
  }

  const activeStatus = agentStatuses[agent];

  return (
    <div className="serial-pane">
      <div className="agent-toolbar">
        <div className="btn-row">
          <button type="button" className={mode === 'chat' ? 'tab-active' : ''} onClick={() => setMode('chat')}>
            AI Agent Chat
          </button>
          <button
            type="button"
            className={mode === 'terminal' ? 'tab-active' : ''}
            onClick={() => setMode('terminal')}
          >
            Terminal
          </button>
          <button
            type="button"
            className={mode === 'context' ? 'tab-active' : ''}
            onClick={() => setMode('context')}
          >
            Context & Cache
          </button>
          <button type="button" className={mode === 'mcp' ? 'tab-active' : ''} onClick={() => setMode('mcp')}>
            MCP Config
          </button>
        </div>

        {mode === 'chat' && (
          <div className="agent-select-row">
            <select value={agent} onChange={(e) => setAgent(e.target.value as 'agy' | 'claude' | 'codex')}>
              <option value="agy">agy CLI</option>
              <option value="claude">Claude Code</option>
              <option value="codex">Codex CLI</option>
            </select>
            <span className={`pill ${activeStatus?.installed ? 'pill-success' : 'pill-warn'}`}>
              {activeStatus?.installed ? 'CLI READY (STREAMING)' : 'CLI NOT IN PATH'}
            </span>
          </div>
        )}
      </div>

      {mode === 'mcp' ? (
        <div className="serial-log-viewport">
          <pre className="build-pre">{mcpConfigJson || 'Loading MCP config...'}</pre>
        </div>
      ) : mode === 'context' ? (
        <div className="serial-log-viewport">
          <div className="control-stack">
            <div className="empty-state">
              Aturan kustom di bawah otomatis disuntikkan ke SEMUA agen AI (<code>agy</code>, <code>claude</code>,{' '}
              <code>codex</code>) bersama daftar board terhubung, port aktif, & log serial (Zero-Setup).
            </div>
            <textarea
              rows={4}
              value={customRules}
              onChange={(e) => setCustomRules(e.target.value)}
              className="rules-textarea"
            />
            <div className="btn-row">
              <button type="button" onClick={() => void handleSaveRules()}>
                Save Custom Rules
              </button>
              <button type="button" onClick={() => void handleClearCache('chat')}>
                Clear Chat Cache
              </button>
              <button type="button" onClick={() => void handleClearCache('all')}>
                Clear All Cache
              </button>
            </div>
            {cacheStats && (
              <div className="status-note">
                SQLite Local Cache — Libraries: {cacheStats.library_cache_entries} | Chat Memory:{' '}
                {cacheStats.chat_history_entries} | MQTT Outbox: {cacheStats.mqtt_outbox_entries}
              </div>
            )}
            {ctxMsg && <div className="status-note">{ctxMsg}</div>}
          </div>
        </div>
      ) : (
        <>
          <div ref={scrollRef} className="chat-viewport">
            {entries.length === 0 ? (
              <div className="empty-state">
                {mode === 'chat'
                  ? `Kirim prompt ke ${agent} CLI — streaming real-time dengan Zero-Setup Context (${activePort}).`
                  : 'Jalankan perintah dev (pio --version, git status, python --version) di workspace aktif.'}
              </div>
            ) : (
              entries.map((entry) => (
                <div key={entry.id} className={`chat-bubble chat-${entry.role}`}>
                  <div className="chat-bubble-header">
                    <span>{entry.label}</span>
                    {entry.streaming && (
                      <span className="thinking-dots">
                        <i />
                        <i />
                        <i />
                      </span>
                    )}
                  </div>

                  {entry.role === 'agent' ? (
                    <div className="chat-markdown">
                      {!entry.text && entry.streaming ? (
                        <div className="thinking-label">Menyusun jawaban dengan konteks hardware...</div>
                      ) : (
                        parseMarkdownBlocks(entry.text).map((blk, bi) =>
                          blk.kind === 'code' ? (
                            <div key={bi} className="code-card">
                              <div className="code-card-bar">
                                <span className="mono">{blk.lang}</span>
                                <div className="btn-row">
                                  <button
                                    type="button"
                                    onClick={() => void navigator.clipboard?.writeText(blk.content)}
                                  >
                                    Copy
                                  </button>
                                  <button type="button" onClick={() => onPreviewDiff(blk.content)}>
                                    Preview Diff
                                  </button>
                                </div>
                              </div>
                              <pre className="chat-pre">{blk.content}</pre>
                            </div>
                          ) : (
                            <div key={bi} className="md-text">
                              {blk.content.split('\n').map((ln, li) => (
                                <div key={li}>{ln ? renderInlineText(ln) : '\u00A0'}</div>
                              ))}
                            </div>
                          ),
                        )
                      )}
                    </div>
                  ) : (
                    <pre className="chat-pre">{entry.text}</pre>
                  )}
                </div>
              ))
            )}
          </div>

          <form className="serial-input-row" onSubmit={(e) => void handleSubmit(e)}>
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={
                mode === 'chat'
                  ? `Chat dengan ${agent} CLI (streaming + Zero-Setup Context)...`
                  : 'Ketik perintah terminal (misal: pio --version)...'
              }
              disabled={busy}
            />
            <button type="submit" disabled={busy}>
              {busy ? 'Streaming...' : mode === 'chat' ? 'Ask AI' : 'Run'}
            </button>
          </form>
        </>
      )}
    </div>
  );
}
