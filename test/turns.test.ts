import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compactContext } from '../src/shared/turns.ts'

const chat = (n: number, first: string): any[] =>
  Array.from({ length: n }, (_, i) => [
    { id: `u${i}`, role: 'user', at: i, text: i ? `message ${i}` : first },
    { id: `a${i}`, role: 'assistant', at: i, done: true, blocks: [{ kind: 'text', id: 't', text: `reply ${i}` }] }
  ]).flat()

test('what the user said at the start is still there, word for word, after many turns', () => {
  const said = 'Le card devono essere quelle di AffectUI con il vassoio grigio. ' + 'dettaglio '.repeat(60) + 'FINE'
  assert.ok(compactContext(chat(60, said)).includes(said))
})

test('a task an agent wrote is not passed off as the user\'s words', () => {
  const m = chat(30, 'x')
  m[0] = { ...m[0], text: 'brief of the agent', rewrittenBy: 'claude-opus-5-5' }
  assert.ok(!compactContext(m).includes('brief of the agent'))
})

test('a very long chat keeps the newest messages and a bounded size', () => {
  const m = chat(200, 'x').map((x) => (x.role === 'user' ? { ...x, text: `${x.text} ${'parola '.repeat(150)}` } : x))
  const c = compactContext(m)
  assert.ok(c.includes('message 187 '))
  assert.ok(c.length < 60_000, String(c.length))
})

test('what the user answered to a question reaches the next agent', () => {
  const m = chat(2, 'fai la card')
  m[1].blocks.push({ kind: 'ask', id: 'q', questions: [{ title: 'Classica o clean?' }], answer: 'classica, col vassoio grigio' })
  assert.ok(compactContext(m).includes('The user answered: classica, col vassoio grigio'))
})
