import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { test } from 'node:test'

const adaptersDir = fileURLToPath(new URL('../skills/ralph-loop-glue/adapters', import.meta.url))
const setupScript = join(adaptersDir, 'setup.mjs')
const stopScript = join(adaptersDir, 'stop.mjs')
const opencodePluginDir = join(adaptersDir, 'opencode')
const cacheRoot = join(homedir(), '.cache', 'ralph-loop-glue-tests')

function fixture(t) {
  mkdirSync(cacheRoot, { recursive: true })
  const root = mkdtempSync(join(cacheRoot, 'setup-test-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))

  const home = join(root, 'home')
  const xdg = join(root, 'xdg')
  const claude = join(root, 'claude')
  const codex = join(root, 'codex')
  const opencode = join(root, 'opencode')
  const pi = join(root, 'pi')
  const gemini = join(home, '.gemini')
  mkdirSync(home, { recursive: true })

  const env = {
    ...process.env,
    HOME: home,
    XDG_CONFIG_HOME: xdg,
    CLAUDE_CONFIG_DIR: claude,
    CODEX_HOME: codex,
    OPENCODE_CONFIG_DIR: opencode,
    PI_CODING_AGENT_DIR: pi,
  }

  const run = (...args) => spawnSync(process.execPath, [setupScript, ...args], { env, encoding: 'utf8' })

  return { root, home, xdg, dirs: { claude, codex, opencode, pi, gemini }, run }
}

function listBackups(dir, prefix) {
  if (!existsSync(dir)) return []
  return readdirSync(dir).filter(name => name.startsWith(prefix + '.before-ralph-loop-glue-'))
}

test('--help, -h, and unknown harness handling', (t) => {
  for (const flag of ['--help', '-h']) {
    const { root, xdg, dirs, run } = fixture(t)
    const res = run(flag)
    assert.equal(res.status, 0)
    assert.match(res.stdout, /Usage:/)
    assert.deepEqual(readdirSync(root), ['home'])
    assert.equal(existsSync(xdg), false)
    for (const dir of Object.values(dirs)) {
      assert.equal(existsSync(dir), false)
    }
  }

  const { root, xdg, dirs, run } = fixture(t)
  const bad = run('unknown-harness')
  assert.equal(bad.status, 1)
  assert.match(bad.stdout, /Usage:/)
  assert.deepEqual(readdirSync(root), ['home'])
  assert.equal(existsSync(xdg), false)
  for (const dir of Object.values(dirs)) {
    assert.equal(existsSync(dir), false)
  }
})

test('--dry-run reports planned changes without writing and reports current when configured', (t) => {
  const { dirs, run } = fixture(t)

  const dryUnconfigured = run('--dry-run', 'claude', 'codex', 'gemini', 'pi', 'opencode')
  assert.equal(dryUnconfigured.status, 0)
  assert.match(dryUnconfigured.stdout, /would configure .*settings\.json/)
  assert.match(dryUnconfigured.stdout, /would configure .*hooks\.json/)
  assert.match(dryUnconfigured.stdout, /would configure .*ralph-loop-glue\.toml/)
  assert.match(dryUnconfigured.stdout, /would configure .*ralph-loop-glue\.ts/)
  assert.match(dryUnconfigured.stdout, /would configure .*ralph-loop-glue\.md/)
  assert.match(dryUnconfigured.stdout, /would configure .*ralph-loop-glue\.js/)
  for (const dir of Object.values(dirs)) {
    assert.equal(existsSync(dir), false)
  }

  const apply = run('claude', 'codex', 'gemini', 'pi', 'opencode')
  assert.equal(apply.status, 0)

  const dryConfigured = run('--dry-run', 'claude', 'codex', 'gemini', 'pi', 'opencode')
  assert.equal(dryConfigured.status, 0)
  assert.doesNotMatch(dryConfigured.stdout, /would configure/)
  assert.match(dryConfigured.stdout, /current .*settings\.json/)
  assert.match(dryConfigured.stdout, /current .*hooks\.json/)
  assert.match(dryConfigured.stdout, /current .*ralph-loop-glue\.toml/)
  assert.match(dryConfigured.stdout, /current .*ralph-loop-glue\.ts/)
  assert.match(dryConfigured.stdout, /current .*ralph-loop-glue\.md/)
  assert.match(dryConfigured.stdout, /current .*ralph-loop-glue\.js/)
  assert.equal(listBackups(dirs.claude, 'settings.json').length, 0)
  assert.equal(listBackups(dirs.codex, 'hooks.json').length, 0)
  assert.equal(listBackups(dirs.gemini, 'settings.json').length, 0)
})

test('targeted harness selection deduplicates args and leaves unselected harnesses untouched', (t) => {
  const { dirs, run } = fixture(t)

  const res = run('claude', 'pi', 'claude', 'pi')
  assert.equal(res.status, 0)
  assert.equal(existsSync(join(dirs.claude, 'settings.json')), true)
  assert.equal(existsSync(join(dirs.pi, 'extensions', 'ralph-loop-glue.ts')), true)
  assert.equal(existsSync(dirs.codex), false)
  assert.equal(existsSync(dirs.opencode), false)
  assert.equal(existsSync(dirs.gemini), false)

  const configureLines = res.stdout.trim().split('\n').filter(Boolean)
  assert.equal(configureLines.length, 2)
})

test('auto-detection configures only harnesses with existing config directories', (t) => {
  const { dirs, run } = fixture(t)
  mkdirSync(dirs.codex, { recursive: true })
  mkdirSync(dirs.opencode, { recursive: true })

  const res = run()
  assert.equal(res.status, 0)
  assert.equal(existsSync(join(dirs.codex, 'hooks.json')), true)
  assert.equal(existsSync(join(dirs.opencode, 'commands', 'ralph-loop-glue.md')), true)
  assert.equal(existsSync(join(dirs.opencode, 'plugins', 'ralph-loop-glue.js')), true)
  assert.equal(existsSync(dirs.claude), false)
  assert.equal(existsSync(dirs.pi), false)
  assert.equal(existsSync(dirs.gemini), false)
})

test('merges existing configs safely, creates one backup, and is idempotent across all 5 harnesses', (t) => {
  const { dirs, run } = fixture(t)

  const hookConfigs = [
    { harness: 'claude', dir: dirs.claude, file: 'settings.json', events: ['UserPromptSubmit', 'Stop'] },
    { harness: 'codex', dir: dirs.codex, file: 'hooks.json', events: ['UserPromptSubmit', 'Stop'] },
    { harness: 'gemini', dir: dirs.gemini, file: 'settings.json', events: ['BeforeAgent', 'AfterAgent'] },
  ]

  const originals = new Map()
  for (const { harness, dir, file, events } of hookConfigs) {
    mkdirSync(dir, { recursive: true })
    const initial = JSON.stringify({
      unrelatedKey: `${harness}-value`,
      hooks: {
        PreToolUse: [{ hooks: [{ type: 'command', command: 'echo keep-me' }] }],
        [events[0]]: [{ hooks: [{ type: 'command', command: 'echo existing-hook' }] }],
      },
    }, null, 2) + '\n'
    originals.set(harness, initial)
    writeFileSync(join(dir, file), initial)
  }

  const first = run('claude', 'codex', 'gemini', 'pi', 'opencode')
  assert.equal(first.status, 0)

  const afterFirst = new Map()
  for (const { harness, dir, file, events } of hookConfigs) {
    const configPath = join(dir, file)
    const raw = readFileSync(configPath, 'utf8')
    afterFirst.set(harness, raw)

    const parsed = JSON.parse(raw)
    assert.equal(parsed.unrelatedKey, `${harness}-value`)
    assert.equal(parsed.hooks.PreToolUse.length, 1)
    assert.equal(parsed.hooks[events[0]][0].hooks[0].command, 'echo existing-hook')

    for (const event of events) {
      const ralphHooks = parsed.hooks[event].flatMap(g => g.hooks || []).filter(
        h => typeof h.command === 'string' && h.command.includes(stopScript) && h.command.endsWith(' ' + harness),
      )
      assert.equal(ralphHooks.length, 1)
    }

    const backups = listBackups(dir, file)
    assert.equal(backups.length, 1)
    assert.equal(readFileSync(join(dir, backups[0]), 'utf8'), originals.get(harness))
  }

  const second = run('claude', 'codex', 'gemini', 'pi', 'opencode')
  assert.equal(second.status, 0)
  assert.doesNotMatch(second.stdout, /(^|\n)configure /)
  assert.match(second.stdout, /current .*settings\.json/)
  assert.match(second.stdout, /current .*hooks\.json/)
  assert.match(second.stdout, /current .*ralph-loop-glue\.toml/)
  assert.match(second.stdout, /current .*ralph-loop-glue\.ts/)
  assert.match(second.stdout, /current .*ralph-loop-glue\.md/)
  assert.match(second.stdout, /current .*ralph-loop-glue\.js/)

  for (const { harness, dir, file } of hookConfigs) {
    assert.equal(readFileSync(join(dir, file), 'utf8'), afterFirst.get(harness))
    assert.equal(listBackups(dir, file).length, 1)
  }
})

test('conflict handling exits 1 without overwriting existing different files for pi, gemini, and opencode', (t) => {
  const { dirs, run } = fixture(t)

  const piExt = join(dirs.pi, 'extensions', 'ralph-loop-glue.ts')
  mkdirSync(join(dirs.pi, 'extensions'), { recursive: true })
  writeFileSync(piExt, '// custom pi extension\n')
  const piRes = run('pi')
  assert.equal(piRes.status, 1)
  assert.match(piRes.stderr, /Already exists with different content/)
  assert.equal(readFileSync(piExt, 'utf8'), '// custom pi extension\n')

  const geminiCmd = join(dirs.gemini, 'commands', 'ralph-loop-glue.toml')
  mkdirSync(join(dirs.gemini, 'commands'), { recursive: true })
  writeFileSync(geminiCmd, '# custom gemini command\n')
  const geminiRes = run('gemini')
  assert.equal(geminiRes.status, 1)
  assert.match(geminiRes.stderr, /Already exists with different content/)
  assert.equal(readFileSync(geminiCmd, 'utf8'), '# custom gemini command\n')

  const opencodeCmd = join(dirs.opencode, 'commands', 'ralph-loop-glue.md')
  mkdirSync(join(dirs.opencode, 'commands'), { recursive: true })
  writeFileSync(opencodeCmd, '# custom opencode command\n')
  const ocCmdRes = run('opencode')
  assert.equal(ocCmdRes.status, 1)
  assert.match(ocCmdRes.stderr, /Already exists with different content/)
  assert.equal(readFileSync(opencodeCmd, 'utf8'), '# custom opencode command\n')

  const { dirs: dirs2, run: run2 } = fixture(t)
  const opencodePlugin = join(dirs2.opencode, 'plugins', 'ralph-loop-glue.js')
  mkdirSync(join(dirs2.opencode, 'plugins'), { recursive: true })
  writeFileSync(opencodePlugin, '// custom opencode plugin\n')
  const ocPluginRes = run2('opencode')
  assert.equal(ocPluginRes.status, 1)
  assert.match(ocPluginRes.stderr, /Already exists with different content/)
  assert.equal(readFileSync(opencodePlugin, 'utf8'), '// custom opencode plugin\n')
})

test('opencode skips plugin file when opencode.json or opencode.jsonc already registers the plugin', (t) => {
  {
    const { dirs, run } = fixture(t)
    mkdirSync(dirs.opencode, { recursive: true })
    writeFileSync(join(dirs.opencode, 'opencode.json'), JSON.stringify({
      plugins: [opencodePluginDir],
    }))
    const res = run('opencode')
    assert.equal(res.status, 0)
    assert.equal(existsSync(join(dirs.opencode, 'commands', 'ralph-loop-glue.md')), true)
    assert.equal(existsSync(join(dirs.opencode, 'plugins', 'ralph-loop-glue.js')), false)
  }

  {
    const { dirs, run } = fixture(t)
    mkdirSync(dirs.opencode, { recursive: true })
    writeFileSync(join(dirs.opencode, 'opencode.jsonc'), [
      '{',
      '  // line comment with // inside',
      '  /* block comment */',
      '  "note": "https://example.com/a/*b*/",',
      '  "plugins": [',
      `    ${JSON.stringify(opencodePluginDir)},`,
      '  ],',
      '}',
      '',
    ].join('\n'))
    const res = run('opencode')
    assert.equal(res.status, 0)
    assert.equal(existsSync(join(dirs.opencode, 'commands', 'ralph-loop-glue.md')), true)
    assert.equal(existsSync(join(dirs.opencode, 'plugins', 'ralph-loop-glue.js')), false)
  }

  {
    const { dirs, run } = fixture(t)
    mkdirSync(dirs.opencode, { recursive: true })
    writeFileSync(join(dirs.opencode, 'opencode.jsonc'), [
      '{',
      '  // plugin not registered yet',
      '  "plugins": ["some-other-plugin",],',
      '}',
      '',
    ].join('\n'))
    const res = run('opencode')
    assert.equal(res.status, 0)
    assert.equal(existsSync(join(dirs.opencode, 'commands', 'ralph-loop-glue.md')), true)
    assert.equal(
      readFileSync(join(dirs.opencode, 'plugins', 'ralph-loop-glue.js'), 'utf8'),
      'export { default } from ' + JSON.stringify(pathToFileURL(join(opencodePluginDir, 'index.js')).href) + '\n',
    )
  }
})

test('opencode only treats an array of plugins as registration', (t) => {
  for (const plugins of [{ nested: opencodePluginDir }, opencodePluginDir]) {
    const { dirs, run } = fixture(t)
    mkdirSync(dirs.opencode, { recursive: true })
    writeFileSync(join(dirs.opencode, 'opencode.json'), JSON.stringify({ plugins }))
    const res = run('opencode')
    assert.equal(res.status, 0, res.stderr)
    assert.equal(existsSync(join(dirs.opencode, 'plugins', 'ralph-loop-glue.js')), true)
  }
})

test('hook command survives install paths containing shell metacharacters', (t) => {
  const { root, dirs, run: _run } = fixture(t)
  const copy = join(root, 'a b $HOME `echo x` it\'s')
  cpSync(adaptersDir, copy, { recursive: true })
  const env = { ...process.env, HOME: join(root, 'home'), CLAUDE_CONFIG_DIR: dirs.claude }
  const res = spawnSync(process.execPath, [join(copy, 'setup.mjs'), 'claude'], { env, encoding: 'utf8' })
  assert.equal(res.status, 0, res.stderr)
  const { command } = JSON.parse(readFileSync(join(dirs.claude, 'settings.json'), 'utf8')).hooks.Stop[0].hooks[0]
  const hook = spawnSync('/bin/sh', ['-c', command], { input: '{}', encoding: 'utf8' })
  assert.equal(hook.stderr, '')
  assert.equal(hook.status, 0)
})

test('setup.mjs is idempotent when the adapter path requires shell quoting', (t) => {
  const { root, dirs } = fixture(t)
  const copy = join(root, "o'brien adapters")
  cpSync(adaptersDir, copy, { recursive: true })
  const env = { ...process.env, HOME: join(root, 'home'), CLAUDE_CONFIG_DIR: dirs.claude }
  const first = spawnSync(process.execPath, [join(copy, 'setup.mjs'), 'claude'], { env, encoding: 'utf8' })
  assert.equal(first.status, 0, first.stderr)
  assert.match(first.stdout, /^configure /m)

  const second = spawnSync(process.execPath, [join(copy, 'setup.mjs'), 'claude'], { env, encoding: 'utf8' })
  assert.equal(second.status, 0, second.stderr)
  assert.match(second.stdout, /^current /m)

  const settings = JSON.parse(readFileSync(join(dirs.claude, 'settings.json'), 'utf8'))
  assert.equal(settings.hooks.UserPromptSubmit.length, 1)
  assert.equal(settings.hooks.Stop.length, 1)
})
