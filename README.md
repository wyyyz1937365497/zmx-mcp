# zmx-mcp

Zero-dependency [Model Context Protocol (MCP)](https://modelcontextprotocol.io) server for managing persistent [zmx](https://zmx.sh) terminal sessions.

Compatible with `zmx 1.0+` and requires only Node.js `>=18` (no `npm install` needed).

## Tools

| Tool | Description |
| --- | --- |
| `zmx_list` | List active zmx sessions (`short` option supported) |
| `zmx_run` | Run a command in a persistent zmx session (supports `detach`, `stdin`, `timeout_ms`) |
| `zmx_wait` | Block until detached task(s) in one or more sessions finish |
| `zmx_watch` | Watch a running session in the background; records exit code, duration, and output tail and emits `notifications/message` |
| `zmx_unwatch` | Stop watching a session (or `all: true`) |
| `zmx_watch_status` | Inspect active/finished watcher states and captured results |
| `zmx_history` | Read recent scrollback or active screen (`lines`, `screen`, `scrollback`, `format`) |
| `zmx_send` | Send raw PTY input / keystrokes (`\r`, `\u0003`, etc.) |
| `zmx_kill` | Kill one or more sessions (`force` option supported) |
| `zmx_attach` | Return human-in-the-loop attach/detach instructions |
| `zmx_version` | Show `zmx` version, `ghostty_vt` version, socket dir, and log dir |

## Requirements

- [zmx](https://zmx.sh) installed and available on `PATH` (or set `ZMX_BIN`)
- Node.js `>=18`

## Configuration

### Antigravity (`~/.gemini/config/mcp_config.json`)

```json
{
  "mcpServers": {
    "zmx": {
      "command": "node",
      "args": ["/absolute/path/to/zmx-mcp/src/server.mjs"]
    }
  }
}
```

### Antigravity Skill

Copy [`skill/zmx-mcp`](./skill/zmx-mcp) to `~/.gemini/config/skills/zmx-mcp/`:

```bash
mkdir -p ~/.gemini/config/skills
cp -r skill/zmx-mcp ~/.gemini/config/skills/
```

## Development & Test

```bash
chmod +x src/server.mjs
npm test
```

## License

MIT
