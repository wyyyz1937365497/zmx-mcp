import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import readline from "node:readline";

const server = spawn(process.execPath, ["./src/server.mjs"], {
  stdio: ["pipe", "pipe", "inherit"],
});

const rl = readline.createInterface({ input: server.stdout, crlfDelay: Infinity });
const pending = new Map();
const notifications = [];
let nextId = 1;

rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(JSON.stringify(msg.error)));
    else resolve(msg.result);
  } else if (msg.method) {
    notifications.push(msg);
  }
});

function call(method, params) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  });
}

const session = `zmx-mcp-smoke-${Date.now()}`;

try {
  const init = await call("initialize", {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "smoke-test", version: "0.0.1" },
  });
  assert.equal(init.serverInfo.name, "zmx-mcp");

  const listTools = await call("tools/list", {});
  const names = listTools.tools.map((t) => t.name);
  assert.ok(names.includes("zmx_run"));
  assert.ok(names.includes("zmx_history"));
  assert.ok(names.includes("zmx_list"));
  assert.ok(names.includes("zmx_wait"));
  assert.ok(names.includes("zmx_send"));
  assert.ok(names.includes("zmx_kill"));
  assert.ok(names.includes("zmx_attach"));
  assert.ok(names.includes("zmx_watch"));
  assert.ok(names.includes("zmx_unwatch"));
  assert.ok(names.includes("zmx_watch_status"));
  assert.ok(names.includes("zmx_version"));
  console.log("tools/list ok:", names.join(", "));

  const ver = await call("tools/call", { name: "zmx_version", arguments: {} });
  assert.ok(!ver.isError);
  assert.ok(ver.content[0].text.includes("zmx"));
  console.log("zmx_version ok");

  const run1 = await call("tools/call", {
    name: "zmx_run",
    arguments: { session, command: "echo hello-zmx-mcp && pwd" },
  });
  assert.ok(!run1.isError, run1.content[0].text);
  assert.ok(run1.content[0].text.includes("hello-zmx-mcp"));
  console.log("zmx_run sync ok");

  const run2 = await call("tools/call", {
    name: "zmx_run",
    arguments: { session, command: "sleep 1 && echo detached-done", detach: true },
  });
  assert.ok(!run2.isError, run2.content[0].text);
  const waited = await call("tools/call", {
    name: "zmx_wait",
    arguments: { session, timeout_ms: 15000 },
  });
  assert.ok(!waited.isError, waited.content[0].text);
  console.log("zmx_run detach + zmx_wait ok");

  const hist = await call("tools/call", {
    name: "zmx_history",
    arguments: { session, lines: 20 },
  });
  assert.ok(!hist.isError, hist.content[0].text);
  assert.ok(hist.content[0].text.includes("detached-done"));
  console.log("zmx_history ok");

  const attach = await call("tools/call", {
    name: "zmx_attach",
    arguments: { session },
  });
  assert.ok(attach.content[0].text.includes(`zmx attach ${session}`));
  console.log("zmx_attach ok");

  // Test zmx_watch + notifications/message + zmx_watch_status
  const run3 = await call("tools/call", {
    name: "zmx_run",
    arguments: { session, command: "sleep 1 && echo watch-done", detach: true },
  });
  assert.ok(!run3.isError, run3.content[0].text);
  const watched = await call("tools/call", {
    name: "zmx_watch",
    arguments: { session, label: "smoke-watch", tail_lines: 10 },
  });
  assert.ok(!watched.isError, watched.content[0].text);

  let statusText = "";
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 300));
    const status = await call("tools/call", {
      name: "zmx_watch_status",
      arguments: { session },
    });
    statusText = status.content[0].text;
    if (!statusText.includes("State: watching")) break;
  }
  assert.ok(statusText.includes("State: completed"), statusText);
  assert.ok(statusText.includes("watch-done"), statusText);
  assert.ok(
    notifications.some((n) => n.method === "notifications/message" && String(n.params?.data).includes("watch-done")),
    "expected notifications/message for watch completion"
  );
  console.log("zmx_watch + notification + zmx_watch_status ok");

  const unwatch = await call("tools/call", {
    name: "zmx_unwatch",
    arguments: { session },
  });
  assert.ok(!unwatch.isError, unwatch.content[0].text);
  console.log("zmx_unwatch ok");

  const killed = await call("tools/call", {
    name: "zmx_kill",
    arguments: { session },
  });
  assert.ok(!killed.isError, killed.content[0].text);
  console.log("zmx_kill ok");
} finally {
  server.stdin.end();
  server.kill("SIGTERM");
}
