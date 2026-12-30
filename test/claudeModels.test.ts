import { test } from 'node:test'
import assert from 'node:assert/strict'
import { claudeModels, KNOWN_CLAUDE } from '../src/shared/claudeModels.ts'

test('offline: the known models', () => {
  assert.deepEqual(claudeModels([]).map((m) => m.id), KNOWN_CLAUDE)
})

test('a new release joins by itself, newest first, and the older ones stay', () => {
  const l = claudeModels(['claude-opus-6', 'claude-opus-5-10', 'claude-opus-5-5'])
  assert.deepEqual(l.slice(0, 4).map((m) => m.label), ['Claude Opus 6', 'Claude Opus 5.10', 'Claude Opus 5.6', 'Claude Opus 5.5'])
})

test('old versions, dated copies, variants and other ids stay out', () => {
  const l = claudeModels(['claude-opus-4-8', 'claude-opus-5', 'claude-haiku-4-5-20251001', 'claude-opus-5-6-fast', 'claude-3-5-sonnet', 'gpt-6'])
  assert.deepEqual(l.map((m) => m.id), KNOWN_CLAUDE)
})
