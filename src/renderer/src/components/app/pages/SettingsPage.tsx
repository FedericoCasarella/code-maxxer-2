import { ConnectorsSettings } from './ConnectorsSettings'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Cable, ArrowLeft, Bot, Send, Check, Copy, Cpu, Eye, EyeOff, Info, KeyRound, Plug, RefreshCw, Search, SlidersHorizontal, X, Zap, Image as ImageIcon } from 'lucide-react'
import type { McpInfo, Provider } from '@shared/types'
import { actions, useStore, type SettingsSection } from '@/lib/store'
import { cn, timeAgo } from '@/lib/utils'
import { setUiLang, t, UI_LANGS, uiLang, type UiLang } from '@/lib/i18n'
import { Select } from '../../affect/select'
import { Switch } from '../../affect/switch'
import { Kbd } from '../../affect/kbd'
import { Spinner } from '../../affect/spinner'
import { ConfirmDialog } from '../ConfirmDialog'
import { Github, ProviderLogo } from '../Logos'
import { ModelSelect } from '../ModelSelect'
import { SkillsSettings } from './SkillsSettings'
import { AgentsPage } from './AgentsPage'
import { ExchangeSettings } from './ExchangeSettings'
import { ImageGenSettings } from './ImageGenSettings'
import { ProjectSettings } from './ProjectSettings'
import { ProjectAvatar } from '../Sidebar'
import { Marquee } from '../Marquee'
import { TextField } from '../../affect/text-field'

const NAV: { group: string; items: { id: SettingsSection; label: string; icon: ReactNode; keywords: string }[] }[] = [
  {
    group: 'AI',
    items: [
      { id: 'general', label: 'General', icon: <SlidersHorizontal size={15} />, keywords: 'default model effort access' },
      { id: 'providers', label: 'Providers', icon: <Cpu size={15} />, keywords: 'claude codex opencode cli version models' },
      { id: 'agents', label: 'Agents', icon: <Bot size={15} />, keywords: 'personas planner builder qa reviewer instructions custom handle mention' },
      { id: 'skills', label: 'Skills', icon: <Zap size={15} />, keywords: 'skills skill.md install files instructions' }
    ]
  },
  {
    group: 'Connections',
    items: [
      { id: 'imagegen', label: 'Image generation', icon: <ImageIcon size={15} />, keywords: 'image generation higgsfield gpt openai design mode previews' },
      { id: 'connectors', label: 'Connectors', icon: <Cable size={15} />, keywords: 'connectors mcp flowspace linear notion oauth token tools servers integrations' },
      { id: 'mcp', label: 'MCP server', icon: <Plug size={15} />, keywords: 'mcp hermes external agents token auth http' },
      { id: 'github', label: 'GitHub', icon: <Github size={14} />, keywords: 'github gh issues board project scope' },
      { id: 'exchange', label: 'Exchange', icon: <Send size={15} />, keywords: 'telegram bot phone notifications questions decisions chat exchange' }
    ]
  },
  {
    group: 'Account',
    items: [
      { id: 'license', label: 'License', icon: <KeyRound size={15} />, keywords: 'license key pro activate' },
      { id: 'about', label: 'About', icon: <Info size={15} />, keywords: 'version about repository' }
    ]
  }
]

