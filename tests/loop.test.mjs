import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { cancelRun, listActiveRuns, nextPrompt } from '../skills/ralph-loop-glue/adapters/core.mjs'
import piAdapter from '../skills/ralph-loop-glue/adapters/pi.mjs'
import opencodeAdapter from '../skills/ralph-loop-glue/adapters/opencode/index.js'

const id = '1234567890abcdef1234567890abcdef'
const mark = (iteration, result = 'retry') => `[ralph:${id}:${iteration}:${result}]`

function fixture(t, overrides = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'ralph-test-'))
  t.after(() => rmSync(cwd, { force: true, recursive: true }))
  mkdirSync(join(cwd, '.ralph'))
  const file = join(cwd, '.ralph', id + '.json')
  writeFileSync(file, JSON.stringify({ prompt: 'Fix the test.', iteration: 1, limit: 2, status: 'active', ...overrides }))
  return { cwd, state: () => JSON.parse(readFileSync(file, 'utf8')) }
}

test('replays the original prompt, binds a session, rejects replay, and enforces the limit', (t) => {
  const { cwd, state } = fixture(t)
  const pass = (message, session = 'claude:one') => nextPrompt({ cwd, session, message })
  assert.match(pass(mark(1)), /pass 2 of 2[\s\S]+Fix the test\.$/)
  assert.equal(state().owner, 'claude:one')
  assert.equal(pass(mark(1)), undefined)
  assert.equal(pass(mark(2), 'codex:two'), undefined)
  assert.equal(pass(mark(2)), undefined)
  assert.equal(state().status, 'exhausted')
})

test('leaves unrelated and cancelled turns alone', (t) => {
  const { cwd, state } = fixture(t, { status: 'cancelled' })
  for (const message of ['ordinary answer', mark(1), `${mark(1)}\nquoted example`]) {
    assert.equal(nextPrompt({ cwd, session: 'pi:one', message }), undefined)
  }
  assert.equal(state().status, 'cancelled')
})

test('Claude, Codex, and Gemini hooks replay and honor a completion promise', (t) => {
  for (const harness of ['claude', 'codex', 'gemini']) {
    const { cwd, state } = fixture(t, { completionPromise: 'FIXED' })
    const gemini = harness === 'gemini'
    const stop = (message) => spawnSync(process.execPath, [
      fileURLToPath(new URL('../skills/ralph-loop-glue/adapters/stop.mjs', import.meta.url)), harness,
    ], {
      input: JSON.stringify({
        cwd,
        session_id: 'one',
        ...(gemini ? { hook_event_name: 'AfterAgent', prompt_response: message } : { hook_event_name: 'Stop', last_assistant_message: message }),
      }),
      encoding: 'utf8',
    })
    const replay = stop(mark(1))
    assert.equal(replay.status, 0)
    assert.equal(JSON.parse(replay.stdout).decision, gemini ? 'deny' : 'block')
    assert.equal(stop(`<promise>FIXED</promise>\n${mark(2, 'done')}`).stdout, '')
    assert.equal(state().status, 'done')
  }
})

test('Pi queues a continuation through the extension interface', (t) => {
  const { cwd, state } = fixture(t)
  const handlers = new Map()
  const messages = []
  piAdapter({ on(event, callback) { handlers.set(event, callback) }, sendUserMessage(text) { messages.push(text) } })
  const context = handlers.get('before_agent_start')({ prompt: '/skill:ralph-loop-glue Fix the test.' }, {
    sessionManager: { getSessionId: () => 'one' },
  })
  assert.match(context.message.content, /pi:one/)
  handlers.get('agent_settled')({ messages: [{ role: 'assistant', content: [{ type: 'text', text: mark(1) }] }] }, {
    cwd, sessionManager: { getSessionId: () => 'one' },
  })
  assert.match(messages[0], /Fix the test/)
  assert.equal(state().owner, 'pi:one')
})

