import { test } from 'node:test'
import assert from 'node:assert/strict'
import { editPipeline, pipelineChanges, pipelinePreview } from '../src/shared/pipelineEdit.ts'

const agent = (id: string, role: string, more = {}) => ({ id, role, name: id, description: '', instructions: '', builtIn: true, ...more }) as any
const agents = [agent('builder', 'build'), agent('qa', 'qa'), agent('reviewer', 'review'), agent('ag_1', 'build', { builtIn: false, custom: true, handle: 'design_critic', name: 'Design Critic' })]
const feature = {
  id: 'feature', name: 'Feature', description: 'd', maxLoops: 4, builtIn: true,
  nodes: [
    { id: 'build', role: 'build', agentId: 'builder', label: 'Build', instructions: 'Build it.', x: 1, y: 2 },
    { id: 'tests', role: 'script', label: 'Tests', instructions: '', command: 'npm test', onFail: 'build' },
    { id: 'gate', role: 'gate', label: 'Approval', instructions: '' }
  ]
} as any
const ok = (r: any) => (assert.ok(!r.error, r.error), r.pipeline)

test('a review step by a custom agent joins; the others stay whole', () => {
  const p = ok(editPipeline(feature, agents, { nodes: [{ id: 'build' }, { id: 'tests' }, { id: 'ux', role: 'review', agent: '@design_critic', label: 'UI/UX', instructions: 'Check the UI.', onFail: 'build' }, { id: 'gate' }] }))
  assert.deepEqual(p.nodes.map((n: any) => n.id), ['build', 'tests', 'ux', 'gate'])
  // Role review, not the agent's own build: a build node that changes no file can't pass
  assert.equal(p.nodes[2].role, 'review')
  assert.equal(p.nodes[2].agentId, 'ag_1')
  assert.equal(p.nodes[1].command, 'npm test')
  assert.equal(p.nodes[1].agentId, undefined)
  assert.equal(p.nodes[3].role, 'gate')
  assert.deepEqual(pipelineChanges(feature, p, agents), [{ kind: 'added', label: 'UI/UX', role: 'review', agent: 'Design Critic', instructions: 'Check the UI.', onFail: 'Build' }])
})

test('what is dropped or weakened shows', () => {
  const p = ok(editPipeline(feature, agents, { nodes: [{ id: 'build' }, { id: 'tests', command: 'true', onFail: null }] }))
  assert.deepEqual(pipelineChanges(feature, p, agents), [
    { kind: 'changed', label: 'Tests', command: 'true', onFail: null },
    { kind: 'removed', label: 'Approval', role: 'gate' }
  ])
})

test('moved nodes and the pipeline itself', () => {
  const p = ok(editPipeline(feature, agents, { maxLoops: 6, nodes: [{ id: 'build' }, { id: 'gate' }, { id: 'tests' }] }))
  assert.deepEqual(pipelineChanges(feature, p, agents).map((c) => [c.kind, c.label]), [['pipeline', 'Feature'], ['moved', 'Approval'], ['moved', 'Tests']])
})

test('the same chain keeps its layout and changes nothing', () => {
  const p = ok(editPipeline(feature, agents, { nodes: [{ id: 'build' }, { id: 'tests' }, { id: 'gate' }] }))
  assert.equal(p.nodes[0].x, 1)
  assert.deepEqual(pipelineChanges(feature, p, agents), [])
})

test('a wrong proposal is refused, never guessed', () => {
  const bad = (nodes: unknown) => assert.ok('error' in editPipeline(feature, agents, { nodes }))
  bad([])
  bad([{ id: 'build' }, { id: 'build' }])
  bad([{ id: 'ux', role: 'review', agent: 'nobody', label: 'x', instructions: 'y' }])
  bad([{ id: 's', role: 'script', label: 'x' }])
  bad([{ id: 'tests' }, { id: 'build' }]) // loops only backwards
  bad([{ id: 'n', role: 'boss', label: 'x', instructions: 'y' }])
  assert.ok('error' in editPipeline(feature, agents, { maxLoops: 99 }))
})

test('the drawing keeps a removed step in its place and marks what changed', () => {
  const p = ok(editPipeline(feature, agents, { nodes: [{ id: 'build', label: 'Make' }, { id: 'ux', role: 'review', label: 'UX', instructions: 'x', onFail: 'build' }, { id: 'gate' }] }))
  assert.deepEqual(pipelinePreview(feature, p, agents).map((n) => [n.id, n.mark]), [['build', 'changed'], ['tests', 'removed'], ['ux', 'added'], ['gate', undefined]])
})
