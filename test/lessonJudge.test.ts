import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

// The module's own import of the app's shell helpers has no extension: the pure parts are read out of the source
import { readFileSync } from 'node:fs'
const src = readFileSync(new URL('../src/main/engine/lessonJudge.ts', import.meta.url), 'utf8')
  .replace("import { bin, shellEnv } from './bins'", 'const bin = (x: string) => x; const shellEnv = () => process.env')
const dir = mkdtempSync(join(tmpdir(), 'judge-'))
writeFileSync(join(dir, 'judge.ts'), src)
const { treeOf, changedFiles, parseJudge, catalogOf } = await import(join(dir, 'judge.ts'))

const repo = () => {
  const d = mkdtempSync(join(tmpdir(), 'repo-'))
  const git = (...a: string[]) => execFileSync('git', a, { cwd: d, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'x', GIT_AUTHOR_EMAIL: 'x@x', GIT_COMMITTER_NAME: 'x', GIT_COMMITTER_EMAIL: 'x@x' } })
  git('init', '-q', '-b', 'work')
  writeFileSync(join(d, 'a.ts'), 'a')
  git('add', '-A')
  git('commit', '-qm', 'one')
  return { d, git }
}

test('new, committed and uncommitted changes all count; the index is left alone', async () => {
  const { d, git } = repo()
  writeFileSync(join(d, 'mine.ts'), 'there before the run')
  const base = { tree: await treeOf(d), at: Date.now() + 1500 }
  writeFileSync(join(d, 'a.ts'), 'b')
  git('commit', '-qam', 'two', '--date', '2100-01-01T00:00:00Z')
  writeFileSync(join(d, 'new.ts'), 'n')
  writeFileSync(join(d, 'package-lock.json'), '{}')
  const files = await changedFiles(d, { ...base, at: base.at - 60_000 }, await treeOf(d))
  assert.deepEqual(files, ['a.ts', 'new.ts'])
  assert.equal(git('diff', '--cached', '--name-only'), '')
})

test('what a merge brought in is not the run\'s work', async () => {
  const { d, git } = repo()
  git('checkout', '-qb', 'other')
  writeFileSync(join(d, 'theirs.ts'), 't')
  git('add', '-A')
  git('commit', '-qm', 'theirs')
  git('checkout', '-q', 'work')
  const base = { tree: await treeOf(d), at: Date.now() - 60_000 }
  writeFileSync(join(d, 'a.ts'), 'mine')
  git('commit', '-qam', 'mine')
  git('merge', '-q', '--no-ff', '-m', 'merge', 'other')
  assert.deepEqual(await changedFiles(d, base, await treeOf(d)), ['a.ts'])
})

test('no verdict is never read as nothing broken', () => {
  assert.throws(() => parseJudge('I could not look', 3))
  assert.throws(() => parseJudge('{"pieces":[]}', 3))
  assert.deepEqual(parseJudge('```json\n{"broken":[]}\n```', 3), [])
  assert.equal(parseJudge('{"broken":[{"n":2,"file":"a","line":1,"what":"x","fix":"y"},{"n":9,"what":"no such rule"}]}', 3).length, 1)
})

test('the catalog keeps the components only', () => {
  assert.equal(catalogOf('- [Card](https://www.affectui.com/components/card): A card (Free)\n- [CRM](https://www.affectui.com/screens/crm): A screen'), '- Card (card): A card (Free)')
})
