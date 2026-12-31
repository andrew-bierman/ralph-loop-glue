import { randomUUID } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const home = homedir()
const adapters = dirname(fileURLToPath(import.meta.url))
const paths = {
  claude: process.env.CLAUDE_CONFIG_DIR || join(home, '.claude'),
  codex: process.env.CODEX_HOME || join(home, '.codex'),
  opencode: process.env.OPENCODE_CONFIG_DIR || join(process.env.XDG_CONFIG_HOME || join(home, '.config'), 'opencode'),
  pi: process.env.PI_CODING_AGENT_DIR || join(home, '.pi', 'agent'),
  gemini: process.env.GEMINI_CONFIG_DIR || process.env.GEMINI_CLI_HOME || join(home, '.gemini'),
}
const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const force = args.includes('--force')
const statusOnly = args.includes('--status')
const uninstall = args.includes('--uninstall')
const selected = args.filter(arg => !arg.startsWith('--'))

function usage() {
  console.log('Usage: bun setup.mjs [--dry-run] [--force] [--status] [--uninstall] [claude codex opencode pi gemini]')
  console.log('With no harness names, configure harnesses with an existing user config directory.')
  console.log('--status reports configuration health without writing; --uninstall removes Ralph hooks/files; --force overwrites conflicting files.')
}

const stripBom = text => typeof text === 'string' && text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
const isPlainObject = value => typeof value === 'object' && value !== null && !Array.isArray(value)
const isDirectory = path => { try { return statSync(path).isDirectory() } catch { return false } }
const HOOK_EVENTS = { claude: ['UserPromptSubmit', 'Stop'], codex: ['UserPromptSubmit', 'Stop'], gemini: ['BeforeAgent', 'AfterAgent'] }

function write(path, content, before) {
  if (content === before) return console.log('current ' + path)
  console.log((dryRun ? 'would configure ' : 'configure ') + path)
  if (dryRun) return
  mkdirSync(dirname(path), { recursive: true })
  const mode = before === undefined ? 0o600 : lstatSync(path).mode & 0o777
  const stage = path + '.' + randomUUID()
  try {
    writeFileSync(stage, content, { flag: 'wx', mode })
    chmodSync(stage, mode)
    if (before !== undefined) copyFileSync(path, path + '.before-ralph-loop-glue-' + randomUUID())
    renameSync(stage, path)
    chmodSync(path, mode)
  } finally {
    rmSync(stage, { force: true })
  }
}

function read(path) {
  const info = lstatSync(path, { throwIfNoEntry: false })
  if (!info) return undefined
  if (!info.isFile()) throw Error('Expected a regular file at ' + path)
  return readFileSync(path, 'utf8')
}

function installFile(path, content) {
  const before = read(path)
  if (before !== undefined && before !== content && !force) throw Error('Already exists with different content: ' + path)
  write(path, content, before)
}

// Quote for the shell that runs the hook: POSIX single quotes keep `$`, backticks and `\` literal; Windows keeps JSON-style double quotes.
const shellQuote = value => process.platform === 'win32' ? JSON.stringify(value) : "'" + value.replaceAll("'", "'\\''") + "'"

function isRalphHook(hook, harness, command, script, quotedScript) {
  return typeof hook?.command === 'string' &&
    (hook.command === command || ((hook.command.includes(quotedScript) || hook.command.includes(script)) && hook.command.trimEnd().endsWith(' ' + harness)))
}

function parseHookConfig(before) {
  if (before === undefined) return { hooks: {} }
  const config = JSON.parse(stripBom(before))
  if (!isPlainObject(config)) return { hooks: {} }
  if (!isPlainObject(config.hooks)) config.hooks = {}
  return config
}

function addHooks(harness, filename, ...events) {
  const path = join(paths[harness], filename)
  const before = read(path)
  const config = parseHookConfig(before)
  const hooks = config.hooks
  const script = join(adapters, 'stop.mjs')
  const quotedScript = shellQuote(script)
  const command = [process.execPath, script].map(shellQuote).join(' ') + ' ' + harness
  let changed = false
  for (const event of events) {
    if (!Array.isArray(hooks[event])) hooks[event] = []
    const groups = hooks[event]
    const present = groups.some(group => Array.isArray(group?.hooks) && group.hooks.some(hook => isRalphHook(hook, harness, command, script, quotedScript)))
    if (present) continue
    groups.push({ hooks: [{ type: 'command', command }] })
    changed = true
  }
  if (!changed) return console.log('current ' + path)
  write(path, JSON.stringify(config, null, 2) + '\n', before)
}

