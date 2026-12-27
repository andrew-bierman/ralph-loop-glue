import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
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
  gemini: join(home, '.gemini'),
}
const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const selected = args.filter(arg => arg !== '--dry-run')

function usage() {
  console.log('Usage: bun setup.mjs [--dry-run] [claude codex opencode pi gemini]')
  console.log('With no harness names, configure harnesses with an existing user config directory.')
}

function write(path, content, before) {
  if (content === before) return console.log('current ' + path)
  console.log((dryRun ? 'would configure ' : 'configure ') + path)
  if (dryRun) return
  mkdirSync(dirname(path), { recursive: true })
  const stage = path + '.' + randomUUID()
  try {
    writeFileSync(stage, content, { flag: 'wx', mode: before === undefined ? 0o600 : lstatSync(path).mode & 0o777 })
    if (before !== undefined) copyFileSync(path, path + '.before-ralph-loop-glue-' + randomUUID())
    renameSync(stage, path)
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
  if (before !== undefined && before !== content) throw Error('Already exists with different content: ' + path)
  write(path, content, before)
}

// Quote for the shell that runs the hook: POSIX single quotes keep `$`, backticks and `\` literal; Windows keeps JSON-style double quotes.
const shellQuote = value => process.platform === 'win32' ? JSON.stringify(value) : "'" + value.replaceAll("'", "'\\''") + "'"

function addHooks(harness, filename, ...events) {
  const path = join(paths[harness], filename)
  const before = read(path)
  const config = before === undefined ? {} : JSON.parse(before)
  const hooks = config.hooks ??= {}
  const script = join(adapters, 'stop.mjs')
  const quotedScript = shellQuote(script)
  const command = [process.execPath, script].map(shellQuote).join(' ') + ' ' + harness
  let changed = false
  for (const event of events) {
    const groups = hooks[event] ??= []
    const present = groups.some(group => group.hooks?.some(hook =>
      typeof hook.command === 'string' &&
      (hook.command === command || ((hook.command.includes(quotedScript) || hook.command.includes(script)) && hook.command.trimEnd().endsWith(' ' + harness))),
    ))
    if (present) continue
    groups.push({ hooks: [{ type: 'command', command }] })
    changed = true
  }
  if (!changed) return console.log('current ' + path)
  write(path, JSON.stringify(config, null, 2) + '\n', before)
}

function parseJsonc(text) {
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
        return Array.isArray(plugins) && plugins.includes(plugin)
      })
      if (!configured) {
        installFile(join(root, 'plugins', 'ralph-loop-glue.js'), 'export { default } from ' + JSON.stringify(pathToFileURL(join(plugin, 'index.js')).href) + '\n')
      }
    }
  }
}

if (selected.includes('--help') || selected.includes('-h')) {
  usage()
} else if (selected.some(name => !Object.hasOwn(paths, name))) {
  usage()
  process.exitCode = 1
} else {
  const targets = selected.length ? [...new Set(selected)] : Object.keys(paths).filter(name => existsSync(paths[name]))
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
