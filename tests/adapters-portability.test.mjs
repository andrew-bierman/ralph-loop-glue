import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import piAdapter from '../skills/ralph-loop-glue/adapters/pi.mjs'
import opencodeAdapter from '../skills/ralph-loop-glue/adapters/opencode/index.js'

const id = '1234567890abcdef1234567890abcdef'
const mark = (iteration, result = 'retry') => `[ralph:${id}:${iteration}:${result}]`

function fixture(t, overrides = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'ralph-portability-'))
  t.after(() => rmSync(cwd, { force: true, recursive: true }))
  mkdirSync(join(cwd, '.ralph'))
  const file = join(cwd, '.ralph', id + '.json')
  writeFileSync(file, JSON.stringify({ prompt: 'Fix the test.', iteration: 1, limit: 5, status: 'active', ...overrides }))
  return { cwd, state: () => JSON.parse(readFileSync(file, 'utf8')) }
}

test('pi recovers a missing marker only after a continuation was sent', (t) => {
  const { cwd, state } = fixture(t, { owner: 'pi:one' })
  const handlers = new Map()
  const sent = []
  piAdapter({ on(event, cb) { handlers.set(event, cb) }, sendUserMessage(text) { sent.push(text) } })
  const settle = message => handlers.get('agent_settled')(
    { messages: [{ role: 'assistant', content: message }] },
    { cwd, sessionManager: { getSessionId: () => 'one' } },
  )

  // No marker and no prior continuation: nothing to recover from.
  settle('Still working.')
  assert.equal(sent.length, 0)

  // A marker binds the pass and starts the continuation chain.
  settle(mark(1))
  assert.equal(sent.length, 1)
  assert.match(sent[0], /pass 2 of 5/)
  assert.equal(state().iteration, 2)

  // A later settle without a marker now recovers via continuing: true.
  settle('Still working.')
  assert.equal(sent.length, 2)
  assert.match(sent[1], /pass 3 of 5/)
  assert.equal(state().iteration, 3)
})

test('pi tolerates a branch lookup returning undefined', (t) => {
  const { cwd } = fixture(t)
  const handlers = new Map()
  const sent = []
  piAdapter({ on(event, cb) { handlers.set(event, cb) }, sendUserMessage(text) { sent.push(text) } })
  handlers.get('agent_settled')({}, {
    cwd,
    sessionManager: { getSessionId: () => 'one', getBranch: () => undefined },
  })
  assert.equal(sent.length, 0)
})

test('opencode recovers a missing marker only after a continuation was queued', async (t) => {
  const { cwd, state } = fixture(t, { owner: 'opencode:one' })
  const prompts = []
  let deliver
  const bothQueued = new Promise(resolve => { deliver = resolve })
  let contextCalls = 0
  const stop = await opencodeAdapter.setup({
    location: { directory: cwd },
    event: {
      async *subscribe() {
        yield { data: { sessionID: 'one' } }
        yield { data: { sessionID: 'one' } }
      },
    },
    session: {
      async hook() { return { async dispose() {} } },
      async context() {
        contextCalls++
        return [{ type: 'assistant', finish: 'stop', content: contextCalls === 1 ? mark(1) : 'Still working.' }]
      },
      async prompt(input) {
        prompts.push(input)
        if (prompts.length === 2) deliver()
      },
    },
  })
  t.after(stop)
  await bothQueued
  assert.equal(prompts.length, 2)
  assert.match(prompts[0].text, /pass 2 of 5/)
  assert.match(prompts[1].text, /pass 3 of 5/)
  assert.equal(state().iteration, 3)
})

test('opencode disposes the prompt admission when event subscription fails', async () => {
  let disposed = false
  await assert.rejects(
    opencodeAdapter.setup({
      event: { subscribe() { throw new Error('no events') } },
      session: {
        async hook() { return { async dispose() { disposed = true } } },
      },
    }),
    /no events/,
  )
  assert.equal(disposed, true)
})

test('opencode disposes the prompt admission when event subscription rejects', async () => {
  let disposed = false
  await assert.rejects(
    opencodeAdapter.setup({
      event: { async subscribe() { throw new Error('async boom') } },
      session: {
        async hook() { return { async dispose() { disposed = true } } },
      },
    }),
    /async boom/,
  )
  assert.equal(disposed, true)
})

test('opencode tolerates a missing ctx.location', async (t) => {
  const { cwd } = fixture(t)
  const prompts = []
  const stop = await opencodeAdapter.setup({
    event: {
      async *subscribe() { yield { data: { sessionID: 'one' } } },
    },
    session: {
      async hook() { return { async dispose() {} } },
      async context() { return [{ type: 'assistant', finish: 'stop', content: mark(1) }] },
      async prompt(input) { prompts.push(input) },
    },
  })
  t.after(stop)
  await new Promise(resolve => setTimeout(resolve, 25))
  // No directory anywhere: nextPrompt cannot locate the run, so nothing is queued.
  assert.equal(prompts.length, 0)
})

test('stop.mjs stays silent on empty or whitespace-only stdin', () => {
  const script = fileURLToPath(new URL('../skills/ralph-loop-glue/adapters/stop.mjs', import.meta.url))
  for (const input of ['', '  \n\t ']) {
    const res = spawnSync(process.execPath, [script, 'claude'], { input, encoding: 'utf8' })
    assert.equal(res.status, 0)
    assert.equal(res.stdout, '')
    assert.equal(res.stderr, '')
  }
})
