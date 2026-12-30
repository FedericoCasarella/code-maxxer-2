import { readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, extname, join, relative } from 'node:path'

/*
 * The design check no agent can talk its way past: what the approved docs name against what the code has, read from
 * the files. A component a doc names is installed and imported, and no file styles a component's inner parts from
 * outside (hiding its bars, re-arranging its rows): a component is used whole, fed with data.
 */

const SKIP = new Set(['node_modules', '.git', 'dist', 'build', 'out', '.next', '.venv', 'venv', '__pycache__', 'coverage', 'test-results', '.turbo', '.cache'])
const SOURCE = new Set(['.tsx', '.ts', '.jsx', '.js', '.css', '.scss', '.vue', '.svelte'])

function sources(root: string, max = 6000): string[] {
  const out: string[] = []
  const walk = (dir: string) => {
    let names: string[] = []
    try {
      names = readdirSync(dir)
    } catch {
      return
    }
    for (const n of names) {
      if (out.length >= max) return
      if (SKIP.has(n)) continue
      const p = join(dir, n)
      let st
      try {
        st = statSync(p)
      } catch {
        continue
      }
      if (st.isDirectory()) walk(p)
      else if (SOURCE.has(extname(n)) && st.size < 1 << 20) out.push(p)
    }
  }
  walk(root)
  return out
}

/** The design-system items the docs name, by slug, each with the name the doc gives it */
export function namedComponents(docs: string[]): Map<string, string> {
  const out = new Map<string, string>()
  for (const d of docs)
    for (const m of d.matchAll(/(?:\[([^\]]+)\]\()?https?:\/\/(?:www\.)?affectui\.com\/(?:components|screens)\/([a-z0-9-]+)/g)) if (!out.has(m[2])) out.set(m[2], m[1] ?? m[2])
  return out
}

/** Every gap between the docs and the code under root, one line each; none: the design holds */
export function designGaps(docs: string[], root: string): string[] {
  const named = namedComponents(docs)
  const files = sources(root)
  const text = new Map<string, string>()
  const read = (f: string) => {
    if (!text.has(f)) {
      try {
        text.set(f, readFileSync(f, 'utf8'))
      } catch {
        text.set(f, '')
      }
    }
    return text.get(f)!
  }
  const rel = (f: string) => relative(root, f)
  const gaps: string[] = []

  // 1. Each named component is installed, and something other than itself imports it
  for (const [slug, name] of named) {
    const own = files.filter((f) => /[\\/]components[\\/]/.test(f) && [slug, `${slug}-clean`].includes(basename(f, extname(f))))
    if (!own.length) {
      gaps.push(`${name} (${slug}) is named in the docs but not installed: no ${slug}.tsx or ${slug}-clean.tsx under components/.`)
      continue
    }
    const used = own.some((o) => {
      const stem = basename(o, extname(o))
      const imp = new RegExp(`from\\s+["'][^"']*/${stem}["']|import\\(\\s*["'][^"']*/${stem}["']`)
      return files.some((f) => f !== o && !/\.(test|spec|stories)\./.test(f) && imp.test(read(f)))
    })
    if (!used) gaps.push(`${name} (${slug}) is installed (${own.map(rel).join(', ')}) but nothing imports it: it is not used where the docs say.`)
  }

  // 2. No file reaches into a component's inner parts (.ui-<block>__<part>) it does not own
  for (const f of files) {
    // The design system's own files (components/ui/*, the screens in components/) style their parts themselves
    if (/\.(test|spec)\./.test(f) || /[\\/]components[\\/](ui[\\/])?[^\\/]+$/.test(f)) continue
    const t = read(f)
    const blocks = new Map<string, Set<string>>()
    for (const m of t.matchAll(/\.ui-([a-z0-9]+)__([a-z0-9_-]+)/g)) (blocks.get(m[1]) ?? blocks.set(m[1], new Set()).get(m[1])!).add(m[2])
    for (const [block, parts] of blocks) {
      // The component's own file renders the block: it has it as a class of its markup
      if (new RegExp(`class(Name)?\\s*=\\s*[{"'\`(][^\\n]*\\bui-${block}\\b`).test(t)) continue
      const hidden = [...parts].filter((p) => new RegExp(`\\.ui-${block}__${p}\\b[^{}]*\\{[^}]*display\\s*:\\s*none`).test(t))
      gaps.push(
        `${rel(f)} styles the inside of a component from outside (.ui-${block}__${[...parts].slice(0, 4).join(', __')}${hidden.length ? `; hides __${hidden.join(', __')}` : ''}): a component is used whole. Remove the override and feed the part with its data through props.`
      )
    }
  }
  return gaps
}
