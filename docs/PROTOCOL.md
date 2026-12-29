# 📐 Ralph Loop Glue Protocol & State Specification

This specification defines the on-disk state format, locking protocol, pass-marker grammar, session ownership model, and cross-harness adapter contracts for **Ralph Loop Glue**.

## 1. Architecture Overview

Ralph Loop Glue decouples loop state from any single coding agent by persisting each loop in the workspace's `.ralph/` directory and driving turn-to-turn replays through thin harness adapters that share one pure-ESM state engine (`core.mjs`).

```mermaid
flowchart LR
    subgraph Harnesses
        CC["Claude Code<br/>UserPromptSubmit / Stop"]
        CX["Codex<br/>UserPromptSubmit / Stop"]
        GM["Gemini CLI<br/>BeforeAgent / AfterAgent"]
        PI["Pi<br/>before_agent_start / agent_settled"]
        OC["OpenCode 2<br/>prompt / session.execution.succeeded"]
    end

    subgraph Adapters["skills/ralph-loop-glue/adapters/"]
        STOP["stop.mjs"]
        PIA["pi.mjs"]
        OCA["opencode/index.js"]
        CLI["state.mjs"]
        CORE["core.mjs"]
    end

    subgraph Disk[".ralph/ (0o700)"]
        STATE["&lt;run-id&gt;.json (0o600)"]
        LOCK["&lt;run-id&gt;.json.lock/ (0o700)<br/>└─ owner (0o600)"]
        RECOVER["&lt;run-id&gt;.json.lock.recover/"]
        STAGE["&lt;run-id&gt;.json.&lt;uuid&gt; (temp)"]
    end

    CC --> STOP
    CX --> STOP
    GM --> STOP
    PI --> PIA
    OC --> OCA

    STOP --> CORE
    PIA --> CORE
    OCA --> CORE
    CLI --> CORE

    CORE --> LOCK
    CORE --> RECOVER
    CORE --> STAGE
    STAGE -. "atomic rename" .-> STATE
```

### Design Invariants

- **Zero runtime dependencies**: All adapters and CLIs use only standard Node.js built-ins (`node:fs`, `node:crypto`, `node:path`, `node:url`) and run identically under **Bun** and **Node 22+**.
- **Explicit-only activation**: Loops never start implicitly (`agents/openai.yaml` sets `allow_implicit_invocation: false`).
- **Workspace-scoped state**: State files live at `<cwd>/.ralph/<run-id>.json`, where `<cwd>` is the harness's absolute working directory. Keep `.ralph/` private and excluded from commits.
- **No symlink traversal**: `.ralph`, `<run-id>.json`, and `<run-id>.json.lock/owner` are verified with `lstatSync` to reject symlinks and non-regular files.

---

## 2. State File Format (`.ralph/<run-id>.json`)

### Path & Permissions

| Artifact | Path Pattern | Required Type | POSIX Mode |
| --- | --- | --- | --- |
| State directory | `<cwd>/.ralph` | Real directory (no symlink) | `0o700` |
| Run state file | `.ralph/<id>.json` where `<id>` matches `^[a-f0-9]{32}$` | Regular file (no symlink) | `0o600` |
| Atomic staging file | `.ralph/<id>.json.<uuid>` | Temporary regular file | `0o600` |
| Per-run lock directory | `.ralph/<id>.json.lock` | Real directory | `0o700` |
| Lock ownership token | `.ralph/<id>.json.lock/owner` | Regular file | `0o600` |
| Stale-recovery coordinator | `.ralph/<id>.json.lock.recover` | Temporary real directory | `0o700` |

### JSON Schema

```json
{
  "prompt": "Fix the flaky checkout test and verify bun test passes cleanly.",
  "iteration": 1,
  "limit": 5,
  "status": "active",
  "completionPromise": "CHECKOUT TEST PASSES",
  "owner": "claude:session-uuid",
  "boundAtStart": true
}
```

| Field | Type | Required | Constraints & Semantics |
| --- | --- | --- | --- |
| `prompt` | `string` | Yes | Non-empty after trimming (`prompt.trim().length > 0`). Replayed verbatim on each continuation pass. |
| `iteration` | `integer` | Yes | Safe integer `>= 1` (`Number.isSafeInteger`). Represents the current pass number. |
| `limit` | `integer` | Yes | Safe integer `>= 0`. `0` means unlimited. When non-zero, `limit >= iteration` must hold. |
| `status` | `string` | Yes | Enum: `"active"`, `"done"`, `"blocked"`, `"cancelled"`, `"exhausted"`. |
| `completionPromise` | `string` | No | Non-empty single-line string without `<`, `>`, `\r`, or `\n`. Required to transition to `"done"`. |
| `owner` | `string` | No | Non-empty session identifier prefixed by harness (e.g. `"claude:<session_id>"`). Prevents cross-session hijacking. |
| `boundAtStart` | `boolean` | No | When `true`, requires non-empty `owner`. Enables marker-less continuation recovery from pass 1 onward. |

