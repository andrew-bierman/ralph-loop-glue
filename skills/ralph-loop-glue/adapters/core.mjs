import { chmodSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { isAbsolute, join } from 'node:path'

const marker = /^\[ralph:([a-f0-9]{32}):([1-9]\d*):(retry|done|blocked)\]$/
const runFilePattern = /^[a-f0-9]{32}\.json$/
const runIdPattern = /^[a-f0-9]{32}$/
const lockStaleMs = 60_000
const lockRetryAttempts = 5
const lockRetryDelayMs = 50
const sleepBuffer = new Int32Array(new SharedArrayBuffer(4))

const normalizePromise = text => text.trim().replace(/\s+/g, ' ')
const sleepSync = ms => Atomics.wait(sleepBuffer, 0, 0, ms)

function readState(file) {
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) return
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
  }
}

function writeStateAtomic(file, state) {
  const stage = file + '.' + randomUUID()
  try {
    writeFileSync(stage, JSON.stringify(state, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
    chmodSync(stage, 0o600)
    renameSync(stage, file)
  } finally {
    if (lstatSync(stage, { throwIfNoEntry: false })) unlinkSync(stage)
  }
}

// Take the per-run lock directory with an ownership token, serializing stale-lock recovery (> 60s).
function tryAcquireLock(lock) {
  const token = randomUUID()
  const claim = () => {
    mkdirSync(lock)
    try {
      writeFileSync(join(lock, 'owner'), token, { mode: 0o600, flag: 'wx' })
    } catch (error) {
      rmSync(lock, { recursive: true, force: true })
      throw error
    }
    return token
  }

  try {
    return claim()
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }

  const stat = lstatSync(lock, { throwIfNoEntry: false })
  if (!stat || Date.now() - stat.mtimeMs <= lockStaleMs) return undefined

  const recover = lock + '.recover'
  try {
    mkdirSync(recover)
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    const recoverStat = lstatSync(recover, { throwIfNoEntry: false })
    if (!recoverStat || Date.now() - recoverStat.mtimeMs <= lockStaleMs) return undefined
    try {
      rmSync(recover, { recursive: true, force: true })
      mkdirSync(recover)
    } catch (recoverError) {
      if (recoverError.code === 'EEXIST') return undefined
      throw recoverError
    }
  }

  try {
    const current = lstatSync(lock, { throwIfNoEntry: false })
    if (current && Date.now() - current.mtimeMs > lockStaleMs) {
      rmSync(lock, { recursive: true, force: true })
    }
    try {
      return claim()
    } catch (error) {
      if (error.code === 'EEXIST') return undefined
      throw error
    }
  } finally {
    rmSync(recover, { recursive: true, force: true })
  }
}

function acquireLock(lock, { wait = false } = {}) {
  const attempts = wait ? lockRetryAttempts : 1
  for (let i = 0; i < attempts; i++) {
    const token = tryAcquireLock(lock)
    if (token) return token
    if (i + 1 < attempts) sleepSync(lockRetryDelayMs)
  }
}

function releaseLock(lock, token) {
  try {
    if (readFileSync(join(lock, 'owner'), 'utf8') !== token) return
  } catch (error) {
    if (error.code === 'ENOENT') return
    throw error
  }
  rmSync(lock, { recursive: true, force: true })
}

function findActiveRun(directory, session, continuing) {
  const matches = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isFile() || !runFilePattern.test(entry.name)) continue
    const state = readState(join(directory, entry.name))
    if (state?.status === 'active' && state.owner === session && (continuing || state.boundAtStart === true)) matches.push(entry.name.slice(0, -5))
  }
  return matches.length === 1 ? matches[0] : undefined
}

export function listActiveRuns(cwd) {
  if (typeof cwd !== 'string' || !isAbsolute(cwd)) return []
  const directory = join(cwd, '.ralph')
  if (!lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()) return []
  const runs = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isFile() || !runFilePattern.test(entry.name)) continue
    const state = readState(join(directory, entry.name))
    if (state?.status === 'active') runs.push({ ...state, id: entry.name.slice(0, -5) })
  }
  return runs.sort((a, b) => a.id.localeCompare(b.id))
}

