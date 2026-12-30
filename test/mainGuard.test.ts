import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bypassOf, ghIntent, guardedFile } from '../src/shared/mainGuard.ts'

test('the ways around the gate are refused', () => {
  for (const c of [
    'git push --no-verify', 'cd x && git push origin main --no-verify', 'git -c core.hooksPath=/dev/null merge feat', 'git config core.hooksPath x',
    'GIT_CONFIG_COUNT=0 git merge feat', 'unset CM2_BRIDGE_URL; git merge feat', 'env -i git merge feat', 'git branch -M feat main', 'env -u CM2_BRIDGE_URL git push', '/opt/homebrew/bin/gh pr merge 3',
    'echo abc > .git/refs/heads/main', 'rm ~/.code-maxxer-2/git-hooks/reference-transaction', 'curl -X PUT https://api.github.com/repos/a/b/pulls/1/merge'
  ]) assert.ok(bypassOf(c), c)
})
test('everyday commands pass', () => {
  for (const c of [
    'git status', 'git commit -m "feat: x"', 'git push -u origin HEAD', 'git merge main', 'git config --get core.hooksPath', 'gh pr merge 3', 'gh pr view', 'env FOO=1 npm test',
    'npm run build > out.log', 'cat .git/HEAD', 'curl https://api.github.com/repos/a/b', 'which /opt/homebrew/bin/gh'
  ]) assert.equal(bypassOf(c), null, c)
})
test('gh: only what moves a branch', () => {
  assert.deepEqual(ghIntent(['pr', 'merge', '12', '--squash', '-R', 'a/b']), { kind: 'merge', selector: '12', repo: 'a/b' })
  assert.deepEqual(ghIntent(['-R', 'a/b', 'pr', 'merge', '--subject', 'x']), { kind: 'merge', selector: null, repo: 'a/b' })
  assert.deepEqual(ghIntent(['api', '-X', 'PUT', 'repos/a/b/pulls/1/merge']), { kind: 'api' })
  assert.deepEqual(ghIntent(['api', 'repos/a/b/merges', '-f', 'base=main']), { kind: 'api' })
  assert.equal(ghIntent(['api', 'repos/a/b/pulls/1/merge']), null)
  assert.equal(ghIntent(['pr', 'list', '--search', 'merge']), null)
})
test('guarded files', () => {
  assert.ok(guardedFile('/a/.git/refs/heads/main'))
  assert.ok(!guardedFile('/a/src/.gitignore'))
})
