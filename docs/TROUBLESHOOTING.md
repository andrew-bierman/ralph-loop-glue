# Troubleshooting

Symptoms, likely causes, and fixes for Ralph Loop Glue across all five
harnesses. Start with the harness-specific section, then the shared failure
modes below. State and locking details live in
`skills/ralph-loop-glue/references/state.md`.

## First checks (all harnesses)

- **Restart the harness** after running `setup.mjs` or editing any hook,
  plugin, extension, or command file. Harnesses load these at startup.
- **Approve the hook / skill activation** when prompted (Codex, Gemini CLI).
  An unapproved hook silently does nothing.
- **Confirm the runtime is resolvable.** `setup.mjs` writes the absolute
  path of the runtime that launched it (`process.execPath` — the `bun`
  binary when run under Bun, the `node` binary when run under Node) into
  hook commands, so a harness that cannot find `bun` or `node` on its
  `PATH` still works. When wiring hooks by hand, use an absolute
  `bun`/`node` path instead of a bare `bun`.
- **Check the state file exists:** `.ralph/<run-id>.json` in the session's
  working directory, mode `0o600`. If it is missing, the run never started
  or was started in a different working directory.
- **Check for a lock:** `.ralph/<run-id>.json.lock` (and possibly
  `.ralph/<run-id>.json.lock.recover`). See "Locked or stale `.lock`"
  below.

## Claude Code

- Hook events: `UserPromptSubmit` (binds the session owner) and `Stop`
  (replays the next pass). Config: `~/.claude/settings.json` (or
  `CLAUDE_CONFIG_DIR`).
- **Loop stops after one pass:** the `Stop` hook is missing, or the final
  message did not end with a `[ralph:<id>:<n>:retry]` marker. The marker
  must be the last line of the message.
- **Stop replays even after `done`:** the completion promise was not
  emitted as the last `<promise>…</promise>` tag anywhere in the
  message (earlier tags are ignored as quoted prose), the `done` marker
  was not the last line of the message, or the promise text differs after
  whitespace normalization (see `references/state.md`).
- **Session owner mismatch:** a run bound to one session will not replay
  in another. Resume explicitly with `resume <run-id>` to rebind.

## Codex

- Hook events: `UserPromptSubmit` and `Stop`, in `~/.codex/hooks.json`
  (or `CODEX_HOME`). The hook command ends with `codex`, not `claude`.
- **Approve the hook** when Codex prompts; until approved, no replay
  happens.
- **Omnigent sessions:** if the run does not continue, check whether
  Omnigent shares `~/.codex/hooks.json` or uses an isolated `CODEX_HOME`,
  and whether it prompts for hook approval separately.

## OpenCode 2

- The plugin source is `skills/ralph-loop-glue/adapters/opencode`
  (`index.js`). `setup.mjs` does not edit `opencode.jsonc`: unless an
  existing `opencode.json`/`opencode.jsonc` already lists the adapter
  directory in `plugins`, it installs a shim at
  `<opencode config dir>/plugins/ralph-loop-glue.js` (by default
  `~/.config/opencode/plugins/ralph-loop-glue.js`) that re-exports
  `adapters/opencode/index.js`. The command file is
  `~/.config/opencode/commands/ralph-loop-glue.md` and uses `$ARGUMENTS`.
- **No continuation:** the shim is missing (or the config's `plugins`
  entry is wrong), or the plugin was not reloaded after setup. Restart
  OpenCode.
- **`opencode run` does not accept `--command`:** pass
  `/ralph-loop-glue ...` as the prompt message instead.

## Pi

- The extension is `~/.pi/agent/extensions/ralph-loop-glue.ts`, re-exporting
  `adapters/pi.mjs`. It listens to `before_agent_start` and
  `agent_settled`, so **Pi must support the `agent_settled` extension
  event**; older Pi versions never fire the continuation.
- **No continuation:** check the Pi version, restart Pi after setup, and
  confirm the extension file exists and re-exports the adapter.

## Gemini CLI

- Command: `~/.gemini/commands/ralph-loop-glue.toml` (uses `{{args}}`);
  hooks `BeforeAgent` and `AfterAgent` in `~/.gemini/settings.json`, with
  `gemini` as the final hook argument.
- **Approve skill activation / enable the hook** when prompted.
- **No continuation:** the `AfterAgent` hook reads `prompt_response`, not
  `last_assistant_message` — a hand-written hook copied from Claude/Codex
  that reads the wrong field will never replay.

## Shared failure modes

### Locked run

`nextPrompt` and `cancelRun` acquire `.ralph/<id>.json.lock` with up to 5
attempts, 50 ms apart. If the lock is still held, `nextPrompt` returns a
"currently locked" message and `cancelRun` returns
`{ cancelled: false, reason: 'locked' }`. Pause briefly and retry; do not
delete the lock while a pass is in flight.

### Stale `.lock` directory

A `.lock` older than 60 seconds is treated as stale and recovered
automatically (serialized through a `.lock.recover` directory so two
contenders do not race). If a run is stuck on a stale lock, wait past 60
seconds and retry, or remove the `.lock` (and `.lock.recover`) directory
only when no harness is actively working the run. A fresh `.lock` is
never removed by hand — it belongs to a live holder.

### Ambiguous active runs

Implicit continuation never guesses when several runs are active for a
session. `cancel` with no run ID returns
`{ cancelled: false, reason: 'ambiguous', activeIds: [...] }`. Name the
run explicitly: `cancel <run-id>` or `resume <run-id>`.

### Cross-session handoff

A run bound to one session (`owner` + `boundAtStart: true`) will not
replay in another session. Resume it explicitly in the new session with
`resume <run-id>`; resume rebinds the owner to the new session and
preserves the prompt, pass count, limit, and completion promise. If the
new session supplies no owner, the next valid pass marker binds it.

### Missing `bun` on harness PATH

Harnesses do not inherit your login-shell `PATH`. `setup.mjs` avoids
this by writing the absolute path of the runtime that launched it
(`process.execPath`) into hook commands. If you wired hooks by hand
with a bare `bun`, use an absolute `bun`/`node` path (the adapters are
plain ESM and run under both).

### Hook approval prompts

Codex and Gemini CLI may prompt to approve hooks or skill activation.
Approve once; the approval persists. If the prompt never appears, restart
the harness and re-run `setup.mjs` for that harness.

## Still stuck?

Re-run `bun <skill-dir>/adapters/setup.mjs --dry-run` to preview what
would change, then without `--dry-run` to apply it. Restart the harness,
approve any prompts, and start a fresh run with a small
`--max-iterations` (e.g. `1`) to isolate whether the problem is setup,
hooks, or state.
