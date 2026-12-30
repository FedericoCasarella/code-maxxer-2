/**
 * The project's secrets (API keys, tokens): typed by the user in the chat card an agent asks with, or in the project's
 * settings, kept encrypted on this Mac (AES-256-GCM, the Recon master key). Agents never get the value in text: it
 * reaches them as an environment variable of their runs and terminals, and in a gitignored env file when they ask for one.
 */
import { readFile, writeFile } from 'node:fs/promises'
import { join, normalize, isAbsolute } from 'node:path'
import { execFile } from 'node:child_process'
import { db } from '../db'
import { decrypt, encrypt } from '../recon/secrets'
import { bin, shellEnv } from './bins'

type Stored = Record<string, { value: string; at: number }>
const key = (projectId: string) => `secrets:${projectId}`
export const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

const load = async (projectId: string) => (await db.getSetting<Stored>(key(projectId))) ?? {}

/** Names and dates only: values never leave the main process */
export async function listSecrets(projectId: string): Promise<{ name: string; at: number }[]> {
  return Object.entries(await load(projectId))
    .map(([name, s]) => ({ name, at: s.at }))
    .sort((a, b) => a.name.localeCompare(b.name))
}
export async function setSecret(projectId: string, name: string, value: string) {
  if (!NAME.test(name)) throw new Error('A secret name has letters, digits and _ only, and does not start with a digit')
  if (!value) throw new Error('The value is empty')
  const all = await load(projectId)
  all[name] = { value: encrypt(value), at: Date.now() }
  await db.setSetting(key(projectId), all)
}
export async function removeSecret(projectId: string, name: string) {
  const all = await load(projectId)
  delete all[name]
  await db.setSetting(key(projectId), all)
}
export async function hasSecret(projectId: string, name: string) {
  return !!(await load(projectId))[name]
}
/** NAME=value for the project's runs and terminals */
export async function secretEnv(projectId: string | null | undefined): Promise<Record<string, string>> {
  if (!projectId) return {}
  const out: Record<string, string> = {}
  for (const [name, s] of Object.entries(await load(projectId))) {
    try {
      const v = decrypt(s.value)
      if (v) out[name] = v
    } catch { /* another machine's key */ }
  }
  return out
}

const ignored = (cwd: string, file: string) =>
  new Promise<boolean>((ok) => execFile(bin('git'), ['check-ignore', '-q', file], { cwd, env: shellEnv() }, (e) => ok(!e)))

/**
 * Writes NAME=value into an env file of the branch (its line replaced, or added), only if git ignores that file:
 * a secret never ends up in a commit. The text says what happened, without the value.
 */
export async function writeSecretFile(projectId: string, name: string, folder: string, file: string): Promise<string> {
  const rel = normalize(file)
  if (isAbsolute(rel) || rel.startsWith('..')) return `Not written: ${file} must be a path inside the branch folder.`
  const value = (await secretEnv(projectId))[name]
  if (!value) return `Not written: ${name} is not saved.`
  if (!(await ignored(folder, rel))) return `Not written: git does not ignore ${rel}, so the secret would be committed. Add it to .gitignore, then ask again.`
  const path = join(folder, rel)
  const text = await readFile(path, 'utf8').catch(() => '')
  const line = `${name}=${/[\s#"'$]/.test(value) ? JSON.stringify(value) : value}`
  const lines = text ? text.replace(/\n$/, '').split('\n') : []
  const at = lines.findIndex((l) => l.replace(/^export\s+/, '').startsWith(`${name}=`))
  if (at >= 0) lines[at] = line
  else lines.push(line)
  await writeFile(path, lines.join('\n') + '\n', { mode: 0o600 })
  return `${name} written to ${rel}.`
}
