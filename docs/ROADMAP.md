# 🗺️ Ralph Loop Glue Go-Live Roadmap

This roadmap defines the next go-live slice for `andrew-bierman/ralph-loop-glue` so maintainers and autonomous Gas City (`gasgrid-auto`) workers have a concrete, launch-blocking execution plan.

## 📍 Current Baseline (Audit Summary)

- **Repository layout**: `README.md`, `LICENSE`, `AGENTS.md` (added via PR `#3`), `docs/ROADMAP.md` (added via PR `#2`), `skills/ralph-loop-glue/SKILL.md`, `skills/ralph-loop-glue/references/state.md`, `skills/ralph-loop-glue/adapters/` (`core.mjs`, `setup.mjs`, `stop.mjs`, `pi.mjs`, `opencode/index.js`, `opencode-command.md`, `gemini-command.toml`), and `tests/loop.test.mjs`.
- **Unit & contract tests**: `tests/loop.test.mjs` passes 9/9 tests under both `bun test` and `node --test`, exercising state transitions, completion-promise matching, prompt-hook binding (`boundAtStart`), stop-chain recovery, and adapter contracts for Claude Code, Codex, Gemini CLI, Pi, and OpenCode 2.
- **CI & GitHub state**: No `.github/workflows/` CI workflow exists yet on `origin/main` (tracked by `rlg-9kk`). GitHub has 0 issues (`gh issue list --state all` is empty), 0 milestones, 3 merged PRs (`#1`, `#2`, `#3`), and 1 open PR (`#4`, `docs/go-live-roadmap-rlg-n2dd`, which overlaps `docs/ROADMAP.md` and `AGENTS.md` while also proposing `docs/RELEASING.md`; reconciled/superseded for roadmap alignment).
- **Harness readiness**: Skills CLI installation has been tested across Claude Code, Codex, OpenCode, Pi, and Gemini CLI, while automatic continuation still requires live end-to-end verification in each target harness (including native Codex inside Omnigent).
- **Resolved open questions**:
  - *CI workflow presence*: No `.github/workflows/` workflow is present on `origin/main`; adding it is the first launch-blocking item (`rlg-9kk`).
  - *Release channel*: Distribution uses `npx skills add andrew-bierman/ralph-loop-glue --skill ralph-loop-glue` paired with GitHub releases/tags (tracked in `rlg-15m`).

---

## 🚀 Launch-Blocking Areas

### 1. Automated CI (`bun test` and `node --test`) — `rlg-9kk`

**Tracking Bead**: `rlg-9kk` (`gasgrid-auto`, P1)
**Goal**: Ensure every push and pull request targeting `main` runs automated verification across both supported JavaScript runtimes before merge.

- **Scope**:
  - Add a GitHub Actions workflow under `.github/workflows/` running on `push` to `main` and `pull_request` targeting `main`.
  - Execute `bun test` and `node --test` against `tests/loop.test.mjs` so both Bun and Node.js adapter/state contracts are continuously gated.
  - Confirm branch protection / PR check status reporting works cleanly for automated and human PRs.
- **Exit Criteria**:
  - `.github/workflows/` CI workflow is merged to `main` via PR.
  - Both `bun test` and `node --test` pass in GitHub Actions with 0 failures.

### 2. Live Harness Continuation Verification — `rlg-5il`

**Tracking Bead**: `rlg-5il` (`gasgrid-auto`, P1)
**Goal**: Verify real-session automatic continuation end-to-end across every supported harness, closing the gap noted in `README.md`.

- **Target Harnesses**:
  - **Claude Code** (`hooks.UserPromptSubmit` + `hooks.Stop` via `adapters/stop.mjs claude`)
  - **Codex** (`~/.codex/hooks.json` via `adapters/stop.mjs codex`, including **native Codex inside Omnigent**)
  - **OpenCode 2** (`adapters/opencode` plugin + `adapters/opencode-command.md`)
  - **Pi** (`adapters/pi.mjs` extension on `agent_settled`)
  - **Gemini CLI** (`hooks.BeforeAgent` + `hooks.AfterAgent` via `adapters/stop.mjs gemini` + `adapters/gemini-command.toml`)
- **Scope**:
  - Define a repeatable smoke-test matrix and verification procedure covering loop start, pass-marker replay (`retry`), `--max-iterations`, `--completion-promise` (`done`), `cancel`, and `resume`.
  - Record verified harness versions, configuration caveats (such as hook approval prompts), and any observed continuation failures.
- **Exit Criteria**:
  - Live continuation verification matrix and smoke procedure are documented and executed for all 5 harnesses (including native Codex inside Omnigent).
  - Unit tests (`bun test` and `node --test`) continue to pass with 0 failures.

### 3. Release, Packaging, and Install Readiness — `rlg-15m`

**Tracking Bead**: `rlg-15m` (`gasgrid-auto`, P1)
**Goal**: Guarantee that a new user can install `ralph-loop-glue` via Skills CLI and configure harnesses reliably without manual repair.

- **Scope**:
  - Verify `npx skills add andrew-bierman/ralph-loop-glue --skill ralph-loop-glue -a claude-code codex opencode pi gemini-cli` (project and `--global` installs) resolves all skill, reference, and adapter assets, alongside GitHub releases/tags as the release channel.
  - Verify `skills/ralph-loop-glue/adapters/setup.mjs` `--dry-run`, targeted harness selection, and repeated idempotent runs (no duplicate hook entries, safe config merging).
  - Document a concise release and versioning checklist (pre-release checks, tag/release notes, and post-release install verification).
- **Exit Criteria**:
  - `setup.mjs` `--dry-run` and idempotency checks are covered by automated tests and/or verified scripts.
  - Release and install-verification checklist is documented and merged to `main`.

### 4. Adapter & State Edge-Case Hardening — `rlg-tu3`

**Tracking Bead**: `rlg-tu3` (`gasgrid-auto`, P1)
**Goal**: Harden `.ralph/<run-id>.json` state handling, session binding, and stop-chain recovery against real-world edge cases before broad rollout.

- **Scope**:
  - Audit and test `.ralph/<run-id>.json` edge cases: owner-only permissions, malformed/partial JSON recovery, concurrent or multiple active runs (`cancel` disambiguation vs. `cancel <run-id>`), and `resume` rebinding across sessions (`owner` / `boundAtStart`).
  - Harden hook binding (`UserPromptSubmit` / `BeforeAgent`) and `Stop` / `AfterAgent` stop-chain recovery when a pass marker is missing or an active run is `blocked` / `cancelled`.
  - Add regression tests in `tests/loop.test.mjs` for every hardened edge case.
- **Exit Criteria**:
  - All identified state/hook/recovery edge cases are handled in `skills/ralph-loop-glue/adapters/` with regression tests in `tests/loop.test.mjs`.
  - `bun test` and `node --test` pass with 0 failures on `main`.

---

## 📋 Execution & Delivery Rules

- All changes to `main` must land via pull request with passing `bun test` and `node --test` checks.
- Keep `.ralph/<run-id>.json` state files private and excluded from commits.
- Track each launch-blocking area as an independent `gasgrid-auto` bead with explicit acceptance criteria (tests pass, CI green on PR, PR merged to `main`, and release/deploy steps documented or completed).
