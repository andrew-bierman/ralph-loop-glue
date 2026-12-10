import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const skillRoot = join(repoRoot, 'skills', 'ralph-loop-glue')

const REQUIRED_ASSETS = [
  'SKILL.md',
  'adapters/core.mjs',
  'adapters/setup.mjs',
  'adapters/stop.mjs',
  'adapters/pi.mjs',
  'adapters/gemini-command.toml',
  'adapters/opencode-command.md',
  'adapters/opencode/index.js',
  'adapters/opencode/package.json',
  'agents/openai.yaml',
  'references/state.md',
]

function parseFrontMatter(markdown) {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/)
  assert.ok(match, 'SKILL.md must begin with YAML front matter delimited by ---')
  const fields = {}
  for (const rawLine of match[1].split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const sep = line.indexOf(':')
    assert.ok(sep > 0, `Invalid front matter line: ${rawLine}`)
    const key = line.slice(0, sep).trim()
    let value = line.slice(sep + 1).trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    fields[key] = value
  }
  return { fields, body: markdown.slice(match[0].length) }
}

test('all required Skills CLI assets exist under skills/ralph-loop-glue/', () => {
  for (const relPath of REQUIRED_ASSETS) {
    const fullPath = join(skillRoot, relPath)
    assert.ok(existsSync(fullPath), `Missing required skill asset: ${relPath}`)
    assert.ok(statSync(fullPath).isFile(), `Expected file for skill asset: ${relPath}`)
  }
})

test('SKILL.md has valid front matter and resolves all referenced relative paths', () => {
  const skillMd = readFileSync(join(skillRoot, 'SKILL.md'), 'utf8')
  const { fields, body } = parseFrontMatter(skillMd)

  assert.equal(fields.name, 'ralph-loop-glue')
  assert.ok(typeof fields.description === 'string' && fields.description.length > 0, 'description must be non-empty')
  assert.ok(typeof fields.license === 'string' && fields.license.length > 0, 'license must be non-empty')

  const relPathPattern = /(?:references|adapters|agents)\/[A-Za-z0-9._/-]+/g
  const referenced = new Set(body.match(relPathPattern) ?? [])
  assert.ok(referenced.size > 0, 'Expected SKILL.md to reference at least one relative asset path')

  for (const relPath of referenced) {
    const target = resolve(skillRoot, relPath)
    assert.ok(target.startsWith(skillRoot), `Referenced path escapes skill root: ${relPath}`)
    assert.ok(existsSync(target), `Referenced relative path in SKILL.md does not exist: ${relPath}`)
  }
})
