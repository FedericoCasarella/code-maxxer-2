import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { designGaps } from '../src/main/engine/designGate.ts'

const DOC = ['- [Model Picker](https://www.affectui.com/components/model-picker): scelta del modello.']

function repo(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'gate-'))
  for (const [f, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, f)), { recursive: true })
    writeFileSync(join(root, f), body)
  }
  return root
}

const PICKER = 'export function ModelPicker() { return <div className="ui-mdpc"><span className="ui-mdpc__bars" /></div> }\nconst css = `.ui-mdpc__bars { display: flex }`'

test('a component the docs name and the code lacks is a gap', () => {
  const gaps = designGaps(DOC, repo({ 'src/app/Chat.tsx': 'import { CommandMenu } from "@/components/ui/command-menu-clean"' }))
  assert.equal(gaps.length, 1)
  assert.match(gaps[0], /Model Picker \(model-picker\).*not installed/)
})

test('installed but imported nowhere is a gap', () => {
  const gaps = designGaps(DOC, repo({ 'src/components/ui/model-picker-clean.tsx': PICKER, 'src/app/Chat.tsx': 'export const x = 1' }))
  assert.match(gaps[0], /nothing imports it/)
})

test('hiding a component\'s parts from outside is a gap', () => {
  const gaps = designGaps(DOC, repo({
    'src/components/ui/model-picker-clean.tsx': PICKER,
    'src/app/ModelChoice.tsx': 'import { ModelPicker } from "@/components/ui/model-picker-clean"\nconst css = `.dd .ui-mdpc__head, .dd .ui-mdpc__bars { display: none; }`'
  }))
  assert.equal(gaps.length, 1)
  assert.match(gaps[0], /ModelChoice\.tsx.*hides __head, __bars/)
})

test('installed, imported and left whole passes', () => {
  const gaps = designGaps(DOC, repo({
    'src/components/ui/model-picker-clean.tsx': PICKER,
    'src/app/ModelChoice.tsx': 'import { ModelPicker } from "@/components/ui/model-picker-clean"\nexport const C = () => <ModelPicker />'
  }))
  assert.deepEqual(gaps, [])
})