test('OpenCode queues a continuation in the same session', async (t) => {
  const { cwd, state } = fixture(t)
  let deliver
  const queued = new Promise(resolve => { deliver = resolve })
  const stop = await opencodeAdapter.setup({
    location: { directory: cwd },
    event: { async *subscribe() { yield { data: { sessionID: 'one' } } } },
    session: {
      async hook(name, callback) {
        assert.equal(name, 'prompt')
        const event = { sessionID: 'one', prompt: { text: 'Load ralph-loop-glue' } }
        callback(event)
        assert.match(event.prompt.text, /opencode:one/)
        return { async dispose() {} }
      },
      async context() { return [{ type: 'assistant', finish: 'stop', content: [{ type: 'text', text: mark(1) }] }, { type: 'idle' }] },
      async prompt(input) { deliver(input) },
    },
  })
  t.after(stop)
  const input = await queued
  assert.equal(input.sessionID, 'one')
  assert.match(input.text, /Fix the test/)
  assert.equal(state().owner, 'opencode:one')
})

test('an exact optional completion promise is required to finish', (t) => {
  const { cwd, state } = fixture(t, { completionPromise: 'TESTS PASS' })
  const pass = message => nextPrompt({ cwd, session: 'codex:one', message })
  assert.match(pass(`<promise>tests pass</promise>\n${mark(1, 'done')}`), /<promise>TESTS PASS<\/promise>/)
  assert.equal(state().iteration, 2)
  assert.equal(pass(`<promise>TESTS PASS</promise>\n${mark(2, 'done')}`), undefined)
  assert.equal(state().status, 'done')
})

test('zero keeps replaying and a done marker without a promise does not stop the loop', (t) => {
  const { cwd, state } = fixture(t, { limit: 0 })
  const pass = message => nextPrompt({ cwd, session: 'codex:one', message })
  assert.match(pass(mark(1)), /pass 2 \(unlimited\)/)
  assert.match(pass(mark(2, 'done')), /pass 3 \(unlimited\)/)
  assert.equal(state().status, 'active')
  assert.equal(pass(mark(3, 'blocked')), undefined)
  assert.equal(state().status, 'blocked')
})

test('an active Stop continuation can recover a missing pass marker', (t) => {
  const { cwd, state } = fixture(t, { limit: 0, completionPromise: 'CHECKS PASS' })
  const pass = (message, overrides = {}) => nextPrompt({ cwd, session: 'claude:one', message, ...overrides })
  assert.equal(pass('No marker yet.', { continuing: true }), undefined)
  assert.match(pass(mark(1)), /pass 2/)
  assert.equal(pass('Someone else replied.', { continuing: true, session: 'claude:two' }), undefined)
  assert.equal(pass('An unrelated turn.'), undefined)
  assert.match(pass('One check still fails.', { continuing: true }), /pass 3/)
  assert.equal(pass('<promise> CHECKS\nPASS </promise>', { continuing: true }), undefined)
  assert.equal(state().status, 'done')
})

test('prompt hooks bind a loop before its first assistant response', (t) => {
  for (const harness of ['claude', 'codex', 'gemini']) {
    const { cwd, state } = fixture(t, { owner: harness + ':one', boundAtStart: true })
    const run = (input) => spawnSync(process.execPath, [
      fileURLToPath(new URL('../skills/ralph-loop-glue/adapters/stop.mjs', import.meta.url)), harness,
    ], { input: JSON.stringify({ cwd, session_id: 'one', ...input }), encoding: 'utf8' })
    const promptEvent = harness === 'gemini' ? 'BeforeAgent' : 'UserPromptSubmit'
    const context = run({ hook_event_name: promptEvent, prompt: '$ralph-loop-glue Fix the test.' })
    assert.match(JSON.parse(context.stdout).hookSpecificOutput.additionalContext, new RegExp(harness + ':one'))
    assert.equal(run({ hook_event_name: promptEvent, prompt: 'What time is it?' }).stdout, '')
    const finish = run(harness === 'gemini'
      ? { hook_event_name: 'AfterAgent', prompt_response: 'Still working.' }
      : { hook_event_name: 'Stop', last_assistant_message: 'Still working.' })
    assert.match(JSON.parse(finish.stdout).reason, /pass 2/)
    assert.equal(state().iteration, 2)
  }
})

