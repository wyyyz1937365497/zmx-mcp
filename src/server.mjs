#!/usr/bin/env node
import { spawn } from "node:child_process";
import readline from "node:readline";

const SERVER_NAME = "zmx-mcp";
const SERVER_VERSION = "0.1.0";
const SUPPORTED_PROTOCOL_VERSIONS = [
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
];
const ZMX_BIN = process.env.ZMX_BIN || "zmx";

function runZmx(args, { stdin, timeoutMs = 120000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(ZMX_BIN, args, {
      stdio: ["pipe", "pipe", "pipe"],
      env: process.env,
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;

    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            child.kill("SIGTERM");
            setTimeout(() => child.kill("SIGKILL"), 2000).unref();
          }, timeoutMs)
        : null;

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });

    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({
        exitCode: 127,
        stdout,
        stderr: stderr ? `${stderr}\n${err.message}` : err.message,
        timedOut,
      });
    });

    child.on("close", (code, signal) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({
        exitCode: code ?? (signal ? 128 : 1),
        stdout,
        stderr,
        timedOut,
        signal,
      });
    });

    if (stdin !== undefined && stdin !== null) {
      child.stdin.write(stdin);
    }
    child.stdin.end();
  });
}

function asTextResult(text, isError = false) {
  return {
    content: [{ type: "text", text }],
    ...(isError ? { isError: true } : {}),
  };
}

function formatZmxResult(res, { emptyOkText = "(no output)" } = {}) {
  const parts = [];
  if (res.stdout.trim().length > 0) parts.push(res.stdout.trimEnd());
  if (res.stderr.trim().length > 0) parts.push(`[stderr]\n${res.stderr.trimEnd()}`);
  if (res.timedOut) {
    parts.push(`[timeout] zmx command exceeded timeout and was terminated.`);
  }
  const text = parts.length > 0 ? parts.join("\n\n") : emptyOkText;
  const failed = res.timedOut || res.exitCode !== 0;
  if (failed && !res.timedOut) {
    return asTextResult(`${text}\n\n[exit code: ${res.exitCode}]`, true);
  }
  return asTextResult(text, failed);
}