/** Settings: its own page (sidebar of sections + cards), like a desktop app's preferences. */
export function SettingsPage(_: { leftCollapsed: boolean; onExpandLeft: () => void }) {
  const section = useStore((s) => s.settingsSection)
  const allProjects = useStore((s) => s.projects)
  const space = useStore((s) => s.space)
  const [q, setQ] = useState('')
  const groups = useMemo(() => {
    const s = q.trim().toLowerCase()
    // Each project of this workspace has its own page, under the app's sections.
    const projects = allProjects.filter((p) => p.spaceId === space)
    const nav = [
      ...NAV,
      ...(projects.length
        ? [{ group: 'Projects', items: projects.map((p) => ({ id: `project:${p.id}` as SettingsSection, label: p.name, icon: <ProjectAvatar p={p} className="size-4 rounded text-[9px]" />, keywords: 'project preview dev server hooks setup archive formatter color icon remove' })) }]
        : [])
    ]
    return nav.map((g) => ({ ...g, items: g.items.filter((i) => !s || `${i.label} ${t(i.label)} ${i.keywords}`.toLowerCase().includes(s)) })).filter((g) => g.items.length)
  }, [q, allProjects, space])
  const projectId = section.startsWith('project:') ? section.slice(8) : null
  const title = projectId ? (allProjects.find((p) => p.id === projectId)?.name ?? t('Project')) : t(NAV.flatMap((g) => g.items).find((i) => i.id === section)?.label ?? 'Settings')

  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && !document.querySelector('[role=alertdialog]') && actions.setView('chat')
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [])

  return (
    <div className="flex min-h-0 flex-1">
      <aside className="flex w-[264px] shrink-0 flex-col border-r border-line bg-bg">
        {/* traffic-light lane, then "Back to app" on its own row above the search */}
        <div className="drag h-11 shrink-0" />
        <div className="px-3 pb-2">
          <button onClick={() => actions.setView('chat')} className="flex h-8 w-full items-center gap-2 rounded-lg px-2.5 text-[13px] text-dim hover:bg-white/[.05] hover:text-ink">
            <ArrowLeft size={14} /> {t('Back to app')}
          </button>
        </div>
        <div className="px-3 pb-3">
<TextField size="sm" prefix={<Search size={13} />} suffix={<Kbd keys={['⌘', ',']} />} aria-label={t('Search settings')} placeholder={t('Search settings')} value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <nav className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
          {groups.map((g) => (
            <div key={g.group} className="mb-3">
              <div className="px-2.5 pb-1 text-[10.5px] font-semibold text-mute">{g.group === 'AI' ? g.group : t(g.group)}</div>
              {g.items.map((i) => (
                <button
                  key={i.id}
                  onClick={() => actions.setSettingsSection(i.id)}
                  className={cn('flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-[13px]', section === i.id ? 'bg-white/[.07] text-ink' : 'text-dim hover:bg-white/[.03] hover:text-ink')}
                >
                  <span className={section === i.id ? 'text-ink' : 'text-mute'}>{i.icon}</span>
                  <Marquee className="min-w-0 flex-1 text-left" delay={300}>{i.id.startsWith('project:') ? i.label : t(i.label)}</Marquee>
                </button>
              ))}
            </div>
          ))}
        </nav>
      </aside>

      <main className="flex min-w-0 flex-1 flex-col bg-panel">
        <header className="drag flex h-11 shrink-0 items-center gap-2 border-b border-line px-5 text-[12.5px]">
          <span className="text-mute">{t('Settings')}</span>
          <span className="text-mute">/</span>
          <span className="text-ink">{title}</span>
          <div className="flex-1" />
          <button onClick={() => actions.setView('chat')} className="no-drag grid size-7 place-items-center rounded-md text-mute hover:bg-white/[.06] hover:text-ink" aria-label={t('Close settings')}>
            <X size={15} />
          </button>
        </header>
        {section === 'agents' ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <AgentsPage leftCollapsed={false} onExpandLeft={() => {}} embedded />
          </div>
        ) : section === 'skills' ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <SkillsSettings />
          </div>
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <div className="mx-auto max-w-[720px] px-6 py-6">
              {section === 'general' && <General />}
              {section === 'providers' && <Providers />}
              {section === 'imagegen' && <ImageGenSettings />}
              {section === 'connectors' && <ConnectorsSettings />}
              {section === 'mcp' && <Mcp />}
              {section === 'github' && <GithubSection />}
              {section === 'exchange' && <ExchangeSettings />}
              {section === 'license' && <LicenseSection />}
              {section === 'about' && <About />}
              {projectId && <ProjectSettings id={projectId} />}
            </div>
          </div>
        )}
      </main>
    </div>
  )
}

export function Group({ title, children, hint, icon }: { title: string; children: ReactNode; hint?: string; icon?: ReactNode }) {
  return (
    <section className="mb-7">
      <h2 className="mb-2 flex items-center gap-2 text-[14px] font-semibold">
        {icon}
        {title}
      </h2>
      {hint && <p className="-mt-1 mb-2 text-[12px] text-mute">{hint}</p>}
      <div className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-raised/40">{children}</div>
    </section>
  )
}
export function Row({ label, hint, children }: { label: string; hint?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex min-h-[52px] items-center gap-4 px-4 py-3">
      <div className="min-w-0 flex-1">
        <div className="text-[13px] text-ink">{label}</div>
        {hint && <div className="mt-0.5 text-[12px] text-mute">{hint}</div>}
      </div>
      {children}
    </div>
  )
}