test('setup.mjs opencode parses JSONC with comments and trailing commas under bun and node', (t) => {
  const setupScript = fileURLToPath(new URL('../skills/ralph-loop-glue/adapters/setup.mjs', import.meta.url))
  const pluginPath = fileURLToPath(new URL('../skills/ralph-loop-glue/adapters/opencode', import.meta.url))
  const runtimes = ['bun', 'node'].filter(bin => spawnSync(bin, ['--version'], { encoding: 'utf8' }).status === 0)
  assert.ok(runtimes.length >= 1)

  for (const runtime of runtimes) {
    // Case 1: opencode.jsonc already lists the plugin, with comments, trailing commas, and comment-like strings
    const configuredDir = mkdtempSync(join(tmpdir(), 'ralph-setup-configured-'))
    t.after(() => rmSync(configuredDir, { force: true, recursive: true }))
    writeFileSync(join(configuredDir, 'opencode.jsonc'), [
      '{',
      '  // line comment',
      '  /* block comment */',
      '  "note": "keep // and /* not a comment */ and ,] inside string",',
      '  "plugins": [',
      `    ${JSON.stringify(pluginPath)}, // trailing comma with comment`,
      '  ],',
      '}',
    ].join('\n'))

    const configuredResult = spawnSync(runtime, [setupScript, 'opencode'], {
      env: { ...process.env, OPENCODE_CONFIG_DIR: configuredDir },
      encoding: 'utf8',
    })
    assert.equal(configuredResult.status, 0, configuredResult.stderr)
    assert.equal(existsSync(join(configuredDir, 'commands', 'ralph-loop-glue.md')), true)
    assert.equal(existsSync(join(configuredDir, 'plugins', 'ralph-loop-glue.js')), false)

    // Case 2: opencode.jsonc does not list the plugin, so plugins/ralph-loop-glue.js is installed
    const unconfiguredDir = mkdtempSync(join(tmpdir(), 'ralph-setup-unconfigured-'))
    t.after(() => rmSync(unconfiguredDir, { force: true, recursive: true }))
    writeFileSync(join(unconfiguredDir, 'opencode.jsonc'), '{\n  // empty\n  "plugins": ["https://example.com//other",],\n}\n')

    const unconfiguredResult = spawnSync(runtime, [setupScript, 'opencode'], {
      env: { ...process.env, OPENCODE_CONFIG_DIR: unconfiguredDir },
      encoding: 'utf8',
    })
    assert.equal(unconfiguredResult.status, 0, unconfiguredResult.stderr)
    assert.equal(existsSync(join(unconfiguredDir, 'plugins', 'ralph-loop-glue.js')), true)
  }
})

