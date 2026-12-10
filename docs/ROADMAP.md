# 🗺️ Ralph Loop Glue Go-Live Roadmap

## 📍 Current Baseline (Audit Summary)

The launch audit fetched `origin/main` at `ff224e7b6cc19431da7211fd2968495f86cbb3a0` on **2026-12-10 at 09:01:56 UTC**. Both named CI jobs passed on that commit. The audit found zero open GitHub issues, milestones, or PRs, zero tags or releases, and no effective status check requirement for `main`. The repository’s CI workflow and release checklists are tracked. The rig holds the approved plan and audit separately. [Audited tree](https://github.com/andrew-bierman/ralph-loop-glue/tree/ff224e7b6cc19431da7211fd2968495f86cbb3a0) · [Bun Test](https://github.com/andrew-bierman/ralph-loop-glue/actions/runs/48456687162/job/148846446919) · [Node Test](https://github.com/andrew-bierman/ralph-loop-glue/actions/runs/48456687162/job/148846446521) · [Branch rules](https://github.com/andrew-bierman/ralph-loop-glue/rules)

Go-live is pending. The intake named **8 a.m. Mountain Time** with the date still open. The go-live decision uses the release evidence in [RELEASING.md](RELEASING.md) and [RELEASE.md](RELEASE.md).

## 🚀 Launch-Blocking Areas

The next work follows the existing launch queue. All four areas have open owners. The audit found **0 distinct unowned gaps against the requested 3–6**, a shortfall of three against the minimum. The CI bead still owns enforcement even though its automated dispatch retries are exhausted. Its open dependency blocks the next three beads. Packaging preparation can proceed alongside adapter work once CI is resolved.

| Order | Priority | Launch blocker | Existing owner | Queue prerequisites |
| --- | --- | --- | --- | --- |
| 1 | P1 | [Dual-runtime CI](#launch-dual-runtime-ci) | `rlg-csfk` | None |
| 2 | P1 | [Adapter and state hardening](#launch-adapter-state) | `rlg-kov7` | `rlg-csfk` |
| 3 | P1 | [Live continuation](#launch-live-continuation) | `rlg-hei8` | `rlg-csfk`, `rlg-kov7` |
| Parallel after 1 | P1 | [Skills CLI install and release](#launch-skills-install-release) | `rlg-zoax` | `rlg-csfk` for preparation. Adapter and live proof also gate release approval. |

<a name="launch-dual-runtime-ci"></a>
<a name="1-automated-ci-bun-test-and-node---test"></a>

### Dual-runtime CI

PR #7 added CI for PRs to `main` and pushes to `main`. Both jobs passed on the bootstrap PR head and the merged revision. GitHub returned an empty effective rules list and reported `main` as unprotected. [Bootstrap PR](https://github.com/andrew-bierman/ralph-loop-glue/pull/7) · [Bootstrap PR head run](https://github.com/andrew-bierman/ralph-loop-glue/actions/runs/48282365512) · [Bootstrap main run](https://github.com/andrew-bierman/ralph-loop-glue/actions/runs/48415548188)

**Exit criterion.** Andrew or a delegated administrator records the active rule requiring `Bun Test` and `Node Test` on `main` and proof that a missing or failing required check blocks merge. Attach the rule, enforcement proof, and named bootstrap check links to `rlg-csfk`. Record both successful checks on the current roadmap PR head before its authorized merge.

<a name="launch-adapter-state"></a>
<a name="4-adapter--state-edge-case-hardening"></a>

### Adapter and state hardening

The audited contract suite covers session binding, stale pass markers, cancel, iteration exhaustion, and missing-marker recovery. `rlg-kov7` still owns verification of malformed or partial state, interrupted locks, owner-only writes, and cancellation or resumption when multiple runs are active. [Audited contract tests](https://github.com/andrew-bierman/ralph-loop-glue/blob/ff224e7b6cc19431da7211fd2968495f86cbb3a0/tests/loop.test.mjs)

**Exit criterion.** Record isolated checks for each case, including evidence that ambiguous inputs cannot continue the wrong run. Add focused regressions for reproduced defects and record both local suite results, both named checks on any fix PR head, and both suites on the merged SHA.

<a name="launch-live-continuation"></a>
<a name="2-live-harness-continuation-verification"></a>

### Live continuation

PR #6 recorded six passing Claude Code scenarios on December 7. Direct Codex lacks a successful CLI run and native Codex inside Omnigent lacks an interactive Omnigent run. OpenCode 2 and Pi lacked an available provider in the recorded sessions. Gemini CLI was unavailable in that worker environment. These are the blockers from the last recorded runs. `rlg-hei8` owns all remaining live proof. [Live verification PR](https://github.com/andrew-bierman/ralph-loop-glue/pull/6) · [Smoke procedure and matrix](live-verification.md)

**Exit criterion.** At the candidate SHA, record each harness version and disposable-session evidence for start and owner binding, same-session retry, iteration cap, completion promise, cancel, and resume. Record direct Codex and Omnigent separately, including Omnigent’s config location and hook approval. Attach both local suite results and track the owner and resolution for any remaining blocked matrix cell before approval.

<a name="launch-skills-install-release"></a>
<a name="3-release-packaging-and-install-readiness"></a>

### Skills CLI install and release

PR #8 added asset and setup tests and the release checklist. Its two CI jobs passed on the PR head and on the audited merge SHA. Earlier Skills CLI 1.10.1 install receipts cover a prior revision. The approved candidate, rollback source, and released payload still need their own evidence under `rlg-zoax`. [Packaging PR](https://github.com/andrew-bierman/ralph-loop-glue/pull/8) · [Packaging PR head run](https://github.com/andrew-bierman/ralph-loop-glue/actions/runs/48452454099) · [Tags](https://github.com/andrew-bierman/ralph-loop-glue/tags) · [Releases](https://github.com/andrew-bierman/ralph-loop-glue/releases)

**Exit criterion.** Record the exact candidate SHA and Skills CLI version. Prove clean project and global installs for all five agent targets, dry-run behavior, targeted setup, preservation of existing settings, and idempotency. After Andrew approves release, record the immutable source, release notes, and rollback SHA. Verify fresh project and global installs against the exact released payload. [Go-live release gates](RELEASING.md) · [Tagging and release checklist](RELEASE.md)

## 📋 Execution & Delivery Rules

Record this refresh’s delivery evidence on `rlg-k2dgv`. The build-basic publisher opens or updates the roadmap PR from the tested topic branch. The authorized run operator records the canonical PR URL, the verified PR head SHA, and links to the successful `Bun Test` and `Node Test` checks for that head. After the authorized merge, the operator verifies the merge SHA on freshly fetched `origin/main`, reruns both suites at that SHA in an isolated worktree, and records the merge SHA and both results on the same request. The queue operator reconciles the approved manifest against the landed roadmap and existing owners and records the final queue readback, qualifying bead count, and any shortfall there. Keep `.ralph/` state, credentials, and rig artifacts out of the source commit. [Contributor guidance](../AGENTS.md) · [Release evidence](RELEASING.md)
