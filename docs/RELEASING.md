# Releasing Ralph Loop Glue

Ralph Loop Glue is distributed from [the public GitHub repository](https://github.com/andrew-bierman/ralph-loop-glue) through Skills CLI. Follow the [go-live roadmap](ROADMAP.md) for the CI, adapter, live continuation, and packaging gates. The December 7 audit found no Apple app or TestFlight delivery surface. The account-bound actions for this release are GitHub branch-rule administration and release approval or publication.

## Verify the candidate

1. Record the approved candidate SHA and test it in a clean, isolated worktree. Run both suites before publication and again on the fetched merged revision. Keep the test fixtures on SSD scratch.

   ```sh
   mkdir -p "$HOME/.cache/ralph-loop-glue/tmp"
   export TMPDIR="$HOME/.cache/ralph-loop-glue/tmp"
   git rev-parse HEAD
   bun test
   node --test
   ```

2. Record the CI bootstrap PR and its required checks emitted by `.github/workflows/ci.yml` (`Bun Test` from job `bun-test`, and `Node Test` from job `node-test`) on the PR head and merged `main`. For the roadmap PR, use `gh pr view <number> --json headRefOid,mergeStateStatus,statusCheckRollup` and `gh pr checks <number> --required`. Compare the check names (`Bun Test` and `Node Test`) against the effective rule and record their run links and exact head SHA. Repeat verification if the head changes, and rerun both local suites if the head or base changed since the previous proof. After merge, verify the merge SHA is on fetched `origin/main`, rerun both suites at that SHA, and add the merged PR link to source bead `rlg-vvtw`. [Actions](https://github.com/andrew-bierman/ralph-loop-glue/actions)
3. Link the closed adapter/state and live continuation gates with their tested SHA, regression and live session evidence, and any required check runs. Prepare the release notes, candidate and rollback SHAs, and project and global-install receipts under `rlg-zoax`. Include runtime, Skills CLI, and harness versions.

## Configure the branch rule

Andrew or a delegated GitHub repository administrator opens **Settings → Rules → Rulesets**, selects or creates an active branch ruleset targeting `main`, adds the two exact required status check names emitted by `.github/workflows/ci.yml`, and saves:

- `Bun Test` (job `bun-test`, running `bun test`)
- `Node Test` (job `node-test`, running `node --test`)

Confirm the effective rule includes both `Bun Test` and `Node Test`, and that a PR with a missing or failing required check is blocked. Attach the rule and verification evidence (including run links from `rlg-csfk`) to the CI bead. [Repository settings](https://github.com/andrew-bierman/ralph-loop-glue/settings)

## Verify Skills CLI and setup

Use an empty project for the project install and a disposable home for the global install. Keep all harness configuration and smoke-test state under disposable paths.

```sh
npx skills add andrew-bierman/ralph-loop-glue --skill ralph-loop-glue -a claude-code codex opencode pi gemini-cli
```

Repeat with `--global` for the global install. Check that Skills CLI resolves the skill definition, state reference, and adapter assets for all five targets. Save the resolved Git revision and any lock entry. From the project install use `.agents/skills/ralph-loop-glue/adapters/setup.mjs`. From the global install use the corresponding path under the disposable home's `.agents/skills/`.

In the disposable shell, clear inherited harness configuration overrides before running setup.

```sh
unset CODEX_HOME PI_CODING_AGENT_DIR CLAUDE_CONFIG_DIR OPENCODE_CONFIG_DIR XDG_CONFIG_HOME
```

- Run setup with `--dry-run` for the same targets you plan to configure. Before applying setup, verify that every reported destination is inside the disposable scratch directory and that the seeded configuration is unchanged.
- Apply setup to a named subset such as `codex pi`. Confirm existing settings survive, only those targets change, and the installed hooks and extensions appear once.
- Run the same setup again and compare the resulting files with the previous run. Save the commands, output, and pass or fail result with the candidate SHA.

The default GitHub install resolves the repository's current default branch. To prove an exact release payload, check out the approved tag in a disposable directory, verify its SHA, and run the same Skills CLI tests using that checkout as the source. Record default-channel and tagged-payload results with their respective SHAs.

## Publish and collect evidence

Andrew approves the release after the roadmap lands with green checks and the candidate gates are satisfied. If the approved release uses a GitHub tag and release, Andrew or a delegated publisher signs in with repository release permission, opens **Releases → Draft a new release**, selects the approved tag and target commit, adds the prepared notes and rollback instructions, and selects **Publish release**. Verify the public release URL and tag target SHA. [GitHub Releases](https://github.com/andrew-bierman/ralph-loop-glue/releases)

From fresh project and global destinations, repeat the install and setup checks against the released payload. Attach the release URL, tag target SHA, install receipts, and rollout decision to `rlg-zoax`. For a rollback, identify the previously verified SHA in the incident and release notes, use that checkout as the Skills CLI source, and verify installation and setup there. Record any outstanding gate with its evidence and owner in the go-live handoff.
