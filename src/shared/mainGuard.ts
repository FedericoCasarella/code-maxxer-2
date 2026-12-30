/*
 * What an agent may not type: the ways around the app's gates (git hooks, the gh wrapper). The gates themselves are in
 * main/engine/pushGate; this only reads commands, so it can run in the app, in the MCP server and in the tests.
 */

const BYPASS: [RegExp, string][] = [
  [/\bgit\b[^;&|\n]*\bpush\b[^;&|\n]*--no-verify\b/, 'git push --no-verify skips the user\'s ok'],
  [/\bgit\b[^;&|\n]*(\s-c\s*|\bconfig\b(?![^;&|\n]*--get)[^;&|\n]*|--config-env[= ]\s*)['"]?core\.hookspath/i, 'core.hooksPath switches the app\'s checks off'],
  [/\b(GIT_CONFIG(_\w+)?|CM2_\w+)\+?=/, 'GIT_CONFIG_* and CM2_* belong to the app'],
  [/\bunset\b[^;&|\n]*\b(GIT_CONFIG|CM2_)/, 'GIT_CONFIG_* and CM2_* belong to the app'],
  [/\benv\s+(-\S+\s+)*(-i|-|-u|--ignore-environment|--unset\S*)(\s|$)[^;&|\n]*\b(git|gh|sh|bash|zsh)\b/, 'a cleaned environment switches the app\'s checks off'],
  [/(^|[\s;&|("'`=])[\w./~$-]*\/gh\s+(-\S+\s+\S+\s+)*(pr|api|repo|alias)\b/, 'call gh by its name, not by its path'],
  [/(>|\b(cp|mv|tee|rm|ln|dd|sed|install|truncate)\b)[^;&|\n]*\.git\/(refs|packed-refs|hooks)/, 'the files in .git are never written by hand'],
  [/(>|\b(cp|mv|tee|rm|ln|dd|sed|chmod|truncate)\b)[^;&|\n]*\.code-maxxer-2\/(git-hooks|agent-bin|agent-zsh)/, 'the app\'s checks are never changed'],
  // Refused half-way, git has already dropped the branch being renamed
  [/\bgit\b[^;&|\n]*\bbranch\s+(-\S+\s+)*(-m|-M|--move)\b[^;&|\n]*\b(main|master)\b/, 'main is never renamed or replaced by another branch'],
  [/\b(curl|wget|http|https|node|python3?)\b[\s\S]*api\.github\.com[\s\S]*(\/merges?\b|\/git\/refs|\/contents\/|mergePullRequest|updateRef)/, 'merge with gh pr merge, not with the API']
]

/** Why this command isn't run, or null when it's fine. */
export function bypassOf(command: string): string | null {
  for (const [re, why] of BYPASS) if (re.test(command)) return why
  return null
}

/** A file an agent never writes: git's own refs and hooks, and the app's checks. */
export const guardedFile = (path: string): boolean => /\/\.git\/(refs|packed-refs|hooks|config)|\/\.code-maxxer-2\/(git-hooks|agent-bin|agent-zsh)(\/|$)/.test(path)

export const bypassText = (why: string) =>
  `Not run: ${why}. Merges into main and pushes wait for the user's click in the chat: run the plain command and the app asks them. Don't look for another way; if they refuse, stop and tell them.`

const VALUED = new Set(['-R', '--repo', '-b', '--body', '-F', '--body-file', '-t', '--subject', '-A', '--author-email', '--match-head-commit'])

/** What a gh command does to a branch: a PR merge (which one, in which repo), a write through the API that could merge, or nothing. */
export function ghIntent(args: string[]): { kind: 'merge'; selector: string | null; repo: string | null } | { kind: 'api' } | null {
  const pos: string[] = []
  let repo: string | null = null
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a.startsWith('--repo=')) repo = a.slice(7)
    else if (VALUED.has(a) && pos[0] !== 'api') {
      if (a === '-R' || a === '--repo') repo = args[i + 1] ?? null
      i++
    } else if (!a.startsWith('-')) pos.push(a)
    else if (/^-R./.test(a)) repo = a.slice(2)
  }
  if (pos[0] === 'pr' && pos[1] === 'merge') return { kind: 'merge', selector: pos[2] ?? null, repo }
  if (pos[0] === 'alias' && (pos[1] === 'set' || pos[1] === 'import')) return { kind: 'api' }
  if (pos[0] !== 'api') return null
  const all = args.join('\n')
  if (/graphql/.test(all)) return /merge|updateRef|createCommitOnBranch|enablePullRequestAutoMerge|--input|query=@/i.test(all) ? { kind: 'api' } : null
  const writes = args.some((a) => /^(-f|-F|--field|--raw-field|--input)/.test(a)) || /(^|\n)(-X\s*\n?|--method[=\n])\s*(PUT|POST|PATCH|DELETE)/i.test(all)
  return writes && /\/(merges?|merge-upstream|git\/refs|contents)(\/|\n|$|\?)/.test(all) ? { kind: 'api' } : null
}
