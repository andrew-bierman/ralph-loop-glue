import { chmodSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { randomBytes, randomUUID } from 'node:crypto'
import { isAbsolute, join } from 'node:path'

const marker = /^\[ralph:([a-f0-9]{32}):([1-9]\d*):(retry|done|blocked)\]$/
const runFilePattern = /^[a-f0-9]{32}\.json$/
const runIdPattern = /^[a-f0-9]{32}$/
const stagingFilePattern = /^[a-f0-9]{32}\.json\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const lockEntryPattern = /^[a-f0-9]{32}\.json\.lock(?:\.recover)?$/
const validStatuses = new Set(['active', 'done', 'blocked', 'cancelled', 'exhausted'])
const terminalStatuses = new Set(['done', 'blocked', 'cancelled', 'exhausted'])
const lockStaleMs = 60_000
const lockRetryAttempts = 5
const lockRetryDelayMs = 50
const sleepBuffer = new Int32Array(new SharedArrayBuffer(4))

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const normalizePromise = text => text.trim().replace(/\s+/g, ' ')
const sleepSync = ms => Atomics.wait(sleepBuffer, 0, 0, ms)

function readDirSafe(directory) {
  try {
    return readdirSync(directory, { withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return []
    throw error
  }
}

function readState(file) {
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) return
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    return isPlainObject(parsed) ? parsed : undefined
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

function ensureRalphDirectory(cwd) {
  const directory = join(cwd, '.ralph')
  const stat = lstatSync(directory, { throwIfNoEntry: false })
  if (stat) {
    if (!stat.isDirectory()) return undefined
    return directory
  }
  mkdirSync(directory, { mode: 0o700 })
  chmodSync(directory, 0o700)
  return directory
}

// Take the per-run lock directory with an ownership token, serializing stale-lock recovery (> 60s).
function tryAcquireLock(lock) {
  const token = randomUUID()
  const claim = () => {
    mkdirSync(lock, { mode: 0o700 })
    try {
      chmodSync(lock, 0o700)
      const ownerFile = join(lock, 'owner')
      writeFileSync(ownerFile, token, { mode: 0o600, flag: 'wx' })
      chmodSync(ownerFile, 0o600)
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
  if (!stat) {
    try {
      return claim()
    } catch (retryError) {
      if (retryError.code === 'EEXIST') return undefined
      throw retryError
    }
  }
  if (Date.now() - stat.mtimeMs <= lockStaleMs) return undefined

  const recover = lock + '.recover'
  try {
    mkdirSync(recover, { mode: 0o700 })
    chmodSync(recover, 0o700)
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    const recoverStat = lstatSync(recover, { throwIfNoEntry: false })
    if (!recoverStat || Date.now() - recoverStat.mtimeMs <= lockStaleMs) return undefined
    try {
      rmSync(recover, { recursive: true, force: true })
      mkdirSync(recover, { mode: 0o700 })
      chmodSync(recover, 0o700)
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
  const ownerFile = join(lock, 'owner')
  if (!lstatSync(ownerFile, { throwIfNoEntry: false })?.isFile()) return
  try {
    if (readFileSync(ownerFile, 'utf8') !== token) return
  } catch (error) {
    if (error.code === 'ENOENT') return
    throw error
  }
  rmSync(lock, { recursive: true, force: true })
}

function findActiveRun(directory, session, continuing) {
  const matches = []
  for (const entry of readDirSafe(directory)) {
    if (!entry.isFile() || !runFilePattern.test(entry.name)) continue
    const state = readState(join(directory, entry.name))
    if (state?.status === 'active' && state.owner === session && (continuing || state.boundAtStart === true)) matches.push(entry.name.slice(0, -5))
  }
  return matches.length === 1 ? matches[0] : undefined
}

function tokenizeCommand(text) {
  const tokens = []
  let current = ''
  let quote = null
  let hasToken = false

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quote) {
      if (ch === quote) {
        quote = null
      } else if (quote === '"' && ch === '\\' && i + 1 < text.length && (text[i + 1] === '"' || text[i + 1] === '\\')) {
        current += text[++i]
      } else {
        current += ch
      }
      continue
    }
    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current)
        current = ''
        hasToken = false
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      hasToken = true
      continue
    }
    if (ch === '\\' && i + 1 < text.length) {
      current += text[++i]
      hasToken = true
      continue
    }
    current += ch
    hasToken = true
  }

  if (quote) return { ok: false, error: `Unterminated ${quote} quote` }
  if (hasToken) tokens.push(current)
  return { ok: true, tokens }
}

function parseNonNegativeSafeInt(raw) {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return undefined
  const parsed = Number(raw)
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined
}

function isValidCompletionPromise(value) {
  return typeof value === 'string' && value.trim().length > 0 && !/[<>\r\n]/.test(value)
}

export function generateRunId() {
  return randomBytes(16).toString('hex')
}

export function validateState(state) {
  const errors = []
  if (!isPlainObject(state)) {
    return { valid: false, errors: ['State must be a JSON object'] }
  }
  if (typeof state.prompt !== 'string' || !state.prompt.trim()) {
    errors.push('prompt must be a non-empty string')
  }
  if (!Number.isSafeInteger(state.iteration) || state.iteration < 1) {
    errors.push('iteration must be a positive safe integer')
  }
  if (!Number.isSafeInteger(state.limit) || state.limit < 0) {
    errors.push('limit must be a nonnegative safe integer')
  } else if (Number.isSafeInteger(state.iteration) && state.iteration >= 1 && state.limit !== 0 && state.limit < state.iteration) {
    errors.push('limit must be 0 or greater than or equal to iteration')
  }
  if (!validStatuses.has(state.status)) {
    errors.push('status must be one of: active, done, blocked, cancelled, exhausted')
  }
  if (state.owner !== undefined && (typeof state.owner !== 'string' || !state.owner)) {
    errors.push('owner must be a non-empty string when present')
  }
  if (state.boundAtStart !== undefined) {
    if (typeof state.boundAtStart !== 'boolean') {
      errors.push('boundAtStart must be a boolean when present')
    } else if (state.boundAtStart === true && (typeof state.owner !== 'string' || !state.owner)) {
      errors.push('boundAtStart requires a non-empty owner')
    }
  }
  if (state.completionPromise !== undefined && !isValidCompletionPromise(state.completionPromise)) {
    errors.push('completionPromise must be a non-empty single-line string without angle brackets')
  }
  return { valid: errors.length === 0, errors }
}

export function parseRalphArgs(input) {
  let tokens
  if (Array.isArray(input)) {
    if (!input.every(item => typeof item === 'string')) {
      return { ok: false, error: 'All argument tokens must be strings' }
    }
    tokens = input
  } else if (typeof input === 'string') {
    const split = tokenizeCommand(input)
    if (!split.ok) return split
    tokens = split.tokens
  } else {
    return { ok: false, error: 'Arguments must be a string or string array' }
  }

  let limit
  let completionPromise
  const positionals = []
  let endOfOptions = false

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (!endOfOptions && token === '--') {
      endOfOptions = true
      continue
    }
    if (!endOfOptions && (token === '--help' || token === '-h')) {
      return { ok: true, command: 'help' }
    }
    if (!endOfOptions && (token === '--max-iterations' || token.startsWith('--max-iterations='))) {
      const raw = token === '--max-iterations' ? tokens[++i] : token.slice('--max-iterations='.length)
      if (raw === undefined) return { ok: false, error: 'Missing value for --max-iterations' }
      const parsed = parseNonNegativeSafeInt(raw)
      if (parsed === undefined) return { ok: false, error: `Invalid --max-iterations value: ${raw}` }
      limit = parsed
      continue
    }
    if (!endOfOptions && (token === '--completion-promise' || token.startsWith('--completion-promise='))) {
      const raw = token === '--completion-promise' ? tokens[++i] : token.slice('--completion-promise='.length)
      if (raw === undefined) return { ok: false, error: 'Missing value for --completion-promise' }
      if (!isValidCompletionPromise(raw)) {
        return { ok: false, error: 'Invalid --completion-promise: must be a non-empty single-line string without angle brackets' }
      }
      completionPromise = raw
      continue
    }
    if (!endOfOptions && token.startsWith('-')) {
      return { ok: false, error: `Unknown option: ${token}` }
    }
    positionals.push(token)
  }

  if (positionals.length === 0) {
    return { ok: false, error: 'Missing task prompt or subcommand' }
  }

  const head = positionals[0]
  if (head === 'cancel' && limit === undefined && completionPromise === undefined) {
    if (positionals.length > 2) {
      return { ok: false, error: 'Usage: cancel [run-id]' }
    }
    const runId = positionals[1]
    if (runId !== undefined && !runIdPattern.test(runId)) {
      return { ok: false, error: `Invalid run ID: ${runId}` }
    }
    return { ok: true, command: 'cancel', runId }
  }

  if (head === 'resume' && completionPromise === undefined) {
    if (positionals.length !== 2) {
      return { ok: false, error: 'Usage: resume <run-id> [--max-iterations <n>]' }
    }
    const runId = positionals[1]
    if (!runIdPattern.test(runId)) {
      return { ok: false, error: `Invalid run ID: ${runId}` }
    }
    return { ok: true, command: 'resume', runId, limit }
  }

  if (head === 'setup' && limit === undefined && completionPromise === undefined) {
    return { ok: true, command: 'setup', targets: positionals.slice(1) }
  }

  const prompt = positionals.join(' ').trim()
  if (!prompt) {
    return { ok: false, error: 'Prompt must be non-empty' }
  }
  return {
    ok: true,
    command: 'start',
    prompt,
    limit: limit ?? 0,
    ...(completionPromise !== undefined ? { completionPromise } : {}),
  }
}

export function getRun(cwd, runId) {
  if (typeof cwd !== 'string' || !isAbsolute(cwd)) return undefined
  if (typeof runId !== 'string' || !runIdPattern.test(runId)) return undefined
  const directory = join(cwd, '.ralph')
  if (!lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()) return undefined
  const state = readState(join(directory, runId + '.json'))
  if (!state) return undefined
  return { ...state, id: runId }
}

export function listRuns(cwd, { status } = {}) {
  if (typeof cwd !== 'string' || !isAbsolute(cwd)) return []
  const directory = join(cwd, '.ralph')
  if (!lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()) return []

  const filterSet = status === undefined
    ? undefined
    : typeof status === 'string'
      ? new Set([status])
      : status instanceof Set
        ? status
        : Array.isArray(status)
          ? new Set(status)
          : undefined

  const runs = []
  for (const entry of readDirSafe(directory)) {
    if (!entry.isFile() || !runFilePattern.test(entry.name)) continue
    const state = readState(join(directory, entry.name))
    if (!state) continue
    if (filterSet && !filterSet.has(state.status)) continue
    runs.push({ ...state, id: entry.name.slice(0, -5) })
  }
  return runs.sort((a, b) => a.id.localeCompare(b.id))
}

export function listActiveRuns(cwd) {
  return listRuns(cwd, { status: 'active' })
}

export function startRun(cwd, options = {}) {
  if (typeof cwd !== 'string' || !isAbsolute(cwd)) {
    return { created: false, reason: 'invalid_cwd', error: 'cwd must be an absolute path' }
  }
  if (!isPlainObject(options)) {
    return { created: false, reason: 'invalid_options', error: 'options must be an object' }
  }

  const { prompt, limit = 0, completionPromise, owner, boundAtStart, runId } = options
  if (typeof prompt !== 'string' || !prompt.trim()) {
    return { created: false, reason: 'invalid_options', error: 'prompt must be a non-empty string' }
  }
  if (!Number.isSafeInteger(limit) || limit < 0) {
    return { created: false, reason: 'invalid_options', error: 'limit must be a nonnegative safe integer' }
  }
  if (completionPromise !== undefined && !isValidCompletionPromise(completionPromise)) {
    return { created: false, reason: 'invalid_options', error: 'completionPromise must be a non-empty single-line string without angle brackets' }
  }
  if (owner !== undefined && (typeof owner !== 'string' || !owner)) {
    return { created: false, reason: 'invalid_options', error: 'owner must be a non-empty string when provided' }
  }
  if (boundAtStart !== undefined && typeof boundAtStart !== 'boolean') {
    return { created: false, reason: 'invalid_options', error: 'boundAtStart must be a boolean when provided' }
  }
  if (boundAtStart === true && !owner) {
    return { created: false, reason: 'invalid_options', error: 'boundAtStart requires a non-empty owner' }
  }
  if (runId !== undefined && (typeof runId !== 'string' || !runIdPattern.test(runId))) {
    return { created: false, reason: 'invalid_options', error: 'runId must be a 32-character lowercase hex string' }
  }

  const directory = ensureRalphDirectory(cwd)
  if (!directory) {
    return { created: false, reason: 'invalid_directory', error: '.ralph must be a real directory' }
  }

  const id = runId ?? generateRunId()
  const file = join(directory, id + '.json')
  const lock = file + '.lock'
  const token = acquireLock(lock, { wait: true })
  if (!token) return { created: false, reason: 'locked', id }

  try {
    if (lstatSync(file, { throwIfNoEntry: false })) {
      return { created: false, reason: 'already_exists', id }
    }
    const state = {
      prompt,
      iteration: 1,
      limit,
      status: 'active',
      ...(completionPromise !== undefined ? { completionPromise } : {}),
      ...(owner !== undefined ? { owner, boundAtStart: boundAtStart ?? true } : {}),
    }
    writeStateAtomic(file, state)
    return { created: true, id, file, state }
  } finally {
    releaseLock(lock, token)
  }
}

export function resumeRun(cwd, runId, options = {}) {
  if (typeof cwd !== 'string' || !isAbsolute(cwd)) {
    return { resumed: false, reason: 'not_found' }
  }
  if (typeof runId !== 'string' || !runIdPattern.test(runId)) {
    return { resumed: false, reason: 'not_found' }
  }
  if (!isPlainObject(options)) {
    return { resumed: false, reason: 'invalid_options', error: 'options must be an object' }
  }

  const { owner, limit } = options
  if (owner !== undefined && owner !== null && (typeof owner !== 'string' || !owner)) {
    return { resumed: false, reason: 'invalid_options', error: 'owner must be a non-empty string when provided' }
  }
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 0)) {
    return { resumed: false, reason: 'invalid_options', error: 'limit must be a nonnegative safe integer' }
  }

  const directory = join(cwd, '.ralph')
  if (!lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()) {
    return { resumed: false, reason: 'not_found' }
  }

  const file = join(directory, runId + '.json')
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) {
    return { resumed: false, reason: 'not_found' }
  }

  const lock = file + '.lock'
  const token = acquireLock(lock, { wait: true })
  if (!token) return { resumed: false, reason: 'locked', id: runId }

  try {
    const state = readState(file)
    if (!state) return { resumed: false, reason: 'not_found' }

    const validation = validateState(state)
    if (!validation.valid) {
      return { resumed: false, reason: 'invalid_state', id: runId, errors: validation.errors }
    }

    const nextLimit = limit === undefined ? state.limit : limit
    if (state.status === 'exhausted' && nextLimit !== 0 && nextLimit <= state.iteration) {
      return { resumed: false, reason: 'limit_exhausted', id: runId, iteration: state.iteration, limit: state.limit }
    }
    if (nextLimit !== 0 && nextLimit < state.iteration) {
      return { resumed: false, reason: 'limit_too_low', id: runId, iteration: state.iteration, limit: state.limit }
    }

    const nextState = { ...state, status: 'active', limit: nextLimit }
    if (typeof owner === 'string' && owner.length > 0) {
      nextState.owner = owner
      nextState.boundAtStart = true
    } else {
      delete nextState.owner
      delete nextState.boundAtStart
    }

    writeStateAtomic(file, nextState)
    return { resumed: true, id: runId, state: nextState }
  } finally {
    releaseLock(lock, token)
  }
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
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) return { cancelled: false, reason: 'not_found' }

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

