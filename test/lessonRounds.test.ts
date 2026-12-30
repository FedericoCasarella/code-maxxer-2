import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

// The gate alone: the database, the judge and the app around it are stand-ins
const g = globalThis as any
g.stub = { broken: [], tree: 0, judged: 0 }
const src = readFileSync(new URL('../src/main/engine/lessonGate.ts', import.meta.url), 'utf8').replace(/^import .*\n/gm, '')
const dir = mkdtempSync(join(tmpdir(), 'gate-'))
writeFileSync(join(dir, 'gate.ts'), `
type Base = any; type Finding = any
const S = (globalThis as any).stub
const bypassOf = () => null, bypassText = String, guardedFile = () => false, registerAppAction = () => {}, log = () => {}
const freshRules = async () => '', isEnabled = async () => false, KIND_WORD: any = {}, NOT_YET = 'NOT YET'
const db = { workspace: async () => ({ projectId: 'p', worktreePath: '/x' }) }
const pool: any = { query: async () => ({ rows: [{ id: '1', title: 'Only library components', situation: '', body: '', kind: 'always', auto: false, violations: 0 }] }) }
const treeOf = async () => 't' + S.tree, changedFiles = async () => ['a.tsx']
const judge = async () => (S.judged++, { broken: S.broken, left: [] })
${src}`)
const { beginLessons, guardStop, sentBack } = await import(join(dir, 'gate.ts'))
const finding = (what: string) => ({ n: 1, file: 'a.tsx', line: 3, what, fix: 'use the library' })

test('broken work goes back once, the chat says so, what is left is told and the turn ends', async () => {
  let lines = 0
  sentBack.set('w', () => lines++)
  await beginLessons('w', 'x', '/x')
  g.stub.tree = 1
  g.stub.broken = [finding('first')]
  assert.match(await guardStop('w', 'done'), /^NOT FINISHED[\s\S]*first[\s\S]*only round of fixes/)
  assert.equal(lines, 1)
  g.stub.tree = 2
  g.stub.broken = [finding('second')]
  assert.match(await guardStop('w', 'done'), /STILL broken[\s\S]*second/)
  assert.equal(lines, 1)
  g.stub.tree = 3
  assert.equal(await guardStop('w', 'done'), null)
  assert.equal(g.stub.judged, 2)
})

test('clean work ends at once, with no line in the chat', async () => {
  let lines = 0
  sentBack.set('w', () => lines++)
  await beginLessons('w', 'x', '/x')
  g.stub.tree = 9
  g.stub.broken = []
  assert.equal(await guardStop('w', 'done'), null)
  assert.equal(lines, 0)
})