function parseJsonc(text) {
  text = stripBom(text)
  if (typeof Bun !== 'undefined' && typeof Bun.JSONC?.parse === 'function') {
    return Bun.JSONC.parse(text)
  }
  let noComments = ''
  let inString = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inString) {
      if (ch === '\\' && i + 1 < text.length) {
        noComments += ch + text[++i]
      } else {
        if (ch === '"') inString = false
        noComments += ch
      }
      continue
    }
    if (ch === '"') {
      inString = true
      noComments += ch
    } else if (ch === '/' && text[i + 1] === '/') {
      i += 2
      while (i < text.length && text[i] !== '\n' && text[i] !== '\r') i++
      if (i < text.length) noComments += text[i]
    } else if (ch === '/' && text[i + 1] === '*') {
      i += 2
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++
      i++
      noComments += ' '
    } else {
      noComments += ch
    }
  }
  let clean = ''
  inString = false
  for (let i = 0; i < noComments.length; i++) {
    const ch = noComments[i]
    if (inString) {
      if (ch === '\\' && i + 1 < noComments.length) {
        clean += ch + noComments[++i]
      } else {
        if (ch === '"') inString = false
        clean += ch
      }
      continue
    }
    if (ch === '"') {
      inString = true
      clean += ch
    } else if (ch === ',') {
      let j = i + 1
      while (j < noComments.length && /\s/.test(noComments[j])) j++
      if (noComments[j] === '}' || noComments[j] === ']') continue
      clean += ch
    } else {
      clean += ch
    }
  }
  return JSON.parse(clean)
}

function isRegisteredPlugin(entry, plugin) {
  if (typeof entry !== 'string') return false
  let value = entry.trim()
  if (value.startsWith('file://')) {
    try { value = fileURLToPath(value) } catch { value = value.slice('file://'.length) }
  }
  if (value.endsWith('/index.js')) value = value.slice(0, -'/index.js'.length)
  return value.replace(/\/+$/, '') === plugin.replace(/\/+$/, '')
}

function configure(harness) {
  const root = paths[harness]
  switch (harness) {
    case 'claude': return addHooks(harness, 'settings.json', 'UserPromptSubmit', 'Stop')
    case 'codex': return addHooks(harness, 'hooks.json', 'UserPromptSubmit', 'Stop')
    case 'gemini':
      installFile(join(root, 'commands', 'ralph-loop-glue.toml'), readFileSync(join(adapters, 'gemini-command.toml'), 'utf8'))
      return addHooks(harness, 'settings.json', 'BeforeAgent', 'AfterAgent')
    case 'pi':
      return installFile(join(root, 'extensions', 'ralph-loop-glue.ts'), 'export { default } from ' + JSON.stringify(join(adapters, 'pi.mjs')) + '\n')
    case 'opencode': {
      const plugin = join(adapters, 'opencode')
      installFile(join(root, 'commands', 'ralph-loop-glue.md'), readFileSync(join(adapters, 'opencode-command.md'), 'utf8'))
      const configured = ['opencode.json', 'opencode.jsonc'].some(name => {
        const config = read(join(root, name))
        const plugins = config && parseJsonc(config)?.plugins
        return Array.isArray(plugins) && plugins.some(entry => isRegisteredPlugin(entry, plugin))
      })
      if (!configured) {
        installFile(join(root, 'plugins', 'ralph-loop-glue.js'), 'export { default } from ' + JSON.stringify(pathToFileURL(join(plugin, 'index.js')).href) + '\n')
      }
    }
  }
}

function hookEventsFor(harness) {
  return HOOK_EVENTS[harness] || []
}

function hasRalphHook(config, harness, event) {
  const script = join(adapters, 'stop.mjs')
  const quotedScript = shellQuote(script)
  const command = [process.execPath, script].map(shellQuote).join(' ') + ' ' + harness
  const groups = config?.hooks?.[event]
  return Array.isArray(groups) && groups.some(group => Array.isArray(group?.hooks) && group.hooks.some(hook => isRalphHook(hook, harness, command, script, quotedScript)))
}