export function pruneStaleArtifacts(cwd, options = {}) {
  const empty = { removedLocks: [], removedStaging: [], removedRuns: [], skipped: [] }
  if (typeof cwd !== 'string' || !isAbsolute(cwd)) return empty
  const directory = join(cwd, '.ralph')
  if (!lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()) return empty

  const {
    maxAgeMs = lockStaleMs,
    pruneTerminalOlderThanMs,
    dryRun = false,
    now = Date.now(),
  } = options

  if (typeof maxAgeMs !== 'number' || !Number.isFinite(maxAgeMs) || maxAgeMs < 0) {
    throw new RangeError('maxAgeMs must be a nonnegative finite number')
  }
  if (
    pruneTerminalOlderThanMs !== undefined &&
    (typeof pruneTerminalOlderThanMs !== 'number' || !Number.isFinite(pruneTerminalOlderThanMs) || pruneTerminalOlderThanMs < 0)
  ) {
    throw new RangeError('pruneTerminalOlderThanMs must be a nonnegative finite number')
  }

  const removedLocks = []
  const removedStaging = []
  const removedRuns = []
  const skipped = []

  const entries = readDirSafe(directory).map(entry => entry.name).sort()
  const terminalCandidates = []

  // Pass 1: prune stale locks, stale recovery coordinators, and orphaned staging files.
  for (const name of entries) {
    const fullPath = join(directory, name)
    const stat = lstatSync(fullPath, { throwIfNoEntry: false })
    if (!stat) continue

    if (stat.isSymbolicLink()) {
      skipped.push(name)
      continue
    }

    if (lockEntryPattern.test(name)) {
      if (!stat.isDirectory()) {
        skipped.push(name)
        continue
      }
      if (now - stat.mtimeMs <= maxAgeMs) continue
      if (name.endsWith('.lock')) {
        const recoverStat = lstatSync(fullPath + '.recover', { throwIfNoEntry: false })
        if (recoverStat && now - recoverStat.mtimeMs <= maxAgeMs) {
          skipped.push(name)
          continue
        }
      }
      if (!dryRun) rmSync(fullPath, { recursive: true, force: true })
      removedLocks.push(name)
      continue
    }

    if (stagingFilePattern.test(name)) {
      if (!stat.isFile()) {
        skipped.push(name)
        continue
      }
      if (now - stat.mtimeMs <= maxAgeMs) continue
      if (!dryRun) rmSync(fullPath, { force: true })
      removedStaging.push(name)
      continue
    }

    if (pruneTerminalOlderThanMs !== undefined && runFilePattern.test(name)) {
      if (!stat.isFile()) {
        skipped.push(name)
        continue
      }
      if (now - stat.mtimeMs <= pruneTerminalOlderThanMs) continue
      terminalCandidates.push(name)
    }
  }

  // Pass 2: prune eligible old terminal run files after stale locks have been cleared.
  for (const name of terminalCandidates) {
    const fullPath = join(directory, name)
    const preview = readState(fullPath)
    if (!preview || !terminalStatuses.has(preview.status)) continue

    const id = name.slice(0, -5)
    if (dryRun) {
      removedRuns.push(id)
      continue
    }

    const lock = fullPath + '.lock'
    const token = acquireLock(lock, { wait: false })
    if (!token) {
      skipped.push(name)
      continue
    }
    try {
      const current = readState(fullPath)
      if (current && terminalStatuses.has(current.status)) {
        rmSync(fullPath, { force: true })
        removedRuns.push(id)
      }
    } finally {
      releaseLock(lock, token)
    }
  }

  return { removedLocks, removedStaging, removedRuns, skipped }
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
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) return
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