### Atomic Writes

Every state mutation writes JSON (`2`-space indent plus trailing newline) to a uniquely named staging file `<file>.<uuid>` with `{ flag: 'wx', mode: 0o600 }`, enforces `chmodSync(stage, 0o600)` regardless of process `umask`, and commits via `renameSync(stage, file)`. A `finally` block unlinks any leftover staging file on error.

---

## 3. Lifecycle State Machine

```mermaid
stateDiagram-v2
    [*] --> active : startRun / create .ralph/&lt;id&gt;.json

    active --> active : retry marker (or recovery)\nand iteration &lt; limit (or limit == 0)\n[iteration += 1]
    active --> done : completionPromise matched\nand result is done or absent
    active --> blocked : blocked marker
    active --> exhausted : retry / recovery\nand iteration == limit\n(or MAX_SAFE_INTEGER)
    active --> cancelled : cancelRun

    cancelled --> active : resumeRun\n(rebind or clear owner)
    blocked --> active : resumeRun\n(rebind or clear owner)
    exhausted --> active : resumeRun with\nlimit == 0 or limit &gt; iteration
    done --> active : resumeRun\n(explicit restart from saved pass)
```

### Terminal States

Once a run enters `done`, `blocked`, `cancelled`, or `exhausted`, `nextPrompt` **never** replays or mutates it. Only an explicit `resumeRun` transitions a non-active run back to `active`.

### Exhausted Resume Rule

When a run hits `iteration === limit` and transitions to `exhausted`, `iteration` is preserved (not incremented). Resuming an `exhausted` run **requires** raising the cap (`limit === 0` for unlimited or `limit > state.iteration`). Resuming with the same exhausted cap is rejected with `reason: "limit_exhausted"`.

---

## 4. Turn Lifecycle & Continuation Protocol

```mermaid
sequenceDiagram
    participant User
    participant Harness
    participant Adapter
    participant Core as core.mjs
    participant Disk as .ralph/&lt;id&gt;.json

    User->>Harness: /ralph-loop-glue "Task..." --max-iterations 3
    Harness->>Adapter: Prompt hook (session_id, prompt)
    Adapter->>Core: sessionContext(prompt, "<harness>:<session_id>")
    Core-->>Adapter: Session owner instruction (when prompt mentions ralph-loop-glue)
    Adapter-->>Harness: Inject additionalContext / hidden message
    Harness->>Disk: Create state (owner, boundAtStart: true, iteration: 1)

    Note over Harness: Assistant executes pass 1
    Harness->>Adapter: Stop / AfterAgent / agent_settled / execution.succeeded
    Adapter->>Core: nextPrompt({ cwd, session, message, continuing })
    Core->>Disk: Acquire .lock, read & validate state
    alt Active & continues
        Core->>Disk: iteration += 1, atomic write (0o600), release .lock
        Core-->>Adapter: Replay prompt for pass 2
        Adapter-->>Harness: Block/deny stop or queue next user message
    else Done / Blocked / Exhausted
        Core->>Disk: Set terminal status, atomic write (0o600), release .lock
        Core-->>Adapter: undefined (let turn finish)
    end
```

---

## 5. Pass Marker & Completion Promise Rules

### Pass Marker Grammar

The assistant ends each pass report with a standalone final line (trailing whitespace and `\r\n` endings are tolerated):

```text
[ralph:<32-lowercase-hex-id>:<positive-integer-iteration>:<retry|done|blocked>]
```

Regular expression:

```js
/^\[ralph:([a-f0-9]{32}):([1-9]\d*):(retry|done|blocked)\]$/
```

Rules:
- The marker **must** appear on the last non-empty line of the assistant message; markers quoted earlier in prose are ignored.
- The `<iteration>` in the marker must exactly equal `state.iteration` on disk. Stale or future pass numbers are rejected (returning `undefined`).
- A nonexistent or symlinked run ID in a marker is ignored before any lock directory is created.

### Completion Promise Matching & Precedence

