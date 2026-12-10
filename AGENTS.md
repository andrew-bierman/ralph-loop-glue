# AGENTS.md

Guidance for contributors and autonomous agents working in `andrew-bierman/ralph-loop-glue`.

## Repository Layout & Conventions

- `skills/ralph-loop-glue/SKILL.md` — Core skill definition and loop protocol.
- `skills/ralph-loop-glue/references/state.md` — State schema and lifecycle rules for `.ralph/<run-id>.json`.
- `skills/ralph-loop-glue/adapters/` — Harness adapters and setup/stop scripts (`core.mjs`, `setup.mjs`, `stop.mjs`, `pi.mjs`, `opencode/`, `opencode-command.md`, `gemini-command.toml`).
- `tests/loop.test.mjs` — Unit and adapter contract test suite.
- `docs/ROADMAP.md` — Go-live roadmap and launch-blocking workstreams (`gasgrid-auto` tracking).
- Keep `.ralph/<run-id>.json` state files private and excluded from git commits (do not commit runtime state, `.beads/` scratch edits, or local `.gc/` / `plans/` artifacts).
- Do not modify `skills/ralph-loop-glue/` runtime behavior when working on documentation-only or planning tasks.
- Use Gitmoji prefixes for commit subjects and squash-merge PR titles (e.g., `📝 ...`, `✨ ...`, `🐛 ...`).

## Verification & Test Commands

Run the full test suite under **both** supported JavaScript runtimes before opening a PR and after merging to `main`:

```sh
mkdir -p "$HOME/.cache/ralph-loop-glue/tmp"
export TMPDIR="$HOME/.cache/ralph-loop-glue/tmp"
bun test && node --test
```

Both runtimes use the OS temporary directory for test fixtures. Set `TMPDIR` in every test shell, including post-merge verification. Record the SHA from `git rev-parse HEAD` alongside the results.

Both `bun test` and `node --test` execute `tests/loop.test.mjs` and must pass with 0 failures.

## PR-First Delivery Workflow

All changes to `main` must land through a pull request—never commit or push directly to `main`.

1. **Use an isolated worktree**: Fetch `origin/main` and create a dedicated worktree on a topic branch (avoid `/tmp`, which is tmpfs RAM; use `~/.cache/ralph-loop-glue/worktrees/<branch>`):
   ```sh
   git fetch origin main
   git worktree add -b <topic-branch> ~/.cache/ralph-loop-glue/worktrees/<topic-branch> origin/main
   ```
2. **Verify locally**: Run `bun test && node --test` inside the worktree.
3. **Open a PR & merge**: Push the topic branch, open a PR against `andrew-bierman/ralph-loop-glue` `main`, confirm checks pass, and squash-merge (`gh pr merge --squash --delete-branch`).
4. **Clean up**: Remove the temporary worktree after merge (`git worktree remove ...`).

## Compound Engineering Learnings (Go-Live Planning & Slicing Run)

Lessons captured from the `rlg-y6m` (`build-basic`) planning, roadmapping, and backlog-slicing run:

- **Separate worktree vs. rig root**: The Gas City rig root (`gc.work_dir`) holds runtime state (`.beads/`, `.gc/`, `plans/`). Always create a clean worktree from `origin/main` and verify `pwd -P` matches the worktree before reading, editing, testing, or committing.
- **Evidence-grounded slicing**: Inspect `README.md`, `skills/ralph-loop-glue/`, `tests/loop.test.mjs`, GitHub state (`gh issue list`, `gh pr list`), and rig beads (`gc bd list`) before authoring roadmaps or queuing new beads. Never close or delete unrelated open beads.
- **Explicit PR handling**: When workflow variables set `open_pr=false`, explicitly create, verify, and merge the PR via `gh pr create` and `gh pr merge --squash --delete-branch` when the item's acceptance criteria require landing on `main`.
- **Build-basic handoff**: When the workflow owns publication, hand off the verified topic branch and test results for its exact SHA. The publisher owns the PR. The run operator owns any authorized merge and verifies both named checks on the current head. GitHub can report zero workflows and zero required rules while the local suites pass. Check the Actions inventory and effective rules before treating CI as green.
- **Actionable `gasgrid-auto` beads**: Every queued launch-blocking bead should map 1-to-1 to a `docs/ROADMAP.md` area (`rlg-9kk`, `rlg-5il`, `rlg-15m`, `rlg-tu3`) and state explicit acceptance criteria (tests pass under `bun test` and `node --test`, CI green on PR, PR merged to `main`, and release/deploy steps documented or completed).
- **Schema-valid artifacts**: Item summaries (`gc.build.implementation-summary.v1`) must use mapping front matter, `beads/<id>` / `bead:<id>` upstream entries, `covered` coverage statuses, exact `##` headings, and pass `build-artifact-valid.sh` from the launcher rig root before closing the step bead.
- **Check `origin/main` vs. stale rig `HEAD`**: Always fetch and branch/worktree from `origin/main` rather than trusting the launcher rig's local `HEAD` or cached state, which can lag behind merged PRs (such as PR `#2` and PR `#3`).
- **Audit existing `gasgrid-auto` beads and open PRs before creating duplicates**: Inspect `gc bd list` / `gc bd show` for existing `gasgrid-auto` beads (`rlg-9kk`, `rlg-5il`, `rlg-15m`, `rlg-tu3`) and `gh pr list --state all` (such as open PR `#4`) before slicing new work or opening overlapping PRs.
- **Never use `/tmp` for worktrees or temp files**: `/tmp` is tmpfs RAM on these hosts and can cause `EDQUOT`; place ad-hoc worktrees under `~/.cache/ralph-loop-glue/worktrees/<topic-branch>` (or use the Gas City-provisioned `work_dir` worktree) and set `TMPDIR=~/.cache/<topic>/tmp` when needed.
- **Check enforcement separately from execution.** PR #7 recorded successful Bun and Node jobs on its head and merged SHA. The December 10 audit still found no applicable rule for `main`. Read both commit check runs and effective branch rules, then confirm ownership before slicing a new bead. `rlg-csfk` still owned enforcement after its dispatch attempts were exhausted. [Bootstrap run](https://github.com/andrew-bierman/ralph-loop-glue/actions/runs/48415548188) · [Audit findings](docs/ROADMAP.md#launch-dual-runtime-ci)
