import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import {
  cancelRun,
  generateRunId,
  getRun,
  listActiveRuns,
  listRuns,
  nextPrompt,
  parseRalphArgs,
  pruneStaleArtifacts,
  resumeRun,
  startRun,
  validateState,
} from '../skills/ralph-loop-glue/adapters/core.mjs'

const stateCli = fileURLToPath(new URL('../skills/ralph-loop-glue/adapters/state.mjs', import.meta.url))
const fixedId = '1234567890abcdef1234567890abcdef'

function makeWorkspace(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'ralph-lifecycle-'))
  t.after(() => rmSync(cwd, { force: true, recursive: true }))
  return cwd
}

test('generateRunId produces unique 32-char lowercase hex IDs', () => {
  const seen = new Set()
  for (let i = 0; i < 20; i++) {
    const id = generateRunId()
    assert.match(id, /^[a-f0-9]{32}$/)
    assert.equal(seen.has(id), false)
    seen.add(id)
  }
})

test('validateState checks all schema invariants and rejects invalid states', () => {
  assert.deepEqual(validateState({
    prompt: 'Fix tests',
    iteration: 1,
    limit: 3,
    status: 'active',
    owner: 'claude:one',
    boundAtStart: true,
    completionPromise: 'ALL GREEN',
  }), { valid: true, errors: [] })

  assert.equal(validateState(null).valid, false)
  assert.equal(validateState([]).valid, false)
  assert.equal(validateState({ prompt: '   ', iteration: 1, limit: 0, status: 'active' }).valid, false)
  assert.equal(validateState({ prompt: 'ok', iteration: 0, limit: 0, status: 'active' }).valid, false)
  assert.equal(validateState({ prompt: 'ok', iteration: 3, limit: 2, status: 'active' }).valid, false)
  assert.equal(validateState({ prompt: 'ok', iteration: 1, limit: -1, status: 'active' }).valid, false)
  assert.equal(validateState({ prompt: 'ok', iteration: 1, limit: 0, status: 'unknown' }).valid, false)
  assert.equal(validateState({ prompt: 'ok', iteration: 1, limit: 0, status: 'active', boundAtStart: true }).valid, false)
  assert.equal(validateState({ prompt: 'ok', iteration: 1, limit: 0, status: 'active', owner: '' }).valid, false)
  assert.equal(validateState({ prompt: 'ok', iteration: 1, limit: 0, status: 'active', completionPromise: 'BAD<TAG>' }).valid, false)
  assert.equal(validateState({ prompt: 'ok', iteration: 1, limit: 0, status: 'active', completionPromise: 'LINE1\nLINE2' }).valid, false)
})

test('parseRalphArgs parses start, resume, cancel, setup, help, and rejects invalid options', () => {
  assert.deepEqual(parseRalphArgs(['--help']), { ok: true, command: 'help' })
  assert.deepEqual(parseRalphArgs('-h --max-iterations nope'), { ok: true, command: 'help' })

  assert.deepEqual(
    parseRalphArgs('"Fix checkout test" --max-iterations 5 --completion-promise "TESTS PASS"'),
    { ok: true, command: 'start', prompt: 'Fix checkout test', limit: 5, completionPromise: 'TESTS PASS' },
  )
  assert.deepEqual(
    parseRalphArgs(['--max-iterations=0', '--', '--literal-flag', 'task']),
    { ok: true, command: 'start', prompt: '--literal-flag task', limit: 0 },
  )

  assert.deepEqual(parseRalphArgs(['cancel']), { ok: true, command: 'cancel', runId: undefined })
  assert.deepEqual(parseRalphArgs(['cancel', fixedId]), { ok: true, command: 'cancel', runId: fixedId })
  assert.equal(parseRalphArgs(['cancel', 'not-a-run-id']).ok, false)

  assert.deepEqual(
    parseRalphArgs(['resume', fixedId, '--max-iterations', '10']),
    { ok: true, command: 'resume', runId: fixedId, limit: 10 },
  )
  assert.equal(parseRalphArgs(['resume']).ok, false)
  assert.equal(parseRalphArgs(['resume', 'bad']).ok, false)

  assert.deepEqual(parseRalphArgs(['setup', 'codex', 'pi']), { ok: true, command: 'setup', targets: ['codex', 'pi'] })

  for (const bad of [
    '',
    '--max-iterations -1 Fix it',
    '--max-iterations 1.5 Fix it',
    '--max-iterations',
    '--completion-promise "" Fix it',
    '--completion-promise "<BAD>" Fix it',
    '--unknown-flag Fix it',
    '"unterminated quote',
  ]) {
    assert.equal(parseRalphArgs(bad).ok, false, `Expected failure for: ${bad}`)
  }
})

