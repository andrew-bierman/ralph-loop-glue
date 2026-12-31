# Ralph state

Use the harness's working directory, even when the task concerns a different path. Generate a fresh 32-character lowercase hexadecimal ID with a local random generator. Store the state at `.ralph/<id>.json`. `.ralph` must be a real directory and `.ralph/<id>.json` must be a regular file; symlinks and malformed JSON files are ignored by the adapter. Write the file with owner-only permissions (`0o600`) and keep it out of commits; adapter updates preserve `0o600` via atomic staged writes. Use a default limit of 0, which means unlimited. `--max-iterations` accepts a nonnegative safe integer. Save an optional `--completion-promise` in the `completionPromise` field as a nonempty single-line string without angle brackets. A resume may raise the iteration limit and preserves the original prompt and promise.

```json
{
  "prompt": "Original task, constraints, and concrete acceptance checks",
  "iteration": 1,
  "limit": 0,
  "status": "active"
}
```

Follow the final report for each pass with a line in this format, substituting the actual ID, pass number, and result:

```text
[ralph:0123456789abcdef0123456789abcdef:1:retry]
```

The result is `retry`, `done`, or `blocked`. Only use `done` with a configured completion promise. Without a promise, continue with `retry` unless blocked. On retry the adapter increments the pass number and sends the original prompt again. Use its pass number for the next marker. If continuing manually, increment the pass number yourself before the next pass and record terminal status yourself.

If the adapter supplies a session owner at prompt submission, copy it to `owner` (a non-empty string) and set `boundAtStart` to `true` before making edits. The hook can then replay the task even without a pass marker, provided only one active run is bound to the session (implicit continuation never guesses when multiple active runs match). Without a supplied owner, the first valid marker binds the run to the session. For explicit resume in a different session, replace the state's `owner` with the newly supplied non-empty owner (which rejects the previous session and accepts the new one while preserving `prompt`, `iteration`, `limit`, and `completionPromise`), or remove both `owner` and `boundAtStart` if no owner was supplied so the next valid pass marker binds `owner`, and set `status` to `active`. Keep the original prompt and pass count. Ask for a new total limit if the existing limit is exhausted. A cancelled run requires explicit resume before it can continue.

## Locking and multi-run helpers

The adapter coordinates writes to `.ralph/<id>.json` using a `.ralph/<id>.json.lock` directory. Lock acquisition is serialized by an ownership token: the holder writes its token to `.lock/owner` (mode `0o600`), and only the holder whose token still matches may release the lock, so a contender never removes a lock a newer holder has taken over. A `.lock` directory older than 60 seconds is treated as stale and recovered. Recovery is serialized through a sibling `.lock.recover` directory: a contender that finds a stale `.lock` first claims `.lock.recover`, re-checks that the `.lock` is still stale, removes it, and claims the lock; a fresh `.recover` (or a fresh `.lock`) means another contender is mid-recovery, so acquisition waits instead of racing. `acquireLock` retries up to 5 attempts with a 50 ms delay between attempts when waiting (`nextPrompt` and `cancelRun` both wait), so a briefly contended lock usually resolves without the caller seeing a failure. If all attempts fail, `nextPrompt` returns a "currently locked" message asking for a brief pause and retry, and `cancelRun` returns `{ cancelled: false, reason: 'locked' }`. A stale `.lock` left by a crashed holder is recovered the same way by both `nextPrompt` and `cancelRun`.

`core.mjs` also exports `listActiveRuns(cwd)` (returning active runs sorted by `id`, skipping symlinks and malformed JSON) and `cancelRun(cwd, runId?)` (cancelling the named run, or cancelling the sole active run when `runId` is omitted and returning `{ cancelled: false, reason: 'ambiguous', activeIds }` if multiple runs are active).

## Completion-promise normalization

The stored `completionPromise` and the claim in the agent's final message are compared after whitespace normalization: both sides are trimmed and every run of whitespace (including tabs and newlines) collapses to a single space, so a promise stored as `"ALL  GREEN"` still matches a claim of `"ALL GREEN"`. Only the last `<promise>…</promise>` tag in the message counts — earlier tags may be quoted prose. A promise completes the run only when the final message carries a `done` marker (or no marker at all, for marker-less recovery); an explicit `retry` or `blocked` marker overrides the promise tag, so a quoted promise in prose never ends the loop early.