function harnessStatus(harness) {
  const root = paths[harness]
  try {
    if (hookEventsFor(harness).length) {
      const filename = harness === 'codex' ? 'hooks.json' : 'settings.json'
      const before = read(join(root, filename))
      if (before === undefined) return 'not configured'
      const config = parseHookConfig(before)
      const present = hookEventsFor(harness).filter(event => hasRalphHook(config, harness, event)).length
      const configured = present === hookEventsFor(harness).length && (harness !== 'gemini' || existsSync(join(root, 'commands', 'ralph-loop-glue.toml')))
      return configured ? 'configured' : present ? 'partial' : 'not configured'
    }
    if (harness === 'pi') return existsSync(join(root, 'extensions', 'ralph-loop-glue.ts')) ? 'configured' : 'not configured'
    if (harness === 'opencode') {
      const hasCommand = existsSync(join(root, 'commands', 'ralph-loop-glue.md'))
      const plugin = join(adapters, 'opencode')
      const registered = ['opencode.json', 'opencode.jsonc'].some(name => {
        try {
          const config = read(join(root, name))
          const plugins = config && parseJsonc(config)?.plugins
          return Array.isArray(plugins) && plugins.some(entry => isRegisteredPlugin(entry, plugin))
        } catch { return false }
      })
      const hasPlugin = registered || existsSync(join(root, 'plugins', 'ralph-loop-glue.js'))
      return hasCommand && hasPlugin ? 'configured' : hasCommand || hasPlugin ? 'partial' : 'not configured'
    }
    if (harness === 'gemini') {
      const hasCommand = existsSync(join(root, 'commands', 'ralph-loop-glue.toml'))
      const before = read(join(root, 'settings.json'))
      let hasHooks = false
      if (before !== undefined) { try { hasHooks = hookEventsFor(harness).every(event => hasRalphHook(parseHookConfig(before), harness, event)) } catch { hasHooks = false } }
      return hasCommand && hasHooks ? 'configured' : hasCommand || hasHooks ? 'partial' : 'not configured'
    }
  } catch { return 'not configured' }
  return 'not configured'
}

function removeFile(path) {
  if (!existsSync(path)) return console.log('current ' + path)
  if (dryRun) return console.log('would uninstall ' + path)
  rmSync(path, { force: true })
  console.log('uninstall ' + path)
}

function uninstallHooks(harness, filename) {
  const path = join(paths[harness], filename)
  const before = read(path)
  if (before === undefined) return console.log('current ' + path)
  const config = parseHookConfig(before)
  const script = join(adapters, 'stop.mjs')
  const quotedScript = shellQuote(script)
  const command = [process.execPath, script].map(shellQuote).join(' ') + ' ' + harness
  let changed = false
  for (const event of hookEventsFor(harness)) {
    if (!Array.isArray(config.hooks?.[event])) continue
    const kept = []
    for (const group of config.hooks[event]) {
      if (!isPlainObject(group) || !Array.isArray(group.hooks)) { kept.push(group); continue }
      const remaining = group.hooks.filter(hook => !isRalphHook(hook, harness, command, script, quotedScript))
      if (remaining.length !== group.hooks.length) changed = true
      if (remaining.length) kept.push({ ...group, hooks: remaining })
    }
    if (kept.length !== config.hooks[event].length || kept.some((g, i) => g !== config.hooks[event][i])) changed = true
    if (kept.length) config.hooks[event] = kept; else delete config.hooks[event]
  }
  if (!changed) return console.log('current ' + path)
  if (isPlainObject(config.hooks) && Object.keys(config.hooks).length === 0) delete config.hooks
  if (dryRun) return console.log('would uninstall ' + path)
  write(path, JSON.stringify(config, null, 2) + '\n', before)
}

function uninstallHarness(harness) {
  const root = paths[harness]
  switch (harness) {
    case 'claude': return uninstallHooks(harness, 'settings.json')
    case 'codex': return uninstallHooks(harness, 'hooks.json')
    case 'gemini':
      uninstallHooks(harness, 'settings.json')
      return removeFile(join(root, 'commands', 'ralph-loop-glue.toml'))
    case 'pi': return removeFile(join(root, 'extensions', 'ralph-loop-glue.ts'))
    case 'opencode':
      removeFile(join(root, 'commands', 'ralph-loop-glue.md'))
      return removeFile(join(root, 'plugins', 'ralph-loop-glue.js'))
  }
}

if (args.some(arg => arg.startsWith('--') && !['--dry-run', '--force', '--status', '--uninstall', '--help'].includes(arg))) {
  usage()
  process.exitCode = 1
} else if (args.includes('--help') || args.includes('-h')) {
  usage()
} else if (selected.some(name => !Object.hasOwn(paths, name))) {
  usage()
  process.exitCode = 1
} else if (statusOnly) {
  const targets = selected.length ? [...new Set(selected)] : Object.keys(paths)
  for (const harness of targets) {
    const state = harnessStatus(harness)
    console.log(harness + ': ' + state)
    if (state !== 'configured') process.exitCode = 1
  }
} else if (uninstall) {
  const targets = selected.length ? [...new Set(selected)] : Object.keys(paths).filter(name => isDirectory(paths[name]))
  if (!targets.length) usage()
  for (const harness of targets) {
    try { uninstallHarness(harness) } catch (error) { console.error(harness + ': ' + error.message); process.exitCode = 1 }
  }
} else {
  const targets = selected.length ? [...new Set(selected)] : Object.keys(paths).filter(name => isDirectory(paths[name]))
  if (!targets.length) usage()
  for (const harness of targets) {
    try {
      configure(harness)
    } catch (error) {
      console.error(harness + ': ' + error.message)
      process.exitCode = 1
    }
  }
}