- Completion promises are matched inside `<promise>...</promise>` tags using normalized whitespace:
  `text.trim().replace(/\s+/g, ' ')` applied to **both** the stored `completionPromise` and the extracted tag content.
- Only the **last** `<promise>...</promise>` tag in the message is evaluated as the assistant's completion claim, preventing earlier prose quotes from masking or falsely triggering completion.
- Precedence rules:
  1. An explicit `retry` or `blocked` marker **always overrides** a `<promise>` tag.
  2. A `<promise>` tag can only mark a run `done` when `completionPromise` is configured, the normalized last tag matches, and the marker result is `done` or absent.
  3. A `done` marker **without** a configured `completionPromise` (or with a non-matching promise) does **not** terminate the loop — the loop continues to the next pass (or `exhausted` at the limit).

### Marker-Less Recovery & Multi-Run Disambiguation

When the assistant omits the pass marker:
- `findActiveRun(directory, session, continuing)` scans `.ralph/*.json` for regular files with `status === "active"`, `owner === session`, and `(continuing === true || boundAtStart === true)`.
- Implicit continuation succeeds **only if exactly one** active run matches. If zero or multiple active runs match the session, `nextPrompt` returns `undefined` rather than guessing.
- Explicit markers (`[ralph:<id>:<n>:<result>]`) always target the named run unambiguously, even when multiple runs are active in the same directory.

---

## 6. Per-Run Locking & Stale Recovery

Mutations (`startRun`, `resumeRun`, `cancelRun`, `nextPrompt`, and terminal run deletion in `pruneStaleArtifacts`) coordinate via a per-run lock directory `<file>.lock`:

1. **Pre-check**: Existing-run operations (`nextPrompt`, `cancelRun`, `resumeRun`) verify `lstatSync(file)?.isFile()` before attempting lock acquisition so nonexistent or symlinked IDs never create spurious `.lock` directories.
2. **Acquisition**:
   - `mkdirSync(lock, { mode: 0o700 })` atomically claims the lock directory, then writes a unique UUID token into `<lock>/owner` (`0o600`, `wx`).
   - On `EEXIST`, if the lock disappeared between `mkdirSync` and `lstatSync`, acquisition retries `claim()` once immediately.
   - Contended callers retry up to **5 attempts** with a **50 ms** pause (`Atomics.wait`).
   - If `nextPrompt` cannot acquire the lock after retries, it returns a non-destructive retry prompt (`Ralph state is currently locked for run <id>; pause briefly and retry.`) instead of silently dropping the loop.
3. **Serialized Stale-Lock Recovery (> 60 s)**:
   - If `<lock>` is older than `60_000 ms`, a contender creates `<lock>.recover` (`0o700`) to serialize recovery.
   - If `<lock>.recover` already exists and is fresh (`<= 60_000 ms`), other contenders back off without touching `<lock>`.
   - If `<lock>.recover` itself is stale (`> 60_000 ms`), a contender removes and recreates it.
   - Inside `<lock>.recover`, the winner re-checks `<lock>`'s age, removes `<lock>` only if still stale, claims a fresh `<lock>` with its own UUID token, and removes `<lock>.recover` in `finally`.
4. **Ownership-Safe Release**:
   - `releaseLock(lock, token)` verifies `<lock>/owner` is a regular file (not a symlink) whose content matches `token` before removing `<lock>`, preventing a slow or stalled process from deleting a newer holder's lock.
5. **Artifact Pruning**:
   - `pruneStaleArtifacts(cwd, options)` cleans up stale `.lock` / `.lock.recover` directories (skipping `.lock` when a fresh `.lock.recover` is active), orphaned `<id>.json.<uuid>` staging files, and optionally old terminal run files (`done`, `blocked`, `cancelled`, `exhausted`) without ever removing `active` runs or following symlinks.

---

## 7. Cross-Session & Cross-Harness Rebinding

Session owners use the `<harness>:<session_id>` namespace (`claude:`, `codex:`, `gemini:`, `pi:`, `opencode:`).

- **Initial start with adapter owner**: Set `owner: "<harness>:<session_id>"` and `boundAtStart: true`.
- **Initial start without owner (manual / inline)**: Omit `owner` and `boundAtStart`; the first valid pass marker binds `owner` to that session.
- **Explicit resume with supplied owner**: Replace `owner` with the new `<harness>:<session_id>`, set `boundAtStart: true`, and set `status: "active"`. The previous session is immediately rejected.
- **Explicit resume without supplied owner**: Remove **both** `owner` and `boundAtStart` and set `status: "active"`; the next valid pass marker binds the new session.
- **Preserved fields**: Resume always preserves `prompt`, `iteration`, and `completionPromise`.

