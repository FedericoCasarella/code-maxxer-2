import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { bigNotesRule, indexOf, notesSettings } from '../src/main/engine/projectNotes.ts'

test('a fair-sized CLAUDE.md loads as always', () => {
  const d = mkdtempSync(join(tmpdir(), 'notes-'))
  writeFileSync(join(d, 'CLAUDE.md'), '# Notes\nshort')
  assert.deepEqual(notesSettings(d), {})
  assert.equal(bigNotesRule(d), '')
})

test('a huge one stays out: its opening, its index and the files it includes come instead', () => {
  const d = mkdtempSync(join(tmpdir(), 'notes-'))
  writeFileSync(join(d, 'AGENTS.md'), 'Keep it simple')
  writeFileSync(join(d, 'CLAUDE.md'), '# Project\n@AGENTS.md\n## Commands\nnpm test\n' + 'x'.repeat(50_000) + '\n## Billing\nsecret detail')
  assert.deepEqual(notesSettings(d), { claudeMdExcludes: [join(d, 'CLAUDE.md')] })
  const r = bigNotesRule(d)
  assert.match(r, /Commands \(lines 3-5\)/)
  assert.match(r, /Billing \(lines 6-7\)/)
  assert.match(r, /Keep it simple/)
  assert.doesNotMatch(r, /secret detail/)
  assert.ok(r.length < 6000)
})

test('a # in a code block is no heading', () => {
  assert.equal(indexOf('# A\n```bash\n# not me\n```\n## B'), '- A (lines 1-4)\n  - B (lines 5-5)')
})