function requireSessionName(value, field = "session") {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Missing required non-empty string parameter: ${field}`);
  }
  return value.trim();
}

function resolveSessions(args) {
  if (Array.isArray(args.sessions) && args.sessions.length > 0) {
    return args.sessions.map((s) => requireSessionName(s, "sessions[]"));
  }
  if (typeof args.session === "string" && args.session.trim().length > 0) {
    return [args.session.trim()];
  }
  throw new Error("Provide either 'session' (string) or 'sessions' (non-empty string array).");
}

function tailLines(text, lines) {
  if (!lines || lines <= 0) return "";
  const arr = text.split(/\r?\n/);
  if (arr.length > 0 && arr[arr.length - 1] === "") arr.pop();
  return arr.slice(-lines).join("\n");
}

function formatDuration(ms) {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const restSeconds = seconds % 60;
  if (minutes < 60) return restSeconds ? `${minutes}m ${restSeconds}s` : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const restMinutes = minutes % 60;
  return restMinutes ? `${hours}h ${restMinutes}m` : `${hours}h`;
}

function parseSessionInfo(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith("name=") && !trimmed.startsWith("→ name=")) return undefined;
  const clean = trimmed.replace(/^→\s+/, "");
  const info = { name: "" };
  for (const field of clean.split("\t")) {
    const eq = field.indexOf("=");
    if (eq <= 0) continue;
    const key = field.slice(0, eq);
    const value = field.slice(eq + 1);
    if (key === "name") info.name ||= value;
    else if (key === "created") info.created ??= Number(value);
    else if (key === "ended") info.ended ??= Number(value);
    else if (key === "exit_code") info.exitCode ??= Number(value);
    else if (key === "cmd") info.cmd ??= value;
    else if (key === "cwd") info.cwd ??= value;
    else if (key === "status") info.status ??= value;
  }
  return info.name ? info : undefined;
}

async function getSessionInfo(session) {
  const res = await runZmx(["list"], { timeoutMs: 10000 });
  if (res.exitCode !== 0) return undefined;
  for (const line of res.stdout.split(/\r?\n/)) {
    const info = parseSessionInfo(line);
    if (info?.name === session) return info;
  }
  return undefined;
}

// ── Background watchers (zmx_watch / zmx_unwatch / zmx_watch_status) ───────
const watches = new Map();

function notifyClientLog(level, data) {
  send({
    jsonrpc: "2.0",
    method: "notifications/message",
    params: {
      level,
      logger: SERVER_NAME,
      data,
    },
  });
}

function formatWatchSummary(w) {
  const lines = [];
  lines.push(`Session: ${w.session}`);
  if (w.label) lines.push(`Label: ${w.label}`);
  lines.push(`State: ${w.state}`);
  if (w.exitCode !== undefined && w.exitCode !== null) {
    lines.push(`Exit code: ${w.exitCode}`);
  }
  if (w.command) lines.push(`Command: ${w.command}`);
  if (w.cwd) lines.push(`Working directory: ${w.cwd}`);
  if (w.finishedAt) {
    lines.push(`Duration: ${formatDuration(w.finishedAt - w.startedAt)}`);
  } else {
    lines.push(`Elapsed: ${formatDuration(Date.now() - w.startedAt)}`);
  }
  if (w.detail) lines.push(`Detail: ${w.detail}`);
  if (w.outputTail) {
    lines.push("", `Output tail (last ${w.tailLines} lines):`, w.outputTail);
  }
  return lines.join("\n");
}

function startWatch({ session, label, command, tailLines: tailLimit = 20 }) {
  const child = spawn(ZMX_BIN, ["wait", session], {
    stdio: ["ignore", "pipe", "pipe"],
    env: process.env,
  });

  const watch = {
    session,
    label,
    command,
    cwd: undefined,
    tailLines: tailLimit,
    startedAt: Date.now(),
    finishedAt: undefined,
    state: "watching",
    exitCode: undefined,
    detail: undefined,
    outputTail: undefined,
    cancelled: false,
    child,
  };
  watches.set(session, watch);

  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });

  const finish = async (code, errMsg) => {
    if (watch.finishedAt) return;
    watch.finishedAt = Date.now();
    watch.child = null;

    if (watch.cancelled) {
      watch.state = "cancelled";
      return;
    }

    const combinedErr = [stderr.trim(), errMsg].filter(Boolean).join("\n");
    const disappeared = /disappeared before completing/.test(combinedErr);
    const missing = code === 2 || /no matching sessions found/.test(combinedErr);
    const parsed = /exit_code=(\d+)/.exec(stdout);
    const exitCode = parsed ? Number(parsed[1]) : code;

    const info = await getSessionInfo(session);
    watch.command = watch.command ?? info?.cmd;
    watch.cwd = info?.cwd?.replace(/^file:\/\/[^/]*/, "");

    if (missing) {
      watch.state = "missing";
      watch.detail = "session disappeared before it could be watched";
    } else if (disappeared) {
      watch.state = "disappeared";
      watch.detail = "session process exited (no tracked exit code)";
    } else if (errMsg) {
      watch.state = "error";
      watch.detail = errMsg;
    } else {
      watch.exitCode = exitCode;
      watch.state = exitCode === 0 ? "completed" : "failed";
    }

    if (!missing && watch.tailLines > 0) {
      const hist = await runZmx(["history", session], { timeoutMs: 15000 });
      if (hist.exitCode === 0 && hist.stdout) {
        let tail = tailLines(hist.stdout, watch.tailLines).trimEnd();
        if (tail.length > 4000) tail = `…\n${tail.slice(-4000)}`;
        if (tail) watch.outputTail = tail;
      }
    }

    const summary = `[zmx] Watched task finished.\n\n${formatWatchSummary(watch)}`;
    notifyClientLog(watch.state === "failed" || watch.state === "error" ? "error" : "info", summary);
  };

  child.on("error", (err) => {
    void finish(-1, err.message);
  });
  child.on("close", (code) => {
    void finish(code ?? -1);
  });

  return watch;
}

const TOOLS = [
  {
    name: "zmx_list",
    description: "List active zmx terminal sessions.",
    inputSchema: {
      type: "object",
      properties: {
        short: {
          type: "boolean",
          description: "Output only session names (passes --short).",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "zmx_run",
    description:
      "Execute a command inside a persistent zmx session (creating the session if needed). Filesystem state, exported env vars, and background processes persist across calls. Use detach=true for long-running tasks, then call zmx_wait or zmx_history.",
    inputSchema: {
      type: "object",
      properties: {
        session: {
          type: "string",
          description: "Target zmx session name.",
        },
        command: {
          oneOf: [
            { type: "string" },
            { type: "array", items: { type: "string" }, minItems: 1 },
          ],
          description: "Shell command string or argv array to run inside the session.",
        },
        detach: {
          type: "boolean",
          description: "Run detached (-d) and return immediately. Track with zmx_wait.",
        },
        stdin: {
          type: "string",
          description: "Optional text to pipe into the command's stdin.",
        },
        timeout_ms: {
          type: "integer",
          minimum: 1000,
          description: "Timeout in milliseconds (default: 120000).",
        },
      },
      required: ["session", "command"],
      additionalProperties: false,
    },
  },
  {
    name: "zmx_wait",
    description: "Wait for detached task(s) in one or more zmx sessions to complete.",
    inputSchema: {
      type: "object",
      properties: {
        session: {
          type: "string",
          description: "Single zmx session name to wait for.",
        },
        sessions: {
          type: "array",
          items: { type: "string" },
          minItems: 1,
          description: "Multiple zmx session names to wait for.",
        },
        timeout_ms: {
          type: "integer",
          minimum: 1000,
          description: "Timeout in milliseconds (default: 300000).",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "zmx_history",
    description: "Read recent scrollback or active screen output from a zmx session.",
    inputSchema: {
      type: "object",
      properties: {
        session: {
          type: "string",
          description: "Target zmx session name.",
        },
        lines: {
          type: "integer",
          minimum: 1,
          description: "Return only the last N lines (default: 100).",
        },
        screen: {
          type: "boolean",
          description: "Output only the active screen (--screen).",
        },
        scrollback: {
          type: "integer",
          minimum: 0,
          description: "Include up to N rows of scrollback above active screen (--scrollback N).",
        },
        format: {
          type: "string",
          enum: ["plain", "vt", "html"],
          description: "Output format (default: plain).",
        },
      },
      required: ["session"],
      additionalProperties: false,
    },
  },
  {
    name: "zmx_send",
    description:
      "Send raw text/keystrokes to a zmx session PTY (fire-and-forget). No automatic carriage return is appended; include \\r to press Enter, or \\u0003 for Ctrl+C.",
    inputSchema: {
      type: "object",
      properties: {
        session: {
          type: "string",
          description: "Target zmx session name.",
        },
        text: {
          type: "string",
          description: "Raw bytes/text to send to the session PTY.",
        },
      },
      required: ["session", "text"],
      additionalProperties: false,
    },
  },
  {
    name: "zmx_kill",
    description: "Kill one or more zmx sessions and all attached clients.",
    inputSchema: {
      type: "object",
      properties: {
        session: {
          type: "string",
          description: "Single zmx session name to kill.",
        },
        sessions: {
          type: "array",
          items: { type: "string" },
          minItems: 1,
          description: "Multiple zmx session names to kill.",
        },
        force: {
          type: "boolean",
          description: "Force kill (--force).",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "zmx_attach",
    description:
      "Return human-in-the-loop instructions for manually attaching to a zmx session (e.g. for password prompts or interactive TUIs).",
    inputSchema: {
      type: "object",
      properties: {
        session: {
          type: "string",
          description: "Target zmx session name.",
        },
      },
      required: ["session"],
      additionalProperties: false,
    },
  },
  {
    name: "zmx_watch",
    description:
      "Start a background watcher (`zmx wait <session>`) for a running zmx session and return immediately. When the task finishes, captures exit code, duration, and output tail, emits an MCP `notifications/message` event, and stores the result for `zmx_watch_status`.",
    inputSchema: {
      type: "object",
      properties: {
        session: {
          type: "string",
          description: "Target zmx session name to watch.",
        },
        label: {
          type: "string",
          description: "Optional human-readable label (e.g. 'nightly build').",
        },
        tail_lines: {
          type: "integer",
          minimum: 0,
          maximum: 200,
          description: "Output tail lines captured on completion (default: 20).",
        },
      },
      required: ["session"],
      additionalProperties: false,
    },
  },
  {
    name: "zmx_unwatch",
    description: "Stop watching one zmx session, or all watched sessions.",
    inputSchema: {
      type: "object",
      properties: {
        session: {
          type: "string",
          description: "Session name to stop watching.",
        },
        all: {
          type: "boolean",
          description: "Stop and clear all watches.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "zmx_watch_status",
    description:
      "Check status and captured completion results for active/finished `zmx_watch` watchers.",
    inputSchema: {
      type: "object",
      properties: {
        session: {
          type: "string",
          description: "Optional session name to inspect. Omit to list all watchers.",
        },
        clear_finished: {
          type: "boolean",
          description: "Remove finished watchers from memory after reporting them.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "zmx_version",
    description: "Show installed zmx version, ghostty_vt version, socket_dir, and log_dir.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
];

async function handleToolCall(name, args = {}) {
  switch (name) {
    case "zmx_list": {
      const cmdArgs = ["list"];
      if (args.short) cmdArgs.push("--short");
      const res = await runZmx(cmdArgs, { timeoutMs: 15000 });
      return formatZmxResult(res, { emptyOkText: "No active zmx sessions." });
    }

    case "zmx_run": {
      const session = requireSessionName(args.session);
      const cmdArgs = ["run", session];
      if (args.detach) cmdArgs.push("-d");

      let stdin = args.stdin;
      if (typeof args.command === "string") {
        if (args.command.trim().length === 0) {
          throw new Error("Parameter 'command' must be non-empty.");
        }
        if (stdin !== undefined && stdin !== null) {
          // Preserve caller stdin while still running a full shell command string.
          cmdArgs.push("bash", "-c", args.command);
        } else {
          // Pipe command string directly so zmx executes it in the persistent shell
          // without single-quoting the entire string as one executable name.
          stdin = args.command;
        }
      } else if (Array.isArray(args.command) && args.command.length > 0) {
        cmdArgs.push(...args.command.map(String));
      } else {
        throw new Error("Parameter 'command' must be a non-empty string or string array.");
      }

      const timeoutMs =
        typeof args.timeout_ms === "number" ? args.timeout_ms : args.detach ? 30000 : 120000;
      const res = await runZmx(cmdArgs, { stdin, timeoutMs });
      return formatZmxResult(res, {
        emptyOkText: args.detach
          ? `Started detached command in zmx session '${session}'. Use zmx_wait or zmx_history to track progress.`
          : "(command completed with no output)",
      });
    }

    case "zmx_wait": {
      const sessions = resolveSessions(args);
      const timeoutMs = typeof args.timeout_ms === "number" ? args.timeout_ms : 300000;
      const res = await runZmx(["wait", ...sessions], { timeoutMs });
      return formatZmxResult(res, {
        emptyOkText: `Finished waiting for session(s): ${sessions.join(", ")}`,
      });
    }

    case "zmx_history": {
      const session = requireSessionName(args.session);
      const cmdArgs = ["history", session];
      if (args.format === "vt") cmdArgs.push("--vt");
      if (args.format === "html") cmdArgs.push("--html");
      if (args.screen) cmdArgs.push("--screen");
      if (typeof args.scrollback === "number") {
        cmdArgs.push("--scrollback", String(args.scrollback));
      }
      const res = await runZmx(cmdArgs, { timeoutMs: 30000 });
      if (res.exitCode !== 0 || res.timedOut) {
        return formatZmxResult(res);
      }
      const limit = typeof args.lines === "number" ? args.lines : 100;
      const output = tailLines(res.stdout, limit);
      return asTextResult(output.length > 0 ? output : "(empty session history)");
    }

    case "zmx_send": {
      const session = requireSessionName(args.session);
      if (typeof args.text !== "string") {
        throw new Error("Missing required string parameter: text");
      }
      const res = await runZmx(["send", session], { stdin: args.text, timeoutMs: 15000 });
      return formatZmxResult(res, { emptyOkText: `Sent input to session '${session}'.` });
    }

    case "zmx_kill": {
      const sessions = resolveSessions(args);
      const cmdArgs = ["kill", ...sessions];
      if (args.force) cmdArgs.push("--force");
      const res = await runZmx(cmdArgs, { timeoutMs: 15000 });
      return formatZmxResult(res, { emptyOkText: `Killed session(s): ${sessions.join(", ")}` });
    }

    case "zmx_attach": {
      const session = requireSessionName(args.session);
      return asTextResult(
        [
          `To attach to zmx session '${session}' interactively, run:`,
          `  zmx attach ${session}`,
          `When finished, detach without killing the session using: Ctrl+\\`,
        ].join("\n")
      );
    }

    case "zmx_watch": {
      const session = requireSessionName(args.session);
      const existing = watches.get(session);
      if (existing && existing.state === "watching") {
        return asTextResult(
          `Already watching session '${session}'. Use zmx_watch_status or zmx_unwatch first.`,
          true
        );
      }
      const tailLimit = typeof args.tail_lines === "number" ? args.tail_lines : 20;
      const watch = startWatch({
        session,
        label: typeof args.label === "string" ? args.label : undefined,
        tailLines: tailLimit,
      });
      return asTextResult(
        [
          `Started watching zmx session '${session}'${watch.label ? ` [${watch.label}]` : ""}.`,
          `Check progress/result with zmx_watch_status(session="${session}"), or stop with zmx_unwatch(session="${session}").`,
          `An MCP notifications/message event will also be emitted when the task exits.`,
        ].join("\n")
      );
    }

    case "zmx_unwatch": {
      if (args.all) {
        const count = watches.size;
        for (const w of watches.values()) {
          w.cancelled = true;
          w.child?.kill("SIGTERM");
        }
        watches.clear();
        return asTextResult(`Stopped and cleared ${count} watcher(s).`);
      }
      const session = requireSessionName(args.session);
      const w = watches.get(session);
      if (!w) {
        return asTextResult(`No watcher found for session '${session}'.`);
      }
      w.cancelled = true;
      w.child?.kill("SIGTERM");
      watches.delete(session);
      return asTextResult(`Stopped watching session '${session}'.`);
    }

    case "zmx_watch_status": {
      if (typeof args.session === "string" && args.session.trim().length > 0) {
        const session = args.session.trim();
        const w = watches.get(session);
        if (!w) return asTextResult(`No watcher found for session '${session}'.`);
        const text = formatWatchSummary(w);
        if (args.clear_finished && w.state !== "watching") watches.delete(session);
        return asTextResult(text);
      }
      if (watches.size === 0) return asTextResult("No active or recorded watchers.");
      const blocks = [];
      for (const [key, w] of watches.entries()) {
        blocks.push(formatWatchSummary(w));
        if (args.clear_finished && w.state !== "watching") watches.delete(key);
      }
      return asTextResult(blocks.join("\n\n---\n\n"));
    }

    case "zmx_version": {
      const res = await runZmx(["version"], { timeoutMs: 10000 });
      return formatZmxResult(res);
    }

    default:
      throw Object.assign(new Error(`Unknown tool: ${name}`), { code: -32601 });
  }
}

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function sendError(id, code, message, data) {
  send({
    jsonrpc: "2.0",
    id,
    error: {
      code,
      message,
      ...(data !== undefined ? { data } : {}),
    },
  });
}

async function handleMessage(msg) {
  if (!msg || msg.jsonrpc !== "2.0") return;

  const { id, method, params } = msg;
  const isNotification = id === undefined || id === null;

  try {
    switch (method) {
      case "initialize": {
        const requested = params?.protocolVersion;
        const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
          ? requested
          : "2025-03-26";
        send({
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion,
            capabilities: {
              tools: {},
              logging: {},
            },
            serverInfo: {
              name: SERVER_NAME,
              version: SERVER_VERSION,
            },
          },
        });
        return;
      }

      case "notifications/initialized":
      case "notifications/cancelled":
        return;

      case "ping":
        if (!isNotification) send({ jsonrpc: "2.0", id, result: {} });
        return;

      case "tools/list":
        send({
          jsonrpc: "2.0",
          id,
          result: { tools: TOOLS },
        });
        return;

      case "tools/call": {
        const toolName = params?.name;
        const toolArgs = params?.arguments ?? {};
        try {
          const result = await handleToolCall(toolName, toolArgs);
          send({ jsonrpc: "2.0", id, result });
        } catch (err) {
          if (err?.code === -32601) {
            sendError(id, -32601, err.message);
          } else {
            send({
              jsonrpc: "2.0",
              id,
              result: asTextResult(err instanceof Error ? err.message : String(err), true),
            });
          }
        }
        return;
      }

      default:
        if (!isNotification) {
          sendError(id, -32601, `Method not found: ${method}`);
        }
    }
  } catch (err) {
    if (!isNotification) {
      sendError(id, -32603, err instanceof Error ? err.message : String(err));
    }
  }
}

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    sendError(null, -32700, "Parse error", err instanceof Error ? err.message : String(err));
    return;
  }
  void handleMessage(parsed);
});

process.stdin.on("end", () => {
  process.exit(0);
});