---

## 8. Harness Adapter Contracts

| Harness | Config Path (Env Override) | Prompt Hook | Finish Hook | Message Field | Replay Mechanism |
| --- | --- | --- | --- | --- | --- |
| **Claude Code** | `~/.claude/settings.json` (`CLAUDE_CONFIG_DIR`) | `UserPromptSubmit` | `Stop` | `last_assistant_message` | stdout `{"decision":"block","reason":"..."}` |
| **Codex** | `~/.codex/hooks.json` (`CODEX_HOME`) | `UserPromptSubmit` | `Stop` | `last_assistant_message` | stdout `{"decision":"block","reason":"..."}` |
| **Gemini CLI** | `~/.gemini/settings.json` + `commands/ralph-loop-glue.toml` | `BeforeAgent` | `AfterAgent` | `prompt_response` | stdout `{"decision":"deny","reason":"..."}` |
| **Pi** | `~/.pi/agent/extensions/ralph-loop-glue.ts` (`PI_CODING_AGENT_DIR`) | `before_agent_start` | `agent_settled` | `event.messages[-1]` / `sessionManager.getBranch()` | `pi.sendUserMessage(prompt)` |
| **OpenCode 2** | `~/.config/opencode/{commands,plugins}` (`OPENCODE_CONFIG_DIR` / `XDG_CONFIG_HOME`) | `session.hook('prompt')` | `session.execution.succeeded` | `ctx.session.context({ sessionID })` | `ctx.session.prompt({ sessionID, text, delivery: 'queue' })` |

---

## 9. Programmatic API & State CLI

### `adapters/core.mjs` Exports

| Export | Signature | Purpose |
| --- | --- | --- |
| `nextPrompt` | `({ cwd, session, message, continuing? }) => string \| undefined` | Advance active loop state on turn finish and return next prompt (if active). |
| `sessionContext` | `(prompt, session) => string \| undefined` | Return session-owner context injection when a prompt mentions `ralph-loop-glue`. |
| `startRun` | `(cwd, { prompt, limit?, completionPromise?, owner?, boundAtStart?, runId? }) => result` | Atomically create a new validated run in `.ralph/<id>.json` (`0o600`). |
| `resumeRun` | `(cwd, runId, { owner?, limit? }) => result` | Atomically resume and rebind an existing run with limit-exhaustion validation. |
| `cancelRun` | `(cwd, runId?) => result` | Cancel a named run or the sole active run (returning `ambiguous` if multiple exist). |
| `getRun` | `(cwd, runId) => Run \| undefined` | Read a single run by ID, skipping symlinks and malformed JSON. |
| `listRuns` | `(cwd, { status? }) => Run[]` | List runs sorted by ID with optional status filter. |
| `listActiveRuns` | `(cwd) => Run[]` | Shorthand for `listRuns(cwd, { status: 'active' })`. |
| `pruneStaleArtifacts` | `(cwd, { maxAgeMs?, pruneTerminalOlderThanMs?, dryRun?, now? }) => summary` | Remove stale locks, orphaned staging files, and optionally old terminal runs. |
| `parseRalphArgs` | `(input: string \| string[]) => parsed` | Parse and validate skill/CLI options (`--max-iterations`, `--completion-promise`, subcommands). |
| `validateState` | `(state) => { valid, errors }` | Validate a state object against all schema invariants. |
| `generateRunId` | `() => string` | Generate a cryptographically random 32-char lowercase hex run ID. |

### `adapters/state.mjs` CLI

Run with either `bun` or `node`:

```sh
# Start a new loop
bun skills/ralph-loop-glue/adapters/state.mjs start "Fix flaky test" --max-iterations 5 --completion-promise "ALL GREEN" --owner "claude:sess-1"

# Inspect active runs or a specific run
bun skills/ralph-loop-glue/adapters/state.mjs list --all --json
bun skills/ralph-loop-glue/adapters/state.mjs status <run-id>

# Resume across sessions (raising an exhausted limit if needed)
bun skills/ralph-loop-glue/adapters/state.mjs resume <run-id> --owner "codex:sess-2" --max-iterations 10

# Cancel sole active run or a named run
bun skills/ralph-loop-glue/adapters/state.mjs cancel [run-id]

# Clean up stale locks, orphaned staging files, and old terminal state
bun skills/ralph-loop-glue/adapters/state.mjs prune --dry-run
bun skills/ralph-loop-glue/adapters/state.mjs prune --prune-terminal-ms 86400000
```