test('nextPrompt rejects symlinked, non-regular, and malformed state files without throwing', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'ralph-state-'))
  t.after(() => rmSync(cwd, { force: true, recursive: true }))
  mkdirSync(join(cwd, '.ralph'))

  // Symlinked state file
  const target = join(cwd, 'outside.json')
  writeFileSync(target, JSON.stringify({ prompt: 'Fix.', iteration: 1, limit: 2, status: 'active', owner: 'claude:one', boundAtStart: true }))
  const symlinkFile = join(cwd, '.ralph', id + '.json')
  symlinkSync(target, symlinkFile)
  assert.equal(nextPrompt({ cwd, session: 'claude:one', message: mark(1) }), undefined)
  assert.equal(nextPrompt({ cwd, session: 'claude:one', message: 'No marker', continuing: true }), undefined)
  assert.equal(JSON.parse(readFileSync(target, 'utf8')).iteration, 1)

  // Non-regular file (directory)
  rmSync(symlinkFile)
  mkdirSync(symlinkFile)
  assert.equal(nextPrompt({ cwd, session: 'claude:one', message: mark(1) }), undefined)
  assert.equal(nextPrompt({ cwd, session: 'claude:one', message: 'No marker', continuing: true }), undefined)

  // Malformed / partial / empty JSON
  rmSync(symlinkFile, { recursive: true })
  for (const badJson of ['{not-valid-json', '{"prompt":"Fix"', '']) {
    writeFileSync(symlinkFile, badJson)
    assert.equal(nextPrompt({ cwd, session: 'claude:one', message: mark(1) }), undefined)
    assert.equal(nextPrompt({ cwd, session: 'claude:one', message: 'No marker', continuing: true }), undefined)
    assert.equal(readFileSync(symlinkFile, 'utf8'), badJson)
  }

  // Symlinked .ralph directory is rejected/ignored
  const symlinkedCwd = mkdtempSync(join(tmpdir(), 'ralph-dir-link-'))
  t.after(() => rmSync(symlinkedCwd, { force: true, recursive: true }))
  const realRalphDir = join(symlinkedCwd, 'real-ralph')
  mkdirSync(realRalphDir)
  const realStateFile = join(realRalphDir, id + '.json')
  writeFileSync(realStateFile, JSON.stringify({ prompt: 'Fix.', iteration: 1, limit: 2, status: 'active', owner: 'claude:one', boundAtStart: true }))
  symlinkSync(realRalphDir, join(symlinkedCwd, '.ralph'))
  assert.equal(nextPrompt({ cwd: symlinkedCwd, session: 'claude:one', message: mark(1) }), undefined)
  assert.equal(nextPrompt({ cwd: symlinkedCwd, session: 'claude:one', message: 'No marker', continuing: true }), undefined)
  assert.deepEqual(listActiveRuns(symlinkedCwd), [])
  assert.deepEqual(cancelRun(symlinkedCwd, id), { cancelled: false, reason: 'not_found' })
  assert.equal(JSON.parse(readFileSync(realStateFile, 'utf8')).iteration, 1)
})

test('nextPrompt enforces 0o600 permissions on written state files', (t) => {
  const { cwd } = fixture(t)
  const file = join(cwd, '.ralph', id + '.json')
  assert.match(nextPrompt({ cwd, session: 'claude:one', message: mark(1) }), /pass 2 of 2/)
  assert.equal(statSync(file).mode & 0o777, 0o600)
})

test('nextPrompt recovers stale locks older than 60s and returns a retry prompt when locked', (t) => {
  const { cwd, state } = fixture(t)
  const lock = join(cwd, '.ralph', id + '.json.lock')
  mkdirSync(lock)

  // Fresh lock blocks mutation and returns a non-empty retry prompt instead of silently stopping
  assert.match(nextPrompt({ cwd, session: 'claude:one', message: mark(1) }), /locked/i)
  assert.equal(existsSync(lock), true)
  assert.equal(state().iteration, 1)

  // An active .recover lock prevents another contender from deleting the lock
  const recover = lock + '.recover'
  const stale = new Date(Date.now() - 65_000)
  utimesSync(lock, stale, stale)
  mkdirSync(recover)
  assert.match(nextPrompt({ cwd, session: 'claude:one', message: mark(1) }), /locked/i)
  assert.equal(existsSync(lock), true)
  assert.equal(existsSync(recover), true)
  assert.equal(state().iteration, 1)

  // Stale .recover (> 60s old) and stale .lock are both recovered
  utimesSync(recover, stale, stale)
  assert.match(nextPrompt({ cwd, session: 'claude:one', message: mark(1) }), /pass 2 of 2/)
  assert.equal(existsSync(lock), false)
  assert.equal(existsSync(recover), false)
  assert.equal(state().iteration, 2)
})