const PREFS_KEY = 'cm2.composer'
function General() {
  const read = () => {
    try {
      return JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}')
    } catch {
      return {}
    }
  }
  const [prefs, setPrefs] = useState<any>(read)
  const save = (p: object) => {
    const next = { ...read(), ...p }
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(next))
    } catch { /* ignore */ }
    setPrefs(next)
  }
  return (
    <>
      <Group title={t('New chats')} hint={t('What the composer starts with. You can change it per message.')}>
        <Row label={t('Default model')}>
          <div className="w-64">
            <ModelSelect trigger="field" side="bottom" value={prefs.model ?? 'claude-opus-5-5'} onChange={(id) => id && save({ model: id })} />
          </div>
        </Row>
        <Row label={t('Full access')} hint={t('The agent edits and runs commands without asking. Off: it accepts edits, asks before risky commands.')}>
          <Switch checked={prefs.fullAccess ?? true} onChange={(e) => save({ fullAccess: e.currentTarget.checked })} aria-label={t('Full access')} />
        </Row>
      </Group>
      <Group title={t('Tokens')} hint={t('Ways to spend less without losing quality.')}>
        <SavedSwitch off k="context:compact" label="Compact context" hint="Each request starts fresh with short notes of the earlier turns; the agent reads old turns back only when it needs them." />
        <SavedSwitch k="model:smallTasks" label="Cheapest model for small tasks" hint="Git operations asked in a few words (push, merge, commit…) run on Claude Haiku." />
      </Group>
      <Group title={t('Notifications')} hint={t('When a run ends or the agent asks you something, while you are in another app.')}>
        <SavedSwitch k="notify:desktop" label="Desktop notifications" hint="A macOS notification; click it to open the branch." />
        <SavedSwitch k="notify:sound" label="Sound" hint="The code-maxxer sound." />
      </Group>
      <Group title={t('Language')}>
        <Row label={t('Interface')}>
          <div className="w-64">
            <Select
              size="sm"
              aria-label={t('Interface language')}
              value={uiLang()}
              options={Object.entries(UI_LANGS).map(([value, label]) => ({ value, label }))}
              onChange={(v) => setUiLang(v as UiLang)}
            />
          </div>
        </Row>
        <Row label={t('Models')} hint={t('Replies, plans, questions, reviews and lessons. Code stays as it is.')}>
          <ModelLanguage />
        </Row>
      </Group>
      <Group title={t('Shortcuts')}>
        <Row label={t('Settings')}><Kbd keys={['⌘', ',']} /></Row>
        <Row label={t('Jump to branch')}><Kbd keys={['⌘', 'K']} /></Row>
        <Row label={t('New branch')}><Kbd keys={['⌘', 'N']} /></Row>
        <Row label={t('Previous / next branch')}><Kbd keys={['⌘', '⇧', '↑']} /></Row>
        <Row label={t('Filter files')}><Kbd keys={['⌘', 'P']} /></Row>
      </Group>
    </>
  )
}

/** An on/off app setting kept in the database (on unless turned off). */
function SavedSwitch({ k, label, hint, off }: { /** Off unless turned on */ off?: boolean; k: 'context:compact' | 'model:smallTasks' | 'notify:desktop' | 'notify:sound'; label: string; hint: string }) {
  const [on, setOn] = useState<boolean | null>(null)
  useEffect(() => void window.cm.setting.get(k).then((v) => setOn(off ? v === true : v !== false)), [k, off])
  return (
    <Row label={t(label)} hint={t(hint)}>
      {on === null ? (
        <Spinner size={13} />
      ) : (
        <Switch
          checked={on}
          aria-label={t(label)}
          onChange={(e) => {
            const v = e.currentTarget.checked
            setOn(v)
            void window.cm.setting.set(k, v)
          }}
        />
      )}
    </Row>
  )
}

function ModelLanguage() {
  const [st, setSt] = useState<{ models: string; options: Record<string, string> } | null>(null)
  useEffect(() => void window.cm.language.get().then(setSt), [])
  if (!st) return <Spinner size={13} />
  return (
    <div className="w-64">
      <Select
        size="sm"
        aria-label={t('Language of the models')}
        value={st.models}
        options={Object.entries(st.options).map(([value, label]) => ({ value, label: value === 'auto' ? t(label) : label }))}
        onChange={(v) => {
          setSt({ ...st, models: v })
          void window.cm.language.set(v)
        }}
      />
    </div>
  )
}

