import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

// On a new database a column added to a table that is only created further down stops the app at launch
test('a table is created before it is altered', () => {
  const files = readdirSync('src/main', { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'))
  const wrong: string[] = []
  for (const f of files) {
    const sql = readFileSync(join('src/main', f), 'utf8')
    for (const m of sql.matchAll(/create table if not exists (\w+)/g)) {
      const alter = sql.search(new RegExp(`alter table (if exists )?${m[1]}\\b`))
      if (alter >= 0 && alter < m.index) wrong.push(`${f}: ${m[1]}`)
    }
  }
  assert.deepEqual(wrong, [])
})
