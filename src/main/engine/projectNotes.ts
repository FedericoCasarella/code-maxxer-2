import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, relative } from 'node:path'

/*
 * A project's CLAUDE.md goes whole into every agent and every subagent. One that grew into the project's whole history
 * (one had 7,000 lines, 300k tokens) buries the request and the user's lessons under it, and each message pays for it.
 * Past this size the file stays out of the context: the agent gets its opening and its index, and reads the section it needs.
 */
export const NOTES_LIMIT = 40_000

const read = (f: string) => {
  try {
    return readFileSync(f, 'utf8')
  } catch {
    return ''
  }
}
const size = (f: string) => {
  try {
    return statSync(f).size
  } catch {
    return 0
  }
}

/** The index of a long Markdown file: each heading with the lines it covers */
export function indexOf(text: string, max = 160): string {
  const rows = text.split('\n')
  const heads: { at: number; level: number; title: string }[] = []
  let fence = false
  rows.forEach((l, i) => {
    if (/^\s*(```|~~~)/.test(l)) fence = !fence
    const m = fence ? null : l.match(/^(#{1,4})\s+(.+)/)
    if (m) heads.push({ at: i + 1, level: m[1].length, title: m[2].trim().slice(0, 120) })
  })
  // Too many headings: the deepest ones go first
  let shown = heads
  for (let deep = 4; shown.length > max && deep > 1; deep--) shown = shown.filter((h) => h.level < deep)
  return shown
    .slice(0, max)
    .map((h, i) => `${'  '.repeat(h.level - 1)}- ${h.title} (lines ${h.at}-${(shown[i + 1]?.at ?? rows.length + 1) - 1})`)
    .join('\n')
}

/** The notes at the root of a folder that are too long to load whole */
export const bigNotes = (cwd: string) => [join(cwd, 'CLAUDE.md'), join(cwd, '.claude', 'CLAUDE.md'), join(cwd, 'CLAUDE.local.md')].filter((f) => size(f) > NOTES_LIMIT)

/** Claude Code settings that keep them out; empty when every file is a fair size */
export const notesSettings = (cwd?: string): { claudeMdExcludes?: string[] } => {
  const big = cwd ? bigNotes(cwd) : []
  return big.length ? { claudeMdExcludes: big } : {}
}
/** The same, as arguments for a small one-off call */
export const notesArgs = (cwd?: string): string[] => (bigNotes(cwd ?? '').length && cwd ? ['--settings', JSON.stringify(notesSettings(cwd))] : [])

/** What the agent gets in their place. fallback: the project's own copy, when the branch has none. */
export function bigNotesRule(cwd: string, files = bigNotes(cwd)): string {
  return files
    .map((f) => {
      const text = read(f)
      // The files it includes with @path left the context with it: the short ones come along
      const included = [...text.matchAll(/^@(\S+)\s*$/gm)]
        .map((m) => (isAbsolute(m[1]) ? m[1] : join(dirname(f), m[1])))
        .filter((p) => existsSync(p) && size(p) <= 8000)
        .map((p) => `${relative(cwd, p) || p}:\n${read(p).trim()}`)
      const inside = relative(cwd, f)
      return (
        `PROJECT NOTES: ${inside.startsWith('..') ? f : inside} is too long to load (${text.split('\n').length} lines), so it is NOT in your context. ` +
        'Before you work on an area, read its section with Read (offset and limit from the lines below). It documents the project; the user\'s lessons and request come before it.\n' +
        `How it opens:\n${text.slice(0, 2500).trim()}\n\nIndex:\n${indexOf(text)}` +
        (included.length ? `\n\n${included.join('\n\n')}` : '')
      )
    })
    .join('\n\n')
}