function Providers() {
  const [list, setList] = useState<{ id: Provider; name: string; path: string; version: string | null }[] | null>(null)
  const models = useStore((s) => s.models)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    void window.cm.providersStatus().then(setList)
  }, [])
  return (
    <Group title={t('Agent CLIs')} hint={t('code-maxxer drives these command-line agents with your own logins and subscriptions.')}>
      {!list ? (
        <div className="flex justify-center py-6"><Spinner size={14} /></div>
      ) : (
        list.map((p) => (
          <Row
            key={p.id}
            label={p.name}
            hint={<span className="font-mono text-[11px]">{p.version ? `${p.version} · ${p.path}` : t('Not found ({path})', { path: p.path })}</span>}
          >
            <span className="flex items-center gap-2 text-[12px] text-dim">
              <ProviderLogo provider={p.id} size={16} />
              {t('{n} models', { n: models.filter((m) => m.provider === p.id).length })}
              <span className={cn('size-2 rounded-full', p.version ? 'bg-ok' : 'bg-bad')} />
            </span>
          </Row>
        ))
      )}
      <Row label={t('Model lists')} hint={t("Codex models come from its app server, OpenCode's from `opencode models`.")}>
        <button
          onClick={async () => {
            setBusy(true)
            await actions.reloadModels(true)
            setBusy(false)
          }}
          className="flex h-8 items-center gap-1.5 rounded-lg border border-line px-3 text-[12.5px] text-dim hover:text-ink"
        >
          {busy ? <Spinner size={12} /> : <RefreshCw size={13} />} {t('Refresh')}
        </button>
      </Row>
    </Group>
  )
}

function Mcp() {
  const [info, setInfo] = useState<McpInfo | null>(null)
  const [show, setShow] = useState(false)
  const [copied, setCopied] = useState<string | null>(null)
  const [rotate, setRotate] = useState(false)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    void window.cm.mcpInfo().then(setInfo)
  }, [])
  if (!info) return <div className="flex justify-center py-10"><Spinner size={14} /></div>
  const config = JSON.stringify(
    { mcpServers: { 'code-maxxer': { type: 'http', url: info.url || 'http://127.0.0.1:3727/mcp', ...(info.auth ? { headers: { Authorization: `Bearer ${info.token}` } } : {}) } } },
    null,
    2
  )
  const copy = (k: string, v: string) => {
    void navigator.clipboard.writeText(v)
    setCopied(k)
    setTimeout(() => setCopied(null), 1400)
  }
  const configure = async (patch: { enabled?: boolean; auth?: boolean }) => {
    setBusy(true)
    setInfo(await window.cm.configureMcp(patch))
    setBusy(false)
  }
  const CopyBtn = ({ k, v }: { k: string; v: string }) => (
    <button onClick={() => copy(k, v)} className="grid size-7 shrink-0 place-items-center rounded-md text-mute hover:bg-white/[.06] hover:text-ink" aria-label={t('Copy')}>
      {copied === k ? <Check size={13} /> : <Copy size={13} />}
    </button>
  )
  return (
    <>
      <Group title={t('MCP server')} hint={t('Lets outside agents such as Hermes drive code-maxxer: projects, branches, prompts, pipelines, issues, brain, scheduled runs.')}>
        <Row label={t('Enabled')} hint={info.running ? t('Listening on {url} (this Mac only)', { url: info.url }) : t('Off: no outside agent can reach code-maxxer.')}>
          {busy && <Spinner size={12} />}
          <Switch checked={info.enabled} onChange={(e) => void configure({ enabled: e.currentTarget.checked })} aria-label={t('Enable MCP server')} />
        </Row>
        <Row label={t('Require token')} hint={info.auth ? t('Clients must send Authorization: Bearer <token>.') : t('Any program on this Mac can call it. Keep this on unless you have a reason.')}>
          <Switch checked={info.auth} disabled={!info.enabled} onChange={(e) => void configure({ auth: e.currentTarget.checked })} aria-label={t('Require token')} />
        </Row>
      </Group>
      {info.enabled && (
        <Group title={t('Connect a client')}>
          <div className="flex flex-col gap-3 p-4">
            <Field label={t('URL (Streamable HTTP)')}>
              <code className="selectable min-w-0 flex-1 truncate font-mono text-[12px]">{info.url}</code>
              <CopyBtn k="url" v={info.url} />
            </Field>
            {info.auth && (
              <Field label={t('Bearer token')}>
                <code className="selectable min-w-0 flex-1 truncate font-mono text-[12px]">{show ? info.token : '•'.repeat(28)}</code>
                <button onClick={() => setShow((x) => !x)} className="grid size-7 place-items-center rounded-md text-mute hover:text-ink" aria-label={show ? t('Hide') : t('Show')}>
                  {show ? <EyeOff size={13} /> : <Eye size={13} />}
                </button>
                <CopyBtn k="token" v={info.token} />
                <button onClick={() => setRotate(true)} title={t('New token')} className="grid size-7 place-items-center rounded-md text-mute hover:bg-white/[.06] hover:text-ink" aria-label={t('New token')}>
                  <RefreshCw size={13} />
                </button>
              </Field>
            )}
            <div>
              <div className="mb-1 flex items-center text-[11.5px] font-medium text-dim">
                {t('Config to paste in Hermes')}
                <span className="ml-auto"><CopyBtn k="cfg" v={config} /></span>
              </div>
              <pre className="selectable max-h-56 overflow-auto rounded-lg border border-line bg-panel p-3 font-mono text-[11.5px] leading-relaxed text-dim">
                {show || !info.auth ? config : config.replace(info.token, '•'.repeat(12))}
              </pre>
            </div>
          </div>
        </Group>
      )}
      {rotate && (
        <ConfirmDialog
          title={t('Create a new token?')}
          confirmLabel={t('Create new token')}
          onClose={() => setRotate(false)}
          onConfirm={async () => setInfo(await window.cm.rotateMcpToken())}
        >
          {t('Clients using the current token stop working until you give them the new one.')}
        </ConfirmDialog>
      )}
    </>
  )
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <div className="mb-1 text-[11.5px] font-medium text-dim">{label}</div>
      <div className="flex h-9 items-center gap-1 rounded-lg border border-line bg-input pl-3 pr-1">{children}</div>
    </div>
  )
}

