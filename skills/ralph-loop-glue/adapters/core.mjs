import { chmodSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { isAbsolute, join } from 'node:path'

const marker = /^\[ralph:([a-f0-9]{32}):([1-9]\d*):(retry|done|blocked)\]$/
const runFilePattern = /^[a-f0-9]{32}\.json$/
const runIdPattern = /^[a-f0-9]{32}$/

const normalizePromise = text => text.trim().replace(/\s+/g, ' ')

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

// Take the per-run lock directory, recovering one left behind by a crashed holder (older than 60s).
function acquireLock(lock) {
  try {
    mkdirSync(lock)
    return true
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
  const stat = lstatSync(lock, { throwIfNoEntry: false })
  if (!stat || Date.now() - stat.mtimeMs <= 60_000) return false
  try {
    rmdirSync(lock)
  } catch (error) {
    if (error.code !== 'ENOENT') return false
  }
  try {
    mkdirSync(lock)
    return true
  } catch (error) {
    if (error.code === 'EEXIST') return false
    throw error
  }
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
  if (!acquireLock(lock)) return { cancelled: false, reason: 'locked' }

  try {
    const state = readState(file)
    if (state?.status !== 'active') return { cancelled: false, reason: 'not_found' }
    state.status = 'cancelled'
    writeStateAtomic(file, state)
    return { cancelled: true, id: targetId }
  } finally {
    try {
      rmdirSync(lock)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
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
  if (!acquireLock(lock)) return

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
    try {
      rmdirSync(lock)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }
}
