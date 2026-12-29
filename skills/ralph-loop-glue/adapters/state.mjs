import { resolve } from 'node:path'
import {
  cancelRun,
  getRun,
  listActiveRuns,
  listRuns,
  parseRalphArgs,
  pruneStaleArtifacts,
  resumeRun,
  startRun,
} from './core.mjs'

function usage() {
  console.log([
    'Usage: bun state.mjs <command> [options]',
    '',
    'Commands:',
    '  start <prompt...> [--max-iterations <n>] [--completion-promise "<phrase>"] [--owner <owner>] [--cwd <dir>] [--json]',
    '  resume <run-id> [--max-iterations <n>] [--owner <owner>] [--cwd <dir>] [--json]',
    '  cancel [run-id] [--cwd <dir>] [--json]',
    '  list [--all | --status <status>] [--cwd <dir>] [--json]',
    '  status [run-id] [--cwd <dir>] [--json]',
    '  prune [--max-age-ms <ms>] [--prune-terminal-ms <ms>] [--dry-run] [--cwd <dir>] [--json]',
  ].join('\n'))
}

function parseNonNegativeInt(raw, flag) {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) {
    throw new Error(`Invalid ${flag} value: ${raw}`)
  }
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`Invalid ${flag} value: ${raw}`)
  }
  return value
}

function extractGlobalFlags(argv) {
  let cwd = process.cwd()
  let json = false
  let owner
  let all = false
  let statusFilter
  let dryRun = false
  let maxAgeMs
  let pruneTerminalMs
  const rest = []
  let endOfOptions = false

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]
    if (!endOfOptions && token === '--') {
      endOfOptions = true
      rest.push(token)
      continue
    }
    if (!endOfOptions && (token === '--cwd' || token.startsWith('--cwd='))) {
      const value = token === '--cwd' ? argv[++i] : token.slice('--cwd='.length)
      if (!value) throw new Error('Missing value for --cwd')
      cwd = resolve(value)
      continue
    }
    if (!endOfOptions && token === '--json') {
      json = true
      continue
    }
    if (!endOfOptions && (token === '--owner' || token.startsWith('--owner='))) {
      const value = token === '--owner' ? argv[++i] : token.slice('--owner='.length)
      if (!value) throw new Error('Missing value for --owner')
      owner = value
      continue
    }
    if (!endOfOptions && token === '--all') {
      all = true
      continue
    }
    if (!endOfOptions && (token === '--status' || token.startsWith('--status='))) {
      const value = token === '--status' ? argv[++i] : token.slice('--status='.length)
      if (!value) throw new Error('Missing value for --status')
      statusFilter = value
      continue
    }
    if (!endOfOptions && token === '--dry-run') {
      dryRun = true
      continue
    }
    if (!endOfOptions && (token === '--max-age-ms' || token.startsWith('--max-age-ms='))) {
      const value = token === '--max-age-ms' ? argv[++i] : token.slice('--max-age-ms='.length)
      maxAgeMs = parseNonNegativeInt(value, '--max-age-ms')
      continue
    }
    if (!endOfOptions && (token === '--prune-terminal-ms' || token.startsWith('--prune-terminal-ms='))) {
      const value = token === '--prune-terminal-ms' ? argv[++i] : token.slice('--prune-terminal-ms='.length)
      pruneTerminalMs = parseNonNegativeInt(value, '--prune-terminal-ms')
      continue
    }
    rest.push(token)
  }

  return { cwd, json, owner, all, statusFilter, dryRun, maxAgeMs, pruneTerminalMs, rest }
}

function output(payload, humanLines, json) {
  if (json) {
    console.log(JSON.stringify(payload, null, 2))
  } else {
    for (const line of humanLines) console.log(line)
  }
}

function fail(payload, message, json) {
  if (json) {
    console.log(JSON.stringify(payload, null, 2))
  } else {
    console.error(message)
  }
  process.exitCode = 1
}

function formatRunSummary(run) {
  const cap = run.limit ? `/${run.limit}` : ' (unlimited)'
  const ownerPart = run.owner ? ` owner=${run.owner}` : ''
  const promisePart = run.completionPromise ? ` promise=${JSON.stringify(run.completionPromise)}` : ''
  return `${run.id} status=${run.status} pass=${run.iteration}${cap}${ownerPart}${promisePart}`
}

