# Live Harness Continuation Verification

Repeatable smoke procedure, harness wiring checklists, and the 5-harness x 6-scenario verification matrix for `ralph-loop-glue`.

## 1. Environment & Prerequisites

- **Install `ralph-loop-glue`**:
  - Project or global install via Skills CLI:
    ```sh
    npx skills add andrew-bierman/ralph-loop-glue --skill ralph-loop-glue -a claude-code codex opencode pi gemini-cli
    ```
  - Or verify `.agents/skills/ralph-loop-glue` (project) / `~/.agents/skills/ralph-loop-glue` (global) is present.
- **Runtimes**: `bun` and `node` available on `PATH`.
- **Adapter setup**: Run `setup.mjs` (or verify manual wiring from Section 3) and restart each affected harness:
  ```sh
  bun .agents/skills/ralph-loop-glue/adapters/setup.mjs
  ```
  - Use `--dry-run` first to preview config changes.
  - `setup.mjs` writes `process.execPath` (the absolute `bun` binary path) into hook commands so harnesses do not depend on login-shell `PATH`.
- **Disposable test directory**: Run smoke checks in an isolated directory (outside git-tracked commits so `.ralph/` state stays private and untracked):
  ```sh
  mkdir -p "$HOME/.cache/ralph-loop-glue/smoke-$(date +%s)"
  cd "$HOME/.cache/ralph-loop-glue/smoke-$(date +%s)"
  ```

## 2. Repeatable 6-Step Smoke Procedure

Use the harness-specific skill invocation prefix in each step below:

| Harness | Invocation prefix |
| --- | --- |
| Claude Code | `/ralph-loop-glue` |
| Codex (CLI & Native Omnigent) | `$ralph-loop-glue` |
| OpenCode 2 | `/ralph-loop-glue` |
| Pi | `/skill:ralph-loop-glue` |
| Gemini CLI | `/ralph-loop-glue` |

Inspect `.ralph/<run-id>.json` in the disposable directory after each step.

1. **Loop start**
   - Run: `<invoke> "Smoke check" --max-iterations 3 --completion-promise "SMOKE PASS"`
   - **Expected**:
     - `.ralph/<id>.json` is created with owner-only permissions (`0600`) and a 32-character lowercase hex `<id>`.
     - `status` is `"active"`, `iteration` is `1`, `limit` is `3`, and `completionPromise` is `"SMOKE PASS"`.
     - When the adapter supplies a session owner on prompt submission, `owner` is `"<harness>:<session>"` and `boundAtStart` is `true`.

2. **Pass-marker replay (`retry`)**
   - Have the assistant complete pass 1 and emit `[ralph:<id>:1:retry]` on its own line at the end of the response.
   - **Expected**:
     - The harness stop/settled hook automatically replays the original prompt for pass 2 without manual user input.
     - `.ralph/<id>.json` updates to `iteration: 2` with `status: "active"`.

3. **`--max-iterations`**
   - Run a loop with `--max-iterations 2` (or continue to pass 2 of a 2-iteration run) and have the assistant emit `[ralph:<id>:2:retry]` on pass 2.
   - **Expected**:
     - Continuation stops automatically.
     - `.ralph/<id>.json` transitions to `status: "exhausted"`.

4. **`--completion-promise` (`done`)**
   - On an active loop configured with `--completion-promise "SMOKE PASS"`, have the assistant emit:
     ```text
     <promise>SMOKE PASS</promise>
     [ralph:<id>:2:done]
     ```
     (using the current pass number).
   - **Expected**:
     - Continuation stops automatically.
     - `.ralph/<id>.json` transitions to `status: "done"`.

5. **`cancel`**
   - Start an active loop, then invoke `<invoke> cancel <id>` (or `<invoke> cancel` when only one run is active in the directory).
   - **Expected**:
     - `.ralph/<id>.json` transitions to `status: "cancelled"`.
     - Subsequent turns do not replay the cancelled loop.

6. **`resume`**
   - Invoke `<invoke> resume <id>` (in the same or a new session; supply a higher `--max-iterations` if resuming an `exhausted` run).
   - **Expected**:
     - `.ralph/<id>.json` transitions to `status: "active"`.
     - `owner` is updated to the new session owner (or `owner` and `boundAtStart` are removed if no owner is supplied), while the original prompt and `iteration` are preserved.
     - Continuation resumes from the preserved `iteration`.

## 3. Harness-Specific Wiring & Caveats Checklists

### Claude Code
- [x] **Hooks**: `hooks.UserPromptSubmit` and `hooks.Stop` configured in `~/.claude/settings.json` (or `$CLAUDE_CONFIG_DIR/settings.json`) pointing to `bun "<SKILL_DIR>/adapters/stop.mjs" claude`.
- [x] **Caveats**:
  - Restart Claude Code after modifying `settings.json`.
  - Uses an absolute `bun` path (or `node`) if the harness environment does not inherit user `PATH`.
  - `Stop` relies on `last_assistant_message`; once `boundAtStart` is `true`, a `Stop` event in the continuation chain can recover a missing pass marker (so a prompt without a marker or promise will still replay until `--max-iterations` or `cancel`).
  - Verified in headless `claude -p --dangerously-skip-permissions` (`2.1.339`) with isolated `CLAUDE_CONFIG_DIR`.

