# Release and Versioning Checklist

Use this checklist when cutting a release of Ralph Loop Glue. For the broader go-live governance gates and GitHub branch-rule setup, see [RELEASING.md](RELEASING.md) and [ROADMAP.md](ROADMAP.md).

## 1. Pre-release checks

- [ ] Confirm you are on `main` with a clean working tree and up to date with `origin/main`:
  ```sh
  git switch main
  git pull --ff-only origin main
  git status --short
  ```
- [ ] Run both test suites and confirm **0 failures**:
  ```sh
  bun test
  node --test
  ```
- [ ] Confirm CI checks (`Bun Test` and `Node Test`) are green on the target `main` commit.

## 2. Versioning & tagging

- [ ] Choose the next [Semantic Versioning](https://semver.org/) tag using the `vX.Y.Z` convention (`vMAJOR.MINOR.PATCH`).
- [ ] Draft a concise release notes summary covering user-facing changes, caveats, and verification status.
- [ ] Create and push an annotated tag on the verified `main` commit:
  ```sh
  git tag -a vX.Y.Z -m "Release vX.Y.Z"
  git push origin vX.Y.Z
  ```
- [ ] Draft and publish the GitHub Release for `vX.Y.Z` with the prepared release notes.

## 3. Skills CLI install verification

Test both project-scoped and global-scoped installations in disposable directories so local harness configs are not modified:

- [ ] **Project install** (`.agents/skills/ralph-loop-glue` inside a fresh temp project directory):
  ```sh
  npx skills add andrew-bierman/ralph-loop-glue --skill ralph-loop-glue -a claude-code codex opencode pi gemini-cli
  ```
  - Run dry-run preview:
    ```sh
    bun .agents/skills/ralph-loop-glue/adapters/setup.mjs --dry-run
    ```
  - Run `setup.mjs` twice against isolated harness config dirs and confirm the second run is idempotent (`current <path>`, no duplicate hook entries or extra backups):
    ```sh
    bun .agents/skills/ralph-loop-glue/adapters/setup.mjs
    bun .agents/skills/ralph-loop-glue/adapters/setup.mjs
    ```
- [ ] **Global install** (`~/.agents/skills/ralph-loop-glue` under a disposable `HOME`):
  ```sh
  npx skills add andrew-bierman/ralph-loop-glue --skill ralph-loop-glue --global -a claude-code codex opencode pi gemini-cli
  ```
  - Run dry-run preview and verify idempotent `setup.mjs` runs:
    ```sh
    bun ~/.agents/skills/ralph-loop-glue/adapters/setup.mjs --dry-run
    bun ~/.agents/skills/ralph-loop-glue/adapters/setup.mjs
    bun ~/.agents/skills/ralph-loop-glue/adapters/setup.mjs
    ```

## 4. Post-release sanity checks

- [ ] Verify the published GitHub Release and tag `vX.Y.Z` resolve to the expected `main` commit SHA.
- [ ] Run a clean Skills CLI install in a fresh directory against the published release/default branch and confirm `setup.mjs --dry-run` exits `0` with expected targets.
