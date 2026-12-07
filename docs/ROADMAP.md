# 🗺️ Ralph Loop Glue Go-Live Roadmap

## 📍 Current Baseline (Audit Summary)

The launch audit ran at **2026-12-07 07:30:09 UTC** against fetched `origin/main` at `02b9a7d015e8e07a4fa479ff07fee271c0009896`. Bun 1.4.6 and Node v26.12.0 each passed nine tests at that revision. The audit found zero open PRs, issues, or milestones, and GitHub reported zero workflows, check runs, or effective rules for `main`. The roadmap worker refreshed open PRs, workflow definitions, and effective rules and got the same empty results. [Audited tree](https://github.com/andrew-bierman/ralph-loop-glue/tree/02b9a7d015e8e07a4fa479ff07fee271c0009896) · [Actions](https://github.com/andrew-bierman/ralph-loop-glue/actions) · [Pull requests](https://github.com/andrew-bierman/ralph-loop-glue/pulls)

Go-live is pending. The intake named **8 a.m. Mountain Time** with the date still open. The go-live decision uses the release evidence in [RELEASING.md](RELEASING.md).

## 🚀 Launch-Blocking Areas

The queue readback verified four existing P1 beads with the `gasgrid-auto` label and the prerequisites below. All four scopes were already queued, so reconciliation created zero new beads against the requested minimum of three.

| Order | Priority | Launch blocker | Bead | Queue prerequisites |
| --- | --- | --- | --- | --- |
| 1 | P1 | [Dual-runtime CI](#launch-dual-runtime-ci) | `rlg-csfk` | None |
| 2 | P1 | [Adapter and state hardening](#launch-adapter-state) | `rlg-kov7` | `rlg-csfk` |
| 3 | P1 | [Live continuation](#launch-live-continuation) | `rlg-hei8` | `rlg-csfk`, `rlg-kov7` |
| 4 | P1 | [Skills CLI install and release](#launch-skills-install-release) | `rlg-zoax` | `rlg-csfk` for packaging preparation |

<a name="launch-dual-runtime-ci"></a>
<a name="1-automated-ci-bun-test-and-node---test"></a>

### Dual-runtime CI

Contributor guidance landed with both local test commands. The baseline had no CI workflow or enforced check names. [Contributor guidance PR](https://github.com/andrew-bierman/ralph-loop-glue/pull/3) · [Baseline commit](https://github.com/andrew-bierman/ralph-loop-glue/commit/02b9a7d015e8e07a4fa479ff07fee271c0009896)

**Exit criterion.** The CI worker records successful named Bun and Node checks on the bootstrap PR head and its merged `main` SHA. The run operator lands the bootstrap before the roadmap merge. Andrew or a delegated administrator verifies the applicable rule requires both checks and confirms a missing or failing required check blocks merge. The run operator then records both green checks on the current roadmap PR head.

<a name="launch-adapter-state"></a>
<a name="4-adapter--state-edge-case-hardening"></a>

### Adapter and state hardening

Persisted cancel and resume, first-pass owner binding, atomic state replacement with owner-only permissions, and missing-marker recovery are in the audited revision. The suite exercises stale markers, owner mismatch, cancellation, and an active stop event recovering when a pass marker is missing. [Cancel and resume](https://github.com/andrew-bierman/ralph-loop-glue/commit/37311c9c8e291a237841f295e20ab770b10cf004) · [First-pass binding](https://github.com/andrew-bierman/ralph-loop-glue/commit/a3bf471fe82330606cdadf32c7cb2001de7ac2b4) · [Audited contract tests](https://github.com/andrew-bierman/ralph-loop-glue/blob/02b9a7d015e8e07a4fa479ff07fee271c0009896/tests/loop.test.mjs)

**Exit criterion.** The adapter worker reproduces and covers confirmed gaps in malformed or partial state, interrupted locks, owner-only writes, and multiple active runs with cancel and resume. Fixtures demonstrate that stale or ambiguous input cannot resume the wrong run. Record the regressions, both local suite results, required PR checks, and merged SHA.

<a name="launch-live-continuation"></a>
<a name="2-live-harness-continuation-verification"></a>

### Live continuation

Contract tests simulate inputs from Claude Code, Codex, Gemini CLI, Pi, and OpenCode. The audit detected Claude Code 2.1.337, Codex 0.174.0, OpenCode 2.1.2, and Pi 1.8.0. Gemini CLI was unavailable on PATH, and live runs remain pending across the matrix. [Audited adapter sources](https://github.com/andrew-bierman/ralph-loop-glue/tree/02b9a7d015e8e07a4fa479ff07fee271c0009896/skills/ralph-loop-glue/adapters)

**Exit criterion.** The harness worker records versioned, disposable sessions in Claude Code, direct Codex, native Codex inside Omnigent, OpenCode 2, Pi, and Gemini CLI. Each session proves start and first-pass ownership, same-session retry, iteration cap, completion promise, cancel, and resume. Attach the tested SHA and both suite results, and assign any unresolved matrix cells, including the Gemini environment or hook approvals, before release approval.

<a name="launch-skills-install-release"></a>
<a name="3-release-packaging-and-install-readiness"></a>

### Skills CLI install and release

The distribution channel is the public GitHub repository through Skills CLI. A clean project install using Skills CLI 1.10.1 locked the audited revision for all five agent targets. An earlier run verified global installation and full setup idempotency at the same revision. The audit reproduced a five-target setup dry run and a targeted Codex and Pi setup that preserved existing settings and produced identical files on repeat. The release inventory was empty. [Install instructions](../README.md#-install-and-set-up) · [Setup source](../skills/ralph-loop-glue/adapters/setup.mjs) · [Tags](https://github.com/andrew-bierman/ralph-loop-glue/tags) · [Releases](https://github.com/andrew-bierman/ralph-loop-glue/releases)

**Exit criterion.** After CI is available, the packaging worker verifies clean project and global installs, dry run, target selection, configuration preservation, and idempotency on the candidate. Release authorization also depends on adapter and live continuation evidence, green checks, and the roadmap merge. Record the approved source SHA, release notes, rollback SHA, and independently verified installs from the released payload. Andrew owns the release decision. [Release checklist](RELEASING.md)

## 📋 Execution & Delivery Rules

The build-basic publisher opens or updates the roadmap PR from the verified topic branch. The run operator records its URL and current head, waits for the required Bun and Node checks, and merges after those checks pass. After merge, the operator verifies the merge SHA is on freshly fetched `origin/main`, reruns both suites in a clean worktree at that SHA, and links the merged PR on source bead `rlg-vvtw`. Keep `.ralph/` state and credentials private. [Contributor guidance](../AGENTS.md) · [Release gates and evidence](RELEASING.md)