### Codex (CLI & Native Codex inside Omnigent)
- [x] **Hooks**: `hooks.UserPromptSubmit` and `hooks.Stop` configured in `~/.codex/hooks.json` (or `$CODEX_HOME/hooks.json`) pointing to `bun "<SKILL_DIR>/adapters/stop.mjs" codex` (verified `hooks` feature `stable: true` in `codex-cli 0.174.0`).
- [ ] **Caveats**:
  - Approve the hook prompt in Codex if prompted on first run.
  - Restart Codex after updating `hooks.json`.
  - For **native Codex inside Omnigent**: verify whether Omnigent shares `~/.codex/hooks.json` or uses an isolated `CODEX_HOME`, and record any Omnigent UI hook-approval or session-id differences. (Blocked in headless worker: `omnigent` binary/GUI unavailable; `codex exec` blocked by ChatGPT usage limit.)

### OpenCode 2
- [x] **Plugin**: `<SKILL_DIR>/adapters/opencode` added to `plugins` in `opencode.json` / `opencode.jsonc`, or ESM re-export installed at `~/.config/opencode/plugins/ralph-loop-glue.js` (respecting `OPENCODE_CONFIG_DIR` / `XDG_CONFIG_HOME`).
- [x] **Command**: `<SKILL_DIR>/adapters/opencode-command.md` copied to `~/.config/opencode/commands/ralph-loop-glue.md`.
- [ ] **Caveats**:
  - Subscribes to `session.execution.succeeded` and hooks `prompt`.
  - Restart OpenCode 2 after installing the plugin and command.
  - `opencode run` (`v2.1.2`) does not accept `--command`; pass `/ralph-loop-glue ...` as the prompt message. (Live execution blocked by provider quota/balance limits on `zai` and `opencode-go`.)

### Pi
- [x] **Extension**: `~/.pi/agent/extensions/ralph-loop-glue.ts` (or `$PI_CODING_AGENT_DIR/extensions/ralph-loop-glue.ts`) re-exports `<SKILL_DIR>/adapters/pi.mjs`.
- [ ] **Caveats**:
  - Listens to `before_agent_start` and `agent_settled`.
  - Requires a Pi version that supports the `agent_settled` extension event; record the minimum verified Pi version.
  - Invoke with `/skill:ralph-loop-glue`. (`pi 1.8.0` live execution blocked by ChatGPT subscription sharing usage limit / `zai` balance.)

### Gemini CLI
- [ ] **Hooks**: `hooks.BeforeAgent` and `hooks.AfterAgent` configured in `~/.gemini/settings.json` pointing to `bun "<SKILL_DIR>/adapters/stop.mjs" gemini`.
- [ ] **Command**: `<SKILL_DIR>/adapters/gemini-command.toml` copied to `~/.gemini/commands/ralph-loop-glue.toml`.
- [ ] **Caveats**:
  - Gemini CLI may prompt to approve skill activation or enable the hook.
  - Restart Gemini CLI after editing `settings.json` or adding the command TOML.
  - (`gemini` binary not installed in worker environment.)

## 4. Verification Results Matrix (5 Harnesses x 6 Scenarios)

Record `Status` per scenario as `pass`, `fail`, or `blocked` (with the exact missing prerequisite, e.g., binary, auth, or interactive UI session, in `Caveats`).

| Harness | Verified Version | Loop Start | Pass-Marker Replay (`retry`) | `--max-iterations` | `--completion-promise` (`done`) | `cancel` | `resume` | Date | Caveats |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Claude Code | `2.1.339` | `pass` | `pass` | `pass` | `pass` | `pass` | `pass` | `2026-12-07` | Verified via `claude -p --dangerously-skip-permissions` with isolated `CLAUDE_CONFIG_DIR`. `UserPromptSubmit` bound `owner: "claude:<uuid>"` and `boundAtStart: true`; `Stop` recovered missing markers until limit/promise/cancel. |
| Codex (CLI & Native Omnigent) | `codex-cli 0.174.0` (CLI); Omnigent N/A | `blocked` | `blocked` | `blocked` | `blocked` | `blocked` | `blocked` | `2026-12-07` | `hooks` feature `stable: true` and `hooks.json` wired via `setup.mjs`, but `codex exec` hit ChatGPT usage limit (resets Dec 10, 2026 1:28 AM). `omnigent` binary/GUI session unavailable in headless worker. |
| OpenCode 2 | `opencode v2.1.2` | `blocked` | `blocked` | `blocked` | `blocked` | `blocked` | `blocked` | `2026-12-07` | `commands/ralph-loop-glue.md` and `plugins/ralph-loop-glue.js` wired via `setup.mjs`, but `opencode run --standalone --auto` hit provider limits (`zai`: insufficient balance; `opencode-go`: monthly usage limit reached). |
| Pi | `1.8.0` | `blocked` | `blocked` | `blocked` | `blocked` | `blocked` | `blocked` | `2026-12-07` | `extensions/ralph-loop-glue.ts` wired via `setup.mjs`, but `pi -p` hit ChatGPT subscription sharing usage limit (`zai` also has insufficient balance). |
| Gemini CLI | _not installed_ | `blocked` | `blocked` | `blocked` | `blocked` | `blocked` | `blocked` | `2026-12-07` | `gemini` binary not found on `PATH` in worker environment. |
