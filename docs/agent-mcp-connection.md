# Panduan Koneksi MCP ke Agen AI Eksternal (`micronApp`)

Aplikasi Standalone `micronApp` mengekspos server MCP melalui **Streamable HTTP** (`http://127.0.0.1:<port>/mcp`) serta menyediakan **`stdio` Thin Proxy** yang otomatis meneruskan perintah ke daemon aktif tanpa konflik port COM.

---

## 1. Opsi A: Koneksi via Streamable HTTP (Disarankan saat GUI Aktif)

Pastikan URL adalah string murni tanpa format Markdown link, dan sertakan token sesi dari `%LOCALAPPDATA%\micronApp\engine.lock.json` (atau gunakan Opsi B `stdio` Thin Proxy yang membaca `engine.lock.json` otomatis).

```json
{
  "mcpServers": {
    "micron-app": {
      "type": "streamable-http",
      "url": "http://127.0.0.1:8765/mcp",
      "headers": {
        "Authorization": "Bearer ${MICRON_SESSION_TOKEN}"
      }
    }
  }
}
```

---

## 2. Opsi B: Koneksi via `stdio` Thin Proxy (Disarankan untuk Auto-Discovery & Headless)

Mode ini kompatibel dengan `agy`, Claude Code, dan Codex baik saat GUI terbuka maupun tertutup:
- Jika GUI `micronApp` sedang berjalan, `stdio_server` membaca `engine.lock.json` dan mem-proxy semua JSON-RPC ke daemon HTTP aktif (termasuk token sesi otomatis — tidak ada konflik port COM).
- Jika GUI tidak berjalan, `stdio_server` men-spawn daemon headless lokal dengan OS file lock eksklusif.

```json
{
  "mcpServers": {
    "micron-app": {
      "command": "python",
      "args": ["-m", "mcp_engine.stdio_server", "--workspace", "${workspaceFolder}"],
      "env": {
        "MICRON_KB_PATH": "./knowledge-base"
      }
    }
  }
}
```