test('releaseLock does not remove a lock owned by a newer holder', (t) => {
  const { cwd, state } = fixture(t, { limit: 3 })
  const lock = join(cwd, '.ralph', id + '.json.lock')
  mkdirSync(lock)
  writeFileSync(join(lock, 'owner'), 'other-holder-token')
  const stale = new Date(Date.now() - 65_000)
  utimesSync(lock, stale, stale)

  // Contender recovers stale lock, writes its own owner token, and cleans up its own lock on exit
  assert.match(nextPrompt({ cwd, session: 'claude:one', message: mark(1) }), /pass 2 of 3/)
  assert.equal(existsSync(lock), false)
  assert.equal(state().iteration, 2)
})

test('stop.mjs ignores invalid session_id and coerces missing or non-string messages', (t) => {
  const stopScript = fileURLToPath(new URL('../skills/ralph-loop-glue/adapters/stop.mjs', import.meta.url))
  const runStop = (harness, payload) => spawnSync(process.execPath, [stopScript, harness], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
  })

  for (const session_id of [undefined, '', null, 123, { id: 'one' }]) {
    const { cwd, state } = fixture(t, { owner: 'claude:123', boundAtStart: true })
    const res = runStop('claude', { cwd, session_id, hook_event_name: 'Stop', last_assistant_message: mark(1) })
    assert.equal(res.status, 0)
    assert.equal(res.stdout, '')
    assert.equal(state().iteration, 1)
  }

  // Missing, non-string, or relative cwd is ignored without crashing
  for (const badCwd of [undefined, null, 42, 'relative/path']) {
    const res = runStop('claude', { cwd: badCwd, session_id: 'one', hook_event_name: 'Stop', last_assistant_message: mark(1) })
    assert.equal(res.status, 0)
    assert.equal(res.stdout, '')
  }

  for (const harness of ['claude', 'gemini']) {
    const { cwd, state } = fixture(t, { owner: harness + ':one', boundAtStart: true })
    const gemini = harness === 'gemini'
    const res = runStop(harness, {
      cwd,
      session_id: 'one',
      hook_event_name: gemini ? 'AfterAgent' : 'Stop',
      stop_hook_active: true,
      ...(gemini ? { prompt_response: 42 } : { last_assistant_message: null }),
    })
    assert.equal(res.status, 0)
    assert.match(JSON.parse(res.stdout).reason, /pass 2/)
    assert.equal(state().iteration, 2)
  }
})

test('pi.mjs guards sessionId, non-array content, string content, and catches I/O errors', (t) => {
  const handlers = new Map()
  const sent = []
  piAdapter({ on(event, cb) { handlers.set(event, cb) }, sendUserMessage(msg) { sent.push(msg) } })

  // Missing/non-string sessionId
  assert.equal(handlers.get('before_agent_start')({ prompt: 'ralph-loop-glue' }, { sessionManager: { getSessionId: () => '' } }), undefined)
  assert.equal(handlers.get('before_agent_start')({ prompt: 'ralph-loop-glue' }, {}), undefined)
  handlers.get('agent_settled')({ messages: [{ role: 'assistant', content: mark(1) }] }, { sessionManager: { getSessionId: () => 123 } })
  assert.equal(sent.length, 0)

  // Non-array content does not crash
  const { cwd } = fixture(t)
  handlers.get('agent_settled')({ messages: [{ role: 'assistant', content: { text: mark(1) } }] }, {
    cwd,
    sessionManager: { getSessionId: () => 'one' },
  })
  assert.equal(sent.length, 0)

  // String content works
  handlers.get('agent_settled')({ messages: [{ role: 'assistant', content: mark(1) }] }, {
    cwd,
    sessionManager: { getSessionId: () => 'one' },
  })
  assert.equal(sent.length, 1)
  assert.match(sent[0], /pass 2/)

  // Error inside agent_settled is caught and logged
  const errors = []
  const origError = console.error
  console.error = (...args) => errors.push(args.join(' '))
  t.after(() => { console.error = origError })
  handlers.get('agent_settled')({}, {
    cwd,
    sessionManager: {
      getSessionId: () => 'one',
      getBranch() { throw new Error('disk read failed') },
    },
  })
  assert.equal(errors.length, 1)
  assert.match(errors[0], /Ralph continuation skipped: disk read failed/)
})