function GithubSection() {
  const [st, setSt] = useState<{ account: string | null; scopes: string | null } | null>(null)
  useEffect(() => {
    void window.cm.ghStatus().then(setSt)
  }, [])
  const hasProject = !!st?.scopes?.split(/,\s*/).includes('project')
  return (
    <Group title="GitHub CLI" hint={t('Used for the Issues mirror (GitHub Issues + Project board). Turn the mirror on per project from the Issues page.')}>
      <Row label={t('Account')} hint={st ? (st.account ?? t('Not logged in: run `gh auth login`')) : t('Checking…')}>
        <Github size={16} />
      </Row>
      <Row
        label={t('Permissions')}
        hint={st?.scopes ? <span className="font-mono text-[11px]">{st.scopes}</span> : '—'}
      >
        <span className={cn('rounded-md px-2 py-0.5 text-[11.5px]', hasProject ? 'bg-ok/12 text-ok' : 'bg-warn/12 text-warn')}>
          {hasProject ? t('Board ready') : t('Board needs `gh auth refresh -s project`')}
        </span>
      </Row>
    </Group>
  )
}

function LicenseSection() {
  const lic = useStore((s) => s.license)
  return (
    <Group title={t('License')} hint={t('code-maxxer is free to use; a license unlocks Pro on this Mac.')}>
      <Row label={lic?.state === 'active' ? `${lic.license?.plan ?? 'Pro'} · ${lic.license?.name}` : lic?.state === 'free' ? t('Free') : t('License {state}', { state: lic?.state ?? '…' })} hint={lic?.license?.email ?? (lic?.lastCheck ? t('Checked {t} ago', { t: timeAgo(lic.lastCheck) }) : undefined)}>
        {lic?.state === 'active' ? (
          <button
            onClick={async () => actions.setLicense(await window.cm.recheckLicense())}
            className="h-8 rounded-lg border border-line px-3 text-[12.5px] text-dim hover:text-ink"
          >
            {t('Check now')}
          </button>
        ) : (
          <button onClick={() => actions.openLicenseDialog(true)} className="h-8 rounded-lg bg-ink px-3 text-[12.5px] font-medium text-black">
            {t('Activate…')}
          </button>
        )}
      </Row>
    </Group>
  )
}

function About() {
  return (
    <Group title="code-maxxer">
      <Row label={t('Version')} hint={t('Prototype')}>
        <span className="font-mono text-[12px] text-dim">0.0.1</span>
      </Row>
      <Row label={t('Source')} hint={t('github.com/FedericoCasarella/code-maxxer-2 (private)')}>
        <button onClick={() => window.open('https://github.com/FedericoCasarella/code-maxxer-2', '_blank')} className="h-8 rounded-lg border border-line px-3 text-[12.5px] text-dim hover:text-ink">
          {t('Open')}
        </button>
      </Row>
    </Group>
  )
}
