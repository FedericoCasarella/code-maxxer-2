import assert from 'node:assert/strict'
import { test } from 'node:test'
import { statesRule } from '../src/shared/learning.ts'

test('a standing rule is recognized', () => {
  for (const s of [
    'Ok stabiliamo subito delle regole da mai violare: push su main solo con mia autorizzazione e click, chiaro?',
    'TI ho detto mai unire su main!!! MAIIIII!!!',
    "D'ora in poi rispondi in italiano",
    'Never merge into main',
    'From now on use pnpm'
  ]) assert.equal(statesRule(s), true, s)
})

test('an ordinary message is not', () => {
  for (const s of ['come funziona il login?', 'mergia feat/x su develop', 'ormai è fatto', 'add a button to the header'])
    assert.equal(statesRule(s), false, s)
})