test('opencode adapter guards sessionID and non-array content', async (t) => {
  const { cwd, state } = fixture(t)
  let deliver
  const queued = new Promise(resolve => { deliver = resolve })
  const stop = await opencodeAdapter.setup({
    location: { directory: cwd },
    event: {
      async *subscribe() {
        yield { data: {} }
        yield { data: { sessionID: '' } }
        yield { data: { sessionID: 42 } }
        yield { data: { sessionID: 'bad-content' } }
        yield { data: { sessionID: 'str-content' } }
      },
    },
    session: {
      async hook(_name, callback) {
        callback({ sessionID: '', prompt: { text: 'ralph-loop-glue' } })
        return { async dispose() {} }
      },
      async context({ sessionID }) {
        if (sessionID === 'bad-content') {
          return [{ type: 'assistant', finish: 'stop', content: null }]
        }
        return [{ type: 'assistant', finish: 'stop', content: mark(1) }]
      },
      async prompt(input) { deliver(input) },
    },
  })
  t.after(stop)
  const input = await queued
  assert.equal(input.sessionID, 'str-content')
  assert.match(input.text, /pass 2/)
  assert.equal(state().owner, 'opencode:str-content')
})

test('listActiveRuns skips symlinks and malformed JSON, and cancelRun disambiguates multiple active runs', (t) => {
  const { cwd } = fixture(t, { prompt: 'Run A', owner: 'claude:one', boundAtStart: true })
  const ralphDir = join(cwd, '.ralph')
  const idB = 'abcdef1234567890abcdef1234567890'
  const idDone = '00000000000000000000000000000001'
  const idMalformed = '00000000000000000000000000000002'
  const idSymlink = '00000000000000000000000000000003'

  writeFileSync(join(ralphDir, idB + '.json'), JSON.stringify({ prompt: 'Run B', iteration: 2, limit: 5, status: 'active', owner: 'claude:one', boundAtStart: true }))
  writeFileSync(join(ralphDir, idDone + '.json'), JSON.stringify({ prompt: 'Done', iteration: 1, limit: 1, status: 'done' }))
  writeFileSync(join(ralphDir, idMalformed + '.json'), '{not valid json')
  const outsideTarget = join(cwd, 'outside.json')
  writeFileSync(outsideTarget, JSON.stringify({ prompt: 'Symlinked', iteration: 1, limit: 1, status: 'active' }))
  symlinkSync(outsideTarget, join(ralphDir, idSymlink + '.json'))

  const active = listActiveRuns(cwd)
  assert.deepEqual(active.map(r => r.id), [id, idB].sort())
  assert.equal(active.find(r => r.id === idB).prompt, 'Run B')

  // Implicit continuation never guesses among multiple active runs
  assert.equal(nextPrompt({ cwd, session: 'claude:one', message: 'Still working', continuing: true }), undefined)
  // Explicit marker still targets the named run
  assert.match(nextPrompt({ cwd, session: 'claude:one', message: `[ralph:${idB}:2:retry]` }), /pass 3 of 5[\s\S]+Run B$/)

  // cancelRun without runId refuses when ambiguous
  const ambiguous = cancelRun(cwd)
  assert.deepEqual(ambiguous, { cancelled: false, reason: 'ambiguous', activeIds: [id, idB].sort() })

  // cancelRun with runId cancels only the named run
  assert.deepEqual(cancelRun(cwd, idB), { cancelled: true, id: idB })
  assert.equal(JSON.parse(readFileSync(join(ralphDir, idB + '.json'), 'utf8')).status, 'cancelled')
  assert.equal(JSON.parse(readFileSync(join(ralphDir, id + '.json'), 'utf8')).status, 'active')

  // cancelRun without runId succeeds when exactly 1 active run remains
  assert.deepEqual(cancelRun(cwd), { cancelled: true, id })
  assert.equal(JSON.parse(readFileSync(join(ralphDir, id + '.json'), 'utf8')).status, 'cancelled')

  // cancelRun returns not_found when 0 active runs remain or invalid id
  assert.deepEqual(cancelRun(cwd), { cancelled: false, reason: 'not_found' })
  assert.deepEqual(cancelRun(cwd, '../escape'), { cancelled: false, reason: 'not_found' })
})

