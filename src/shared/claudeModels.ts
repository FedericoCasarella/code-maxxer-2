import type { ModelInfo } from './types'

/** What each Claude family is for, in the order the pickers show them */
const FAMILIES: { family: string; name: string; description: string }[] = [
  { family: 'opus', name: 'Opus', description: 'Most capable' },
  { family: 'sonnet', name: 'Sonnet', description: 'Fast and capable' },
  { family: 'haiku', name: 'Haiku', description: 'Fastest, cheapest' },
  { family: 'fable', name: 'Fable', description: 'Creative writing' }
]
/** The oldest version offered per family: later ones join by themselves, and a model already picked never goes away */
const OLDEST: Record<string, number[]> = { opus: [5, 5], sonnet: [5, 5], haiku: [5, 5], fable: [5, 2] }
/** Known when this was written: the list without a network and without a saved one */
export const KNOWN_CLAUDE = ['claude-opus-5-6', 'claude-opus-5-5', 'claude-sonnet-5-6', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2']

const newer = (a: number[], b: number[]) => a[0] - b[0] || (a[1] ?? 0) - (b[1] ?? 0)

/** The Claude models to offer out of a catalogue's ids: every family from its oldest version up, newest first. */
export function claudeModels(ids: string[]): ModelInfo[] {
  const all = [...new Set([...ids, ...KNOWN_CLAUDE])].flatMap((id) => {
    // claude-opus-5-6, claude-opus-6: not dated copies (…-20251001) nor variants (…-fast)
    const m = /^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?$/.exec(id)
    return m ? [{ id, family: m[1], v: m[3] ? [+m[2], +m[3]] : [+m[2]] }] : []
  })
  return FAMILIES.flatMap(({ family, name, description }) =>
    all
      .filter((m) => m.family === family && newer(m.v, OLDEST[family]) >= 0)
      .sort((a, b) => newer(b.v, a.v))
      .map((m) => ({ id: m.id, label: `Claude ${name} ${m.v.join('.')}`, provider: 'claude' as const, description }))
  )
}