export function cancelRun(cwd, runId) {
  if (typeof cwd !== 'string' || !isAbsolute(cwd)) return { cancelled: false, reason: 'not_found' }
  const directory = join(cwd, '.ralph')
  if (!lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()) return { cancelled: false, reason: 'not_found' }

  let targetId = runId
  if (targetId === undefined) {
    const activeRuns = listActiveRuns(cwd)
    if (activeRuns.length === 0) return { cancelled: false, reason: 'not_found' }
    if (activeRuns.length > 1) return { cancelled: false, reason: 'ambiguous', activeIds: activeRuns.map(run => run.id) }
    targetId = activeRuns[0].id
  } else if (typeof targetId !== 'string' || !runIdPattern.test(targetId)) {
    return { cancelled: false, reason: 'not_found' }
  }

  const file = join(directory, targetId + '.json')
  const lock = file + '.lock'
  const token = acquireLock(lock, { wait: true })
  if (!token) return { cancelled: false, reason: 'locked' }

  try {
    const state = readState(file)
    if (state?.status !== 'active') return { cancelled: false, reason: 'not_found' }
    state.status = 'cancelled'
    writeStateAtomic(file, state)
    return { cancelled: true, id: targetId }
  } finally {
    releaseLock(lock, token)
  }
}

export function sessionContext(prompt, session) {
  if (!session || typeof prompt !== 'string' || !/\bralph[- ]loop[- ]glue\b/i.test(prompt)) return
  return `Ralph Loop Glue session owner: ${JSON.stringify(session)}. When explicitly starting or resuming a Ralph run, save this exact owner and boundAtStart: true in the state file before doing the task.`
}

export function nextPrompt({ cwd, session, message, continuing = false }) {
  if (typeof cwd !== 'string' || !isAbsolute(cwd) || !session || typeof message !== 'string') return
  const lines = message.trimEnd().split(/\r?\n/)
  const match = marker.exec(lines.at(-1))

  const directory = join(cwd, '.ralph')
  if (!lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()) return
  const id = match?.[1] ?? findActiveRun(directory, session, continuing)
  if (!id) return
  const file = join(directory, id + '.json')
  const lock = file + '.lock'
  const token = acquireLock(lock, { wait: true })
  if (!token) return `Ralph state is currently locked for run ${id}; pause briefly and retry.`

  try {
    const state = readState(file)
    if (state?.status !== 'active') return
    if (state.owner !== undefined && (typeof state.owner !== 'string' || !state.owner || state.owner !== session)) return
    if (!Number.isSafeInteger(state.iteration) || state.iteration < 1) return
    if (match ? state.iteration !== Number(match[2]) : state.owner !== session || (!continuing && state.boundAtStart !== true)) return
    if (!Number.isSafeInteger(state.limit) || state.limit < 0) return
    if (state.limit !== 0 && state.limit < state.iteration) return
    if (typeof state.prompt !== 'string' || !state.prompt.trim()) return

    const storedPromise = state.completionPromise
    if (storedPromise !== undefined && (typeof storedPromise !== 'string' || !storedPromise.trim() || /[<>\r\n]/.test(storedPromise))) return
    // Compare in the same whitespace-normalized form as the claim, so tabs, runs of spaces or edge spaces can still match.
    const promise = storedPromise === undefined ? undefined : normalizePromise(storedPromise)
    // The claim is the last promise tag (it sits right before the marker); earlier ones may be quoted prose.
    const lastClaim = [...message.matchAll(/<promise>([\s\S]*?)<\/promise>/g)].at(-1)?.[1]
    const reportedPromise = lastClaim === undefined ? undefined : normalizePromise(lastClaim)
    const result = match?.[3]
    // An explicit retry/blocked marker overrides a promise tag; only `done` (or no marker) may complete.
    const completionAccepted = promise && reportedPromise === promise && (result === undefined || result === 'done')

    state.owner = session
    if (completionAccepted) state.status = 'done'
    else if (result === 'blocked') state.status = 'blocked'
    else if (state.iteration === state.limit || state.iteration === Number.MAX_SAFE_INTEGER) state.status = 'exhausted'
    else state.iteration += 1

    writeStateAtomic(file, state)

    if (state.status === 'active') {
      const reminder = promise ? `\nWhen verified, put <promise>${promise}</promise> and end with the done marker.` : ''
      return `Ralph pass ${state.iteration} ${state.limit ? `of ${state.limit}` : '(unlimited)'}. Resume run ${id} from .ralph/${id}.json. Follow the Ralph skill and verify the original acceptance criteria.${reminder}\n\n${state.prompt}`
    }
  } finally {
    releaseLock(lock, token)
  }
}