test('cross-session resume rebinding validates owner, rejects old owner, and preserves run state', (t) => {
  const { cwd, state } = fixture(t, {
    prompt: 'Original prompt',
    iteration: 3,
    limit: 5,
    completionPromise: 'ALL GREEN',
    owner: 'claude:old',
    boundAtStart: true,
    status: 'active',
  })
  const file = join(cwd, '.ralph', id + '.json')

  // Rejects non-string or empty-string owner
  writeFileSync(file, JSON.stringify({ ...state(), owner: '' }))
  assert.equal(nextPrompt({ cwd, session: 'codex:new', message: mark(3) }), undefined)
  writeFileSync(file, JSON.stringify({ ...state(), owner: 123 }))
  assert.equal(nextPrompt({ cwd, session: 'codex:new', message: mark(3) }), undefined)

  // Rebound to new session: rejects old owner, accepts new owner, preserves prompt/iteration/limit/completionPromise
  writeFileSync(file, JSON.stringify({
    prompt: 'Original prompt',
    iteration: 3,
    limit: 5,
    completionPromise: 'ALL GREEN',
    owner: 'codex:new',
    boundAtStart: true,
    status: 'active',
  }))
  assert.equal(nextPrompt({ cwd, session: 'claude:old', message: mark(3) }), undefined)
  assert.equal(nextPrompt({ cwd, session: 'claude:old', message: 'Still here', continuing: true }), undefined)

  const reboundReply = nextPrompt({ cwd, session: 'codex:new', message: 'Working', continuing: true })
  assert.match(reboundReply, /pass 4 of 5[\s\S]+<promise>ALL GREEN<\/promise>[\s\S]+Original prompt$/)
  assert.deepEqual(state(), {
    prompt: 'Original prompt',
    iteration: 4,
    limit: 5,
    completionPromise: 'ALL GREEN',
    owner: 'codex:new',
    boundAtStart: true,
    status: 'active',
  })

  // When owner and boundAtStart are cleared on resume, next valid marker binds state.owner = session
  writeFileSync(file, JSON.stringify({
    prompt: 'Original prompt',
    iteration: 4,
    limit: 5,
    completionPromise: 'ALL GREEN',
    status: 'active',
  }))
  assert.equal(nextPrompt({ cwd, session: 'pi:resumed', message: 'No marker yet', continuing: true }), undefined)
  assert.match(nextPrompt({ cwd, session: 'pi:resumed', message: mark(4) }), /pass 5 of 5[\s\S]+Original prompt$/)
  assert.equal(state().owner, 'pi:resumed')
  assert.equal(state().iteration, 5)
})