function main() {
  const argv = process.argv.slice(2)
  if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h') {
    usage()
    return
  }

  const command = argv[0]
  const flags = extractGlobalFlags(argv.slice(1))

  if (flags.rest.includes('--help') || flags.rest.includes('-h')) {
    usage()
    return
  }

  switch (command) {
    case 'start': {
      const parsed = parseRalphArgs(flags.rest)
      if (!parsed.ok || parsed.command !== 'start') {
        fail({ created: false, reason: 'invalid_options', error: parsed.error ?? 'Invalid start arguments' }, parsed.error ?? 'Invalid start arguments', flags.json)
        return
      }
      const result = startRun(flags.cwd, {
        prompt: parsed.prompt,
        limit: parsed.limit,
        completionPromise: parsed.completionPromise,
        ...(flags.owner !== undefined ? { owner: flags.owner, boundAtStart: true } : {}),
      })
      if (!result.created) {
        fail(result, result.error ?? `Failed to start run (${result.reason})`, flags.json)
        return
      }
      output(result, [`started ${formatRunSummary({ ...result.state, id: result.id })}`], flags.json)
      return
    }

    case 'resume': {
      const parsed = parseRalphArgs(['resume', ...flags.rest])
      if (!parsed.ok || parsed.command !== 'resume') {
        fail({ resumed: false, reason: 'invalid_options', error: parsed.error ?? 'Invalid resume arguments' }, parsed.error ?? 'Invalid resume arguments', flags.json)
        return
      }
      const result = resumeRun(flags.cwd, parsed.runId, {
        ...(flags.owner !== undefined ? { owner: flags.owner } : {}),
        ...(parsed.limit !== undefined ? { limit: parsed.limit } : {}),
      })
      if (!result.resumed) {
        const msg = result.reason === 'limit_exhausted'
          ? `Run ${parsed.runId} is exhausted at pass ${result.iteration}/${result.limit}; pass --max-iterations with 0 or a limit above ${result.iteration}.`
          : result.error ?? `Failed to resume run ${parsed.runId} (${result.reason})`
        fail(result, msg, flags.json)
        return
      }
      output(result, [`resumed ${formatRunSummary({ ...result.state, id: result.id })}`], flags.json)
      return
    }

    case 'cancel': {
      const parsed = parseRalphArgs(['cancel', ...flags.rest])
      if (!parsed.ok || parsed.command !== 'cancel') {
        fail({ cancelled: false, reason: 'invalid_options', error: parsed.error ?? 'Invalid cancel arguments' }, parsed.error ?? 'Invalid cancel arguments', flags.json)
        return
      }
      const before = parsed.runId ? getRun(flags.cwd, parsed.runId) : (listActiveRuns(flags.cwd).length === 1 ? listActiveRuns(flags.cwd)[0] : undefined)
      const result = cancelRun(flags.cwd, parsed.runId)
      if (!result.cancelled) {
        const msg = result.reason === 'ambiguous'
          ? `Multiple active runs found (${result.activeIds.join(', ')}); pass a run ID to cancel.`
          : `Unable to cancel run (${result.reason})`
        fail(result, msg, flags.json)
        return
      }
      const passInfo = before?.iteration ? ` at pass ${before.iteration}` : ''
      output(
        before?.iteration ? { ...result, iteration: before.iteration } : result,
        [`cancelled ${result.id}${passInfo}`],
        flags.json,
      )
      return
    }

    case 'list': {
      if (flags.rest.length > 0) {
        fail({ error: `Unexpected arguments: ${flags.rest.join(' ')}` }, `Unexpected arguments: ${flags.rest.join(' ')}`, flags.json)
        return
      }
      const runs = flags.statusFilter
        ? listRuns(flags.cwd, { status: flags.statusFilter })
        : flags.all
          ? listRuns(flags.cwd)
          : listActiveRuns(flags.cwd)
      output(
        { runs },
        runs.length ? runs.map(formatRunSummary) : ['no matching runs'],
        flags.json,
      )
      return
    }

    case 'status': {
      if (flags.rest.length > 1) {
        fail({ error: 'Usage: status [run-id]' }, 'Usage: status [run-id]', flags.json)
        return
      }
      if (flags.rest.length === 1) {
        const run = getRun(flags.cwd, flags.rest[0])
        if (!run) {
          fail({ found: false, id: flags.rest[0] }, `Run not found: ${flags.rest[0]}`, flags.json)
          return
        }
        output({ found: true, run }, [formatRunSummary(run)], flags.json)
        return
      }
      const runs = listActiveRuns(flags.cwd)
      output(
        { activeRuns: runs },
        runs.length ? runs.map(formatRunSummary) : ['no active runs'],
        flags.json,
      )
      return
    }

    case 'prune': {
      if (flags.rest.length > 0) {
        fail({ error: `Unexpected arguments: ${flags.rest.join(' ')}` }, `Unexpected arguments: ${flags.rest.join(' ')}`, flags.json)
        return
      }
      const result = pruneStaleArtifacts(flags.cwd, {
        ...(flags.maxAgeMs !== undefined ? { maxAgeMs: flags.maxAgeMs } : {}),
        ...(flags.pruneTerminalMs !== undefined ? { pruneTerminalOlderThanMs: flags.pruneTerminalMs } : {}),
        dryRun: flags.dryRun,
      })
      const verb = flags.dryRun ? 'would remove' : 'removed'
      output(
        result,
        [`${verb}: ${result.removedLocks.length} lock(s), ${result.removedStaging.length} staging file(s), ${result.removedRuns.length} terminal run(s)`],
        flags.json,
      )
      return
    }

    default:
      fail({ error: `Unknown command: ${command}` }, `Unknown command: ${command}`, flags.json)
      if (!flags.json) usage()
  }
}

try {
  main()
} catch (error) {
  console.error(error?.message ?? String(error))
  process.exitCode = 1
}