test('startRun creates 0o700 .ralph dir and 0o600 state file, prevents collisions, and rejects symlinks', (t) => {
  const cwd = makeWorkspace(t)
  const started = startRun(cwd, {
    prompt: 'Ship feature',
    limit: 4,
    completionPromise: 'SHIPPED',
    owner: 'claude:sess-1',
    runId: fixedId,
  })
  assert.equal(started.created, true)
  assert.equal(started.id, fixedId)
  assert.equal(statSync(join(cwd, '.ralph')).mode & 0o777, 0o700)
  assert.equal(statSync(started.file).mode & 0o777, 0o600)
  assert.deepEqual(started.state, {
    prompt: 'Ship feature',
    iteration: 1,
    limit: 4,
    status: 'active',
    completionPromise: 'SHIPPED',
    owner: 'claude:sess-1',
    boundAtStart: true,
  })

  // Duplicate runId is refused without clobbering existing state
  const dup = startRun(cwd, { prompt: 'Overwrite attempt', runId: fixedId })
  assert.deepEqual(dup, { created: false, reason: 'already_exists', id: fixedId })
  assert.equal(getRun(cwd, fixedId).prompt, 'Ship feature')

  // Validation errors
  assert.equal(startRun('relative/path', { prompt: 'x' }).reason, 'invalid_cwd')
  assert.equal(startRun(cwd, { prompt: '   ' }).reason, 'invalid_options')
  assert.equal(startRun(cwd, { prompt: 'ok', limit: -1 }).reason, 'invalid_options')
  assert.equal(startRun(cwd, { prompt: 'ok', boundAtStart: true }).reason, 'invalid_options')
  assert.equal(startRun(cwd, { prompt: 'ok', completionPromise: 'a<b>c' }).reason, 'invalid_options')

  // Symlinked .ralph directory is rejected
  const symCwd = makeWorkspace(t)
  const targetDir = join(symCwd, 'outside')
  mkdirSync(targetDir)
  symlinkSync(targetDir, join(symCwd, '.ralph'))
  assert.equal(startRun(symCwd, { prompt: 'Should fail' }).reason, 'invalid_directory')
  assert.deepEqual(readdirSync(targetDir), [])
})

test('nextPrompt and cancelRun do not create lock directories for nonexistent or symlinked runs', (t) => {
  const cwd = makeWorkspace(t)
  const ralphDir = join(cwd, '.ralph')
  mkdirSync(ralphDir)
  const missingId = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  const symlinkId = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
  const outside = join(cwd, 'outside.json')
  writeFileSync(outside, JSON.stringify({ prompt: 'Outside', iteration: 1, limit: 2, status: 'active' }))
  symlinkSync(outside, join(ralphDir, symlinkId + '.json'))

  assert.equal(nextPrompt({ cwd, session: 'claude:one', message: `[ralph:${missingId}:1:retry]` }), undefined)
  assert.equal(nextPrompt({ cwd, session: 'claude:one', message: `[ralph:${symlinkId}:1:retry]` }), undefined)
  assert.deepEqual(cancelRun(cwd, missingId), { cancelled: false, reason: 'not_found' })
  assert.deepEqual(cancelRun(cwd, symlinkId), { cancelled: false, reason: 'not_found' })

  assert.deepEqual(readdirSync(ralphDir), [symlinkId + '.json'])
})

