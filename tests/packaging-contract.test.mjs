import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const skillRoot = join(repoRoot, 'skills', 'ralph-loop-glue')
const read = rel => readFileSync(join(repoRoot, rel), 'utf8')

test('agents/openai.yaml declares implicit invocation off for the skill', () => {
  const yaml = read('skills/ralph-loop-glue/agents/openai.yaml')
  assert.match(yaml, /^policy:\s*$/m, 'openai.yaml must have a top-level policy key')
  assert.match(yaml, /^\s+allow_implicit_invocation:\s*false\s*$/m, 'policy must set allow_implicit_invocation: false')
})

test('opencode package.json is an ESM package whose exports target exists', () => {
  const pkgPath = join(skillRoot, 'adapters', 'opencode', 'package.json')
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
  assert.equal(pkg.type, 'module', 'opencode package.json must declare "type": "module"')
  assert.equal(typeof pkg.name, 'string', 'opencode package.json must have a name')
  assert.ok(pkg.name.length > 0)
  assert.equal(typeof pkg.version, 'string', 'opencode package.json must have a version')
  assert.equal(typeof pkg.exports, 'string', 'opencode package.json exports must be a string path')
  const target = resolve(dirname(pkgPath), pkg.exports)
  assert.ok(target.startsWith(join(skillRoot, 'adapters', 'opencode')), `exports target escapes the opencode adapter dir: ${pkg.exports}`)
  assert.ok(existsSync(target), `opencode exports target does not exist: ${pkg.exports}`)
  assert.ok(statSync(target).isFile(), `opencode exports target is not a file: ${pkg.exports}`)
})

test('gemini command template forwards user arguments via {{args}}', () => {
  const toml = read('skills/ralph-loop-glue/adapters/gemini-command.toml')
  assert.match(toml, /^description\s*=\s*".+"$/m, 'gemini-command.toml must declare a description')
  assert.match(toml, /^prompt\s*=\s*"""/m, 'gemini-command.toml must declare a prompt')
  assert.ok(toml.includes('{{args}}'), 'gemini-command.toml must contain the {{args}} placeholder')
  assert.ok(toml.includes('ralph-loop-glue'), 'gemini-command.toml must reference the ralph-loop-glue skill')
})

test('opencode command template forwards user arguments via $ARGUMENTS', () => {
  const md = read('skills/ralph-loop-glue/adapters/opencode-command.md')
  assert.match(md, /^---\r?\ndescription:\s*.+\r?\n---/m, 'opencode-command.md must have front matter with a description')
  assert.ok(md.includes('$ARGUMENTS'), 'opencode-command.md must contain the $ARGUMENTS placeholder')
  assert.ok(md.includes('ralph-loop-glue'), 'opencode-command.md must reference the ralph-loop-glue skill')
})

test('README internal doc links resolve to existing files', () => {
  const readme = read('README.md')
  const links = [...readme.matchAll(/\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)].map(m => m[1])
  const internal = links.filter(href => !/^[a-z][a-z0-9+.-]*:/i.test(href) && !href.startsWith('#'))
  assert.ok(internal.length > 0, 'README must contain at least one internal doc link')
  for (const href of internal) {
    const [pathPart] = href.split('#')
    const target = resolve(repoRoot, pathPart)
    assert.ok(target.startsWith(repoRoot), `README link escapes the repo root: ${href}`)
    assert.ok(existsSync(target), `README internal link does not exist: ${href}`)
    assert.ok(statSync(target).isFile(), `README internal link is not a file: ${href}`)
  }
  assert.ok(internal.includes('docs/TROUBLESHOOTING.md'), 'README must link docs/TROUBLESHOOTING.md')
})

test('troubleshooting guide covers all five harnesses and shared failure modes', () => {
  const guide = read('docs/TROUBLESHOOTING.md')
  for (const harness of ['Claude Code', 'Codex', 'OpenCode', 'Pi', 'Gemini CLI']) {
    assert.ok(guide.includes(harness), `TROUBLESHOOTING.md must cover ${harness}`)
  }
  for (const topic of ['bun', 'locked', 'stale', 'ambiguous', 'resume']) {
    assert.match(guide, new RegExp(topic, 'i'), `TROUBLESHOOTING.md must mention ${topic}`)
  }
  assert.ok(guide.includes('plugins/ralph-loop-glue.js'), 'TROUBLESHOOTING.md must name the OpenCode plugin shim path')
  assert.ok(!guide.includes('immediately before'), 'TROUBLESHOOTING.md must not claim the promise sits immediately before the done marker')
  const skill = read('skills/ralph-loop-glue/SKILL.md')
  assert.ok(!skill.includes('immediately before'), 'SKILL.md must not claim the promise sits immediately before the done marker')
})

test('state.md documents the serialized lock recovery and promise normalization', () => {
  const state = read('skills/ralph-loop-glue/references/state.md')
  assert.ok(state.includes('.lock.recover'), 'state.md must document the .lock.recover recovery directory')
  assert.ok(state.includes('5 attempts'), 'state.md must document the 5 lock retry attempts')
  assert.ok(state.includes('cancelRun'), 'state.md must document cancelRun lock recovery')
  assert.ok(state.includes('whitespace'), 'state.md must document completion-promise whitespace normalization')
})
