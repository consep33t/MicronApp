import { useCallback, useEffect, useState } from 'react';

interface MqttMsg {
  topic: string;
  payload: string;
  ts: number;
}

interface DatastreamRow {
  pin: string;
  name: string;
  type: 'double' | 'int' | 'string';
  unit: string;
}

interface TableStat {
  table: string;
  rows: number;
}

interface QueryResult {
  ok: boolean;
  columns?: string[];
  rows?: unknown[][];
  row_count?: number;
  error?: string;
}

interface IotStackStudioProps {
  apiBase: string;
  sessionToken: string;
  projectPath: string;
  activeBoardId: string;
  mqttMessages: MqttMsg[];
  onFilesUpdated: () => void;
}

type IotSubTab = 'mqtt' | 'blynk' | 'database';

export function IotStackStudio({
  apiBase,
  sessionToken,
  projectPath,
  activeBoardId,
  mqttMessages,
  onFilesUpdated,
}: IotStackStudioProps) {
  const [subTab, setSubTab] = useState<IotSubTab>('mqtt');

  // MQTT state
  const [mqttTopic, setMqttTopic] = useState('iot/esp32-selftest/node1/telemetry');
  const [mqttPayload, setMqttPayload] = useState('{"temp_c":28.4,"humidity":61}');
  const [mqttStatus, setMqttStatus] = useState<string | null>(null);
  const [fetchedMsgs, setFetchedMsgs] = useState<MqttMsg[]>([]);

  // Blynk state
  const [blynkTemplate, setBlynkTemplate] = useState('MicronAppNode');
  const [datastreams, setDatastreams] = useState<DatastreamRow[]>([
    { pin: 'V0', name: 'temperature', type: 'double', unit: 'C' },
    { pin: 'V1', name: 'relay_cmd', type: 'int', unit: '' },
  ]);
  const [blynkPreview, setBlynkPreview] = useState<{
    lib_dep?: string;
    files?: Record<string, string>;
    written_to_project?: string;
    error?: string;
  } | null>(null);

  // Database state
  const [dbTarget, setDbTarget] = useState<'sqlite' | 'postgresql_timescale'>('sqlite');
  const [entityName, setEntityName] = useState('env_readings');
  const [ddlOutput, setDdlOutput] = useState<string>('');
  const [tables, setTables] = useState<TableStat[]>([]);
  const [sqlInput, setSqlInput] = useState('SELECT * FROM telemetry_logs ORDER BY id DESC LIMIT 20');
  const [queryResult, setQueryResult] = useState<QueryResult | null>(null);
  const [csvNotice, setCsvNotice] = useState<string | null>(null);

  const authHeaders = useCallback(
    (): HeadersInit => ({
      Authorization: `Bearer ${sessionToken}`,
      'Content-Type': 'application/json',
    }),
    [sessionToken],
  );

  const refreshTables = useCallback(async () => {
    if (!sessionToken) return;
    const res = await fetch(`${apiBase}/api/iot/db/tables`, { headers: authHeaders() });
    if (res.ok) {
      const data = (await res.json()) as { ok: boolean; tables?: TableStat[] };
      if (data.ok && data.tables) setTables(data.tables);
    }
  }, [apiBase, authHeaders, sessionToken]);

  useEffect(() => {
    if (subTab === 'database') {
      void refreshTables();
    }
  }, [subTab, refreshTables]);

  const publishMqtt = async () => {
    setMqttStatus('Publishing...');
    const res = await fetch(`${apiBase}/api/iot/mqtt/publish`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ topic: mqttTopic, payload: mqttPayload, qos: 1, retain: false }),
    });
    const data = (await res.json()) as { ok: boolean; bytes?: number; error?: string };
    setMqttStatus(data.ok ? `Published (${data.bytes ?? 0} B)` : `Error: ${data.error ?? 'failed'}`);
    const hist = await fetch(`${apiBase}/api/iot/mqtt/messages?limit=30`, { headers: authHeaders() });
    if (hist.ok) {
      const hData = (await hist.json()) as { messages?: MqttMsg[] };
      if (hData.messages) setFetchedMsgs(hData.messages);
    }
  };

  const generateBlynk = async (writeToProject: boolean) => {
    const res = await fetch(`${apiBase}/api/iot/blynk/generate`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        template_name: blynkTemplate,
        board_id: activeBoardId,
        datastreams,
        project_path: projectPath,
        write_to_project: writeToProject,
      }),
    });
    const data = (await res.json()) as {
      ok: boolean;
      lib_dep?: string;
      files?: Record<string, string>;
      written_to_project?: string;
      error?: string;
    };
    setBlynkPreview(data);
    if (writeToProject && data.ok) {
      onFilesUpdated();
    }
  };

  const generateDdl = async () => {
    const res = await fetch(`${apiBase}/api/iot/db/schema`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        target_db: dbTarget,
        entities: [
          {
            name: entityName,
            fields: [
              { name: 'temperature_c', type: 'REAL' },
              { name: 'humidity_pct', type: 'REAL' },
            ],
          },
        ],
      }),
    });
    const data = (await res.json()) as { ok: boolean; sql?: string; error?: string };
    setDdlOutput(data.ok ? (data.sql ?? '') : `Error: ${data.error ?? 'failed'}`);
  };

  const runSqlQuery = async (customSql?: string) => {
    const targetSql = customSql ?? sqlInput;
    if (customSql) setSqlInput(customSql);
    const res = await fetch(`${apiBase}/api/iot/db/query`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ sql: targetSql, limit: 100 }),
    });
    const data = (await res.json()) as QueryResult;
    setQueryResult(data);
  };

  const exportCsv = async (tableName: string) => {
    const res = await fetch(`${apiBase}/api/iot/db/export?table=${encodeURIComponent(tableName)}`, {
      headers: authHeaders(),
    });
    const data = (await res.json()) as { ok: boolean; csv?: string; rows?: number; error?: string };
    if (data.ok && data.csv !== undefined) {
      const blob = new Blob([data.csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${tableName}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      setCsvNotice(`Exported ${tableName}.csv (${data.rows ?? 0} rows)`);
    } else {
      setCsvNotice(data.error ?? 'Export failed');
    }
  };

  const combinedMqtt = mqttMessages.length > 0 ? mqttMessages : fetchedMsgs;

  return (
    <div className="iot-studio">
      <div className="subtab-bar">
        <button
          className={subTab === 'mqtt' ? 'subtab active' : 'subtab'}
          onClick={() => setSubTab('mqtt')}
        >
          MQTT Hub
        </button>
        <button
          className={subTab === 'blynk' ? 'subtab active' : 'subtab'}
          onClick={() => setSubTab('blynk')}
        >
          Blynk IoT
        </button>
        <button
          className={subTab === 'database' ? 'subtab active' : 'subtab'}
          onClick={() => setSubTab('database')}
        >
          Database &amp; SQLite
        </button>
      </div>

      {subTab === 'mqtt' && (
        <div className="iot-pane">
          <div className="inline-row">
            <input
              className="text-input flex-grow"
              value={mqttTopic}
              onChange={(e) => setMqttTopic(e.target.value)}
              placeholder="iot/project/device/telemetry"
            />
            <input
              className="text-input flex-grow"
              value={mqttPayload}
              onChange={(e) => setMqttPayload(e.target.value)}
              placeholder='{"temp":25.1}'
            />
            <button className="btn-accent btn-sm" onClick={() => void publishMqtt()}>
              Publish MQTT
            </button>
          </div>
          {mqttStatus && <div className="hint-text">{mqttStatus}</div>}
          <div className="serial-viewport">
            {combinedMqtt.length === 0 ? (
              <div className="empty-state">
                Embedded Local MQTT Hub aktif. Publish pesan uji atau hubungkan ESP32 ke topic Unified Namespace.
              </div>
            ) : (
              combinedMqtt.map((m, idx) => (
                <div key={`${m.ts}-${idx}`} className="serial-line">
                  <strong>[{m.topic}]</strong> {m.payload}
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {subTab === 'blynk' && (
        <div className="iot-pane">
          <div className="inline-row">
            <input
              className="text-input flex-grow"
              value={blynkTemplate}
              onChange={(e) => setBlynkTemplate(e.target.value)}
              placeholder="Blynk Template Name"
            />
            <button
              className="btn-sm"
              onClick={() =>
                setDatastreams((prev) => [
                  ...prev,
                  { pin: `V${prev.length}`, name: `sensor_${prev.length}`, type: 'double', unit: '' },
                ])
              }
            >
              + Virtual Pin
            </button>
            <button className="btn-sm" onClick={() => void generateBlynk(false)}>
              Preview Code
            </button>
            <button className="btn-accent btn-sm" onClick={() => void generateBlynk(true)}>
              Write to Project
            </button>
          </div>

          <div className="vpin-list">
            {datastreams.map((ds, i) => (
              <div key={i} className="inline-row">
                <input
                  className="text-input"
                  style={{ width: 64 }}
                  value={ds.pin}
                  onChange={(e) =>
                    setDatastreams((prev) =>
                      prev.map((row, idx) => (idx === i ? { ...row, pin: e.target.value } : row)),
                    )
                  }
                />
                <input
                  className="text-input flex-grow"
                  value={ds.name}
                  onChange={(e) =>
                    setDatastreams((prev) =>
                      prev.map((row, idx) => (idx === i ? { ...row, name: e.target.value } : row)),
                    )
                  }
                />
                <select
                  className="select-input"
                  value={ds.type}
                  onChange={(e) =>
                    setDatastreams((prev) =>
                      prev.map((row, idx) =>
                        idx === i
                          ? { ...row, type: e.target.value as 'double' | 'int' | 'string' }
                          : row,
                      ),
                    )
                  }
                >
                  <option value="double">double</option>
                  <option value="int">int</option>
                  <option value="string">string</option>
                </select>
                <button
                  className="btn-sm"
                  onClick={() => setDatastreams((prev) => prev.filter((_, idx) => idx !== i))}
                >
                  x
                </button>
              </div>
            ))}
          </div>

          {blynkPreview && (
            <div className="code-preview-box">
              {blynkPreview.error ? (
                <div className="badge-danger">{blynkPreview.error}</div>
              ) : (
                <>
                  <div className="hint-text">
                    Library: <code>{blynkPreview.lib_dep}</code>
                    {blynkPreview.written_to_project &&
                      ` | Written to ${blynkPreview.written_to_project}/include/blynk_*.h`}
                  </div>
                  <pre className="build-viewport">
                    {blynkPreview.files?.['include/blynk_module.hpp'] ?? ''}
                  </pre>
                </>
              )}
            </div>
          )}
        </div>
      )}

      {subTab === 'database' && (
        <div className="iot-pane">
          <div className="inline-row">
            <select
              className="select-input"
              value={dbTarget}
              onChange={(e) => setDbTarget(e.target.value as 'sqlite' | 'postgresql_timescale')}
            >
              <option value="sqlite">SQLite WAL</option>
              <option value="postgresql_timescale">PostgreSQL + TimescaleDB</option>
            </select>
            <input
              className="text-input"
              value={entityName}
              onChange={(e) => setEntityName(e.target.value)}
              placeholder="table_name"
            />
            <button className="btn-sm" onClick={() => void generateDdl()}>
              Generate DDL
            </button>
            <button className="btn-sm" onClick={() => void refreshTables()}>
              Refresh Tables
            </button>
          </div>

          <div className="table-chips">
            {tables.map((t) => (
              <span key={t.table} className="table-chip">
                <button
                  className="btn-sm"
                  onClick={() => void runSqlQuery(`SELECT * FROM ${t.table} ORDER BY 1 DESC LIMIT 25`)}
                >
                  {t.table} ({t.rows})
                </button>
                <button className="btn-sm" title="Export CSV" onClick={() => void exportCsv(t.table)}>
                  CSV
                </button>
              </span>
            ))}
          </div>
          {csvNotice && <div className="hint-text">{csvNotice}</div>}

          <div className="inline-row">
            <input
              className="text-input flex-grow"
              value={sqlInput}
              onChange={(e) => setSqlInput(e.target.value)}
              placeholder="SELECT * FROM telemetry_logs LIMIT 20"
            />
            <button className="btn-accent btn-sm" onClick={() => void runSqlQuery()}>
              Run Read-Only SQL
            </button>
          </div>

          {queryResult && (
            <div className="db-result-box">
              {!queryResult.ok ? (
                <div className="badge-danger">{queryResult.error}</div>
              ) : (
                <div className="data-table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        {(queryResult.columns ?? []).map((col) => (
                          <th key={col}>{col}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {(queryResult.rows ?? []).length === 0 ? (
                        <tr>
                          <td colSpan={Math.max(1, (queryResult.columns ?? []).length)}>
                            0 rows returned.
                          </td>
                        </tr>
                      ) : (
                        (queryResult.rows ?? []).map((row, rIdx) => (
                          <tr key={rIdx}>
                            {row.map((cell, cIdx) => (
                              <td key={cIdx}>{cell === null ? 'NULL' : String(cell)}</td>
                            ))}
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {ddlOutput && <pre className="build-viewport">{ddlOutput}</pre>}
        </div>
      )}
    </div>
  );
}