test('non-object JSON state files (null, array, primitive) are safely ignored across all readers', (t) => {
  const cwd = makeWorkspace(t)
  const ralphDir = join(cwd, '.ralph')
  mkdirSync(ralphDir)

  for (const raw of ['null', '[]', '42', '"active"', 'true']) {
    const file = join(ralphDir, fixedId + '.json')
    writeFileSync(file, raw)
    assert.equal(getRun(cwd, fixedId), undefined)
    assert.deepEqual(listRuns(cwd), [])
    assert.deepEqual(listActiveRuns(cwd), [])
    assert.equal(nextPrompt({ cwd, session: 'claude:one', message: `[ralph:${fixedId}:1:retry]` }), undefined)
    assert.deepEqual(cancelRun(cwd, fixedId), { cancelled: false, reason: 'not_found' })
    assert.equal(resumeRun(cwd, fixedId).reason, 'not_found')
  }
})

test('resumeRun handles cancelled, exhausted, cross-session rebind, ownerless unbind, and stale locks', (t) => {
  const cwd = makeWorkspace(t)
  const started = startRun(cwd, {
    prompt: 'Refactor parser',
    limit: 2,
    completionPromise: 'PARSER GREEN',
    owner: 'claude:old',
    runId: fixedId,
  })
  assert.equal(started.created, true)

  // Advance to pass 2, then cancel
  assert.match(nextPrompt({ cwd, session: 'claude:old', message: `[ralph:${fixedId}:1:retry]` }), /pass 2 of 2/)
  assert.deepEqual(cancelRun(cwd, fixedId), { cancelled: true, id: fixedId })

  // Resume in a different session rebinds owner + boundAtStart and preserves prompt/iteration/limit/promise
  const resumed = resumeRun(cwd, fixedId, { owner: 'codex:new' })
  assert.equal(resumed.resumed, true)
  assert.deepEqual(resumed.state, {
    prompt: 'Refactor parser',
    iteration: 2,
    limit: 2,
    status: 'active',
    completionPromise: 'PARSER GREEN',
    owner: 'codex:new',
    boundAtStart: true,
  })
  assert.equal(statSync(started.file).mode & 0o777, 0o600)

  // Exhaust pass 2 of 2
  assert.equal(nextPrompt({ cwd, session: 'codex:new', message: `[ralph:${fixedId}:2:retry]` }), undefined)
  assert.equal(getRun(cwd, fixedId).status, 'exhausted')

  // Resuming exhausted run without raising limit is rejected
  const blocked = resumeRun(cwd, fixedId, { owner: 'pi:three' })
  assert.deepEqual(blocked, { resumed: false, reason: 'limit_exhausted', id: fixedId, iteration: 2, limit: 2 })
  assert.equal(resumeRun(cwd, fixedId, { owner: 'pi:three', limit: 2 }).reason, 'limit_exhausted')

  // Raising limit > iteration (or 0) succeeds and omits owner/boundAtStart when owner is not supplied
  const raised = resumeRun(cwd, fixedId, { limit: 5 })
  assert.equal(raised.resumed, true)
  assert.equal(raised.state.status, 'active')
  assert.equal(raised.state.iteration, 2)
  assert.equal(raised.state.limit, 5)
  assert.equal('owner' in raised.state, false)
  assert.equal('boundAtStart' in raised.state, false)

  // First valid marker after ownerless resume binds the new session
  assert.match(nextPrompt({ cwd, session: 'pi:three', message: `[ralph:${fixedId}:2:retry]` }), /pass 3 of 5/)
  assert.equal(getRun(cwd, fixedId).owner, 'pi:three')

  // Stale lock recovery during resumeRun
  const lock = started.file + '.lock'
  mkdirSync(lock)
  const stale = new Date(Date.now() - 65_000)
  utimesSync(lock, stale, stale)
  const recovered = resumeRun(cwd, fixedId, { owner: 'gemini:four', limit: 0 })
  assert.equal(recovered.resumed, true)
  assert.equal(recovered.state.owner, 'gemini:four')
  assert.equal(recovered.state.limit, 0)
  assert.equal(existsSync(lock), false)
})