test('terminal states (blocked, cancelled, done, exhausted) never replay or mutate on Stop/AfterAgent', (t) => {
  const stopScript = fileURLToPath(new URL('../skills/ralph-loop-glue/adapters/stop.mjs', import.meta.url))
  for (const status of ['blocked', 'cancelled', 'done', 'exhausted']) {
    for (const harness of ['claude', 'gemini']) {
      const gemini = harness === 'gemini'
      const initial = { owner: `${harness}:one`, boundAtStart: true, status, iteration: 2, limit: 5 }
      const { cwd, state } = fixture(t, initial)

      assert.equal(nextPrompt({ cwd, session: `${harness}:one`, message: mark(2, 'retry'), continuing: true }), undefined)
      assert.equal(nextPrompt({ cwd, session: `${harness}:one`, message: 'Still going', continuing: true }), undefined)

      for (const payload of [
        {
          cwd,
          session_id: 'one',
          hook_event_name: gemini ? 'AfterAgent' : 'Stop',
          stop_hook_active: true,
          ...(gemini ? { prompt_response: mark(2, 'retry') } : { last_assistant_message: mark(2, 'retry') }),
        },
        {
          cwd,
          session_id: 'one',
          hook_event_name: gemini ? 'AfterAgent' : 'Stop',
          stop_hook_active: true,
          ...(gemini ? { prompt_response: 'No marker' } : { last_assistant_message: 'No marker' }),
        },
      ]) {
        const res = spawnSync(process.execPath, [stopScript, harness], { input: JSON.stringify(payload), encoding: 'utf8' })
        assert.equal(res.status, 0)
        assert.equal(res.stdout, '')
      }

      assert.deepEqual(state(), { prompt: 'Fix the test.', ...initial })
    }
  }
})

test('cancelRun reports locked for a fresh lock but recovers a stale lock left by a crashed holder', (t) => {
  const { cwd, state } = fixture(t)
  const lock = join(cwd, '.ralph', id + '.json.lock')
  mkdirSync(lock)

  assert.deepEqual(cancelRun(cwd, id), { cancelled: false, reason: 'locked' })
  assert.equal(state().status, 'active')
  assert.equal(existsSync(lock), true)

  const stale = new Date(Date.now() - 65_000)
  utimesSync(lock, stale, stale)
  assert.deepEqual(cancelRun(cwd, id), { cancelled: true, id })
  assert.equal(state().status, 'cancelled')
  assert.equal(existsSync(lock), false)
})

test('completion promise needs the final promise tag and a done (or absent) marker', (t) => {
  const quoted = 'I will emit <promise>FIXED</promise> only once it is true.'
  const run = (message) => {
    const { cwd, state } = fixture(t, { completionPromise: 'FIXED', limit: 5, owner: 'claude:one', boundAtStart: true })
    const prompt = nextPrompt({ cwd, session: 'claude:one', message })
    return { prompt, status: state().status }
  }
  // A promise quoted in prose with an explicit retry marker must not end the loop.
  assert.equal(run(`${quoted}\n${mark(1)}`).status, 'active')
  // An explicit blocked marker wins over a promise tag.
  assert.equal(run(`<promise>FIXED</promise>\n${mark(1, 'blocked')}`).status, 'blocked')
  // An earlier quoted tag with a different phrase must not hide the real, final promise.
  assert.equal(run(`Reminder: <promise>OTHER</promise>.\n<promise>FIXED</promise>\n${mark(1, 'done')}`).status, 'done')
  // Marker-less recovery still accepts a promise.
  assert.equal(run('<promise>FIXED</promise>').status, 'done')
})

test('a completion promise with internal or edge whitespace can still be satisfied', (t) => {
  for (const promise of ['ALL  GREEN', 'ALL\tGREEN', ' ALL GREEN ']) {
    const { cwd, state } = fixture(t, { completionPromise: promise })
    const reply = nextPrompt({ cwd, session: 'codex:one', message: `<promise>ALL GREEN</promise>\n${mark(1, 'done')}` })
    assert.equal(reply, undefined, JSON.stringify(promise))
    assert.equal(state().status, 'done', JSON.stringify(promise))
  }
})
