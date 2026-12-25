---
name: zmx-mcp
description: >-
  Manage persistent terminal sessions via the zmx-mcp MCP server (zmx_list, zmx_run,
  zmx_wait, zmx_history, zmx_send, zmx_kill, zmx_attach, zmx_version). Use this skill
  when the user asks to run commands in persistent zmx sessions, run long-lived background
  jobs that should survive across turns, inspect existing zmx session output, or hand off
  an interactive prompt (e.g. sudo password or TUI) to the user.
---

# Using zmx-mcp

The `zmx-mcp` MCP server exposes persistent [zmx](https://zmx.sh) terminal sessions as structured tools. Use it whenever shell state (working directory, exported env vars, background processes, interactive TUIs) should persist across commands or turns.

## Tool Workflow

1. **Discover sessions first** — Call `zmx_list` before creating or reusing a session name.
2. **Short synchronous commands** — Call `zmx_run(session, command)`. Prefer explicit session names tied to the task (e.g. `build`, `train`, `debug`).
3. **Long-running tasks** — Call `zmx_run(session, command, detach=true)` so the call returns immediately. Track completion with `zmx_wait(session)` or check progress with `zmx_history(session, lines=50)`.
4. **Inspect output** — Call `zmx_history(session, lines=100)`. Use `screen=true` for full-screen TUIs or `scrollback=N` when you need bounded context.
5. **Interactive input / interrupts** — Call `zmx_send(session, text)`. No automatic Enter is added: include `\r` to submit a line, or `\u0003` for Ctrl+C.
6. **Human-in-the-loop** — For password prompts, 2FA, or manual TUI interaction, call `zmx_attach(session)` and show the user the returned `zmx attach <session>` command and `Ctrl+\` detach hint.
7. **Cleanup** — Call `zmx_kill(session)` when a temporary session is no longer needed. Never kill user-owned sessions you did not create without asking.

## Version & Compatibility Check

If `zmx_list` reports `status=unreachable` or `err=Unexpected`, run `zmx_version` and inform the user that an existing session may have been started by an older incompatible `zmx` release (e.g. `0.x` vs `1.0+`). Do not force-kill unreachable sessions without user confirmation.

## Verification

After starting a command in a session, confirm it succeeded by checking the exit code from `zmx_run` / `zmx_wait` or reading the tail of `zmx_history`.