test('listRuns filters by status and sorts deterministically by id', (t) => {
  const cwd = makeWorkspace(t)
  const idA = '0000000000000000000000000000000a'
  const idB = '0000000000000000000000000000000b'
  const idC = '0000000000000000000000000000000c'

  startRun(cwd, { prompt: 'Run C', runId: idC })
  startRun(cwd, { prompt: 'Run A', runId: idA })
  startRun(cwd, { prompt: 'Run B', runId: idB })
  cancelRun(cwd, idB)

  assert.deepEqual(listRuns(cwd).map(r => r.id), [idA, idB, idC])
  assert.deepEqual(listRuns(cwd, { status: 'active' }).map(r => r.id), [idA, idC])
  assert.deepEqual(listRuns(cwd, { status: 'cancelled' }).map(r => r.id), [idB])
  assert.deepEqual(listRuns(cwd, { status: ['cancelled', 'done'] }).map(r => r.id), [idB])
})

test('pruneStaleArtifacts removes stale locks, staging files, and old terminal runs while preserving active and fresh entries', (t) => {
  const cwd = makeWorkspace(t)
  const ralphDir = join(cwd, '.ralph')
  const idActive = '10000000000000000000000000000001'
  const idDone = '20000000000000000000000000000002'
  const idFresh = '30000000000000000000000000000003'
  const idRecovering = '40000000000000000000000000000004'

  startRun(cwd, { prompt: 'Active run', runId: idActive })
  startRun(cwd, { prompt: 'Done run', runId: idDone })
  cancelRun(cwd, idDone)

  const staleTime = new Date(Date.now() - 120_000)

  // Age both the active and cancelled run files
  utimesSync(join(ralphDir, idActive + '.json'), staleTime, staleTime)
  utimesSync(join(ralphDir, idDone + '.json'), staleTime, staleTime)

  // Stale lock + stale recover + fresh lock + stale lock guarded by fresh recover
  const staleLock = join(ralphDir, idDone + '.json.lock')
  const staleRecover = join(ralphDir, idDone + '.json.lock.recover')
  const freshLock = join(ralphDir, idFresh + '.json.lock')
  const guardedLock = join(ralphDir, idRecovering + '.json.lock')
  const activeRecover = join(ralphDir, idRecovering + '.json.lock.recover')
  for (const dir of [staleLock, staleRecover, freshLock, guardedLock, activeRecover]) mkdirSync(dir)
  utimesSync(staleLock, staleTime, staleTime)
  utimesSync(staleRecover, staleTime, staleTime)
  utimesSync(guardedLock, staleTime, staleTime)

  // Stale staging file + fresh staging file + symlink
  const staleStage = join(ralphDir, `${idActive}.json.11111111-1111-1111-1111-111111111111`)
  const freshStage = join(ralphDir, `${idActive}.json.22222222-2222-2222-2222-222222222222`)
  writeFileSync(staleStage, '{}')
  writeFileSync(freshStage, '{}')
  utimesSync(staleStage, staleTime, staleTime)

  const symTarget = join(cwd, 'keep-me')
  writeFileSync(symTarget, 'precious')
  const symLink = join(ralphDir, `${idFresh}.json.lock`)
  rmSync(freshLock, { recursive: true })
  symlinkSync(symTarget, symLink)
  mkdirSync(join(ralphDir, `${idActive}.json.lock`))

  // Dry run reports without mutating
  const dry = pruneStaleArtifacts(cwd, { maxAgeMs: 60_000, pruneTerminalOlderThanMs: 60_000, dryRun: true })
  assert.deepEqual(dry.removedLocks, [idDone + '.json.lock', idDone + '.json.lock.recover'])
  assert.deepEqual(dry.removedStaging, [`${idActive}.json.11111111-1111-1111-1111-111111111111`])
  assert.deepEqual(dry.removedRuns, [idDone])
  assert.equal(dry.skipped.includes(`${idFresh}.json.lock`), true)
  assert.equal(dry.skipped.includes(`${idRecovering}.json.lock`), true)
  assert.equal(existsSync(staleLock), true)
  assert.equal(existsSync(staleStage), true)
  assert.equal(existsSync(join(ralphDir, idDone + '.json')), true)

  // Actual prune removes only eligible stale artifacts and preserves active run, fresh lock, fresh stage, guarded lock, and symlink target
  const actual = pruneStaleArtifacts(cwd, { maxAgeMs: 60_000, pruneTerminalOlderThanMs: 60_000 })
  assert.deepEqual(actual.removedLocks, dry.removedLocks)
  assert.deepEqual(actual.removedStaging, dry.removedStaging)
  assert.deepEqual(actual.removedRuns, dry.removedRuns)
  assert.equal(existsSync(staleLock), false)
  assert.equal(existsSync(staleRecover), false)
  assert.equal(existsSync(staleStage), false)
  assert.equal(existsSync(join(ralphDir, idDone + '.json')), false)
  assert.equal(existsSync(join(ralphDir, idActive + '.json')), true)
  assert.equal(existsSync(join(ralphDir, idActive + '.json.lock')), true)
  assert.equal(existsSync(freshStage), true)
  assert.equal(existsSync(guardedLock), true)
  assert.equal(readFileSync(symTarget, 'utf8'), 'precious')
})

test('state.mjs CLI supports start, list, status, cancel, resume, and prune end-to-end', (t) => {
  const cwd = makeWorkspace(t)
  const runCli = (...args) => spawnSync(process.execPath, [stateCli, ...args, '--cwd', cwd], { encoding: 'utf8' })

  const help = spawnSync(process.execPath, [stateCli, '--help'], { encoding: 'utf8' })
  assert.equal(help.status, 0)
  assert.match(help.stdout, /Usage:/)

  // Start a run with JSON output
  const startedRes = runCli('start', 'Verify CLI flow', '--max-iterations', '2', '--completion-promise', 'CLI OK', '--owner', 'claude:cli-1', '--json')
  assert.equal(startedRes.status, 0, startedRes.stderr)
  const started = JSON.parse(startedRes.stdout)
  assert.equal(started.created, true)
  assert.match(started.id, /^[a-f0-9]{32}$/)

  // List & status
  const listRes = runCli('list', '--json')
  assert.equal(listRes.status, 0)
  assert.deepEqual(JSON.parse(listRes.stdout).runs.map(r => r.id), [started.id])

  const statusRes = runCli('status', started.id, '--json')
  assert.equal(statusRes.status, 0)
  assert.equal(JSON.parse(statusRes.stdout).run.owner, 'claude:cli-1')

  // Cancel without ID (sole active run)
  const cancelRes = runCli('cancel', '--json')
  assert.equal(cancelRes.status, 0, cancelRes.stderr)
  assert.equal(JSON.parse(cancelRes.stdout).cancelled, true)
  assert.equal(JSON.parse(cancelRes.stdout).iteration, 1)

  // Resume with new owner and higher limit
  const resumeRes = runCli('resume', started.id, '--owner', 'codex:cli-2', '--max-iterations', '4', '--json')
  assert.equal(resumeRes.status, 0, resumeRes.stderr)
  const resumed = JSON.parse(resumeRes.stdout)
  assert.equal(resumed.resumed, true)
  assert.equal(resumed.state.owner, 'codex:cli-2')
  assert.equal(resumed.state.limit, 4)

  // Prune dry-run and real run
  const staleLock = join(cwd, '.ralph', started.id + '.json.lock')
  mkdirSync(staleLock)
  const stale = new Date(Date.now() - 120_000)
  utimesSync(staleLock, stale, stale)

  const pruneDry = runCli('prune', '--dry-run', '--json')
  assert.equal(pruneDry.status, 0)
  assert.deepEqual(JSON.parse(pruneDry.stdout).removedLocks, [started.id + '.json.lock'])
  assert.equal(existsSync(staleLock), true)

  const pruneReal = runCli('prune', '--json')
  assert.equal(pruneReal.status, 0)
  assert.deepEqual(JSON.parse(pruneReal.stdout).removedLocks, [started.id + '.json.lock'])
  assert.equal(existsSync(staleLock), false)
})
