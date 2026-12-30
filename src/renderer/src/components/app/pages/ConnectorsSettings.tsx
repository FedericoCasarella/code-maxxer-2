import { useEffect, useState } from 'react'
import { Cable, Check, KeyRound, LogIn, LogOut, MoreHorizontal, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react'
import type { Connector, ConnectorAuth, ConnectorTest } from '@shared/connectors'
import { t } from '@/lib/i18n'
import { Badge } from '../../affect/badge'
import { Button } from '../../affect/button'
import { AlertDialog, Dialog } from '../../affect/dialog'
import { DropdownMenu } from '../../affect/dropdown-menu'
import { EmptyState } from '../../affect/empty-state'
import { SegmentedControl } from '../../affect/segmented-control'
import { Spinner } from '../../affect/spinner'
import { Switch } from '../../affect/switch'
import { TextField } from '../../affect/text-field'
import { Marquee } from '../Marquee'
import { Group, Row } from './SettingsPage'

const clean = (e: unknown) => String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

/** Settings › Connectors: remote MCP servers every agent can use, added by URL with no auth, a token or OAuth. */
export function ConnectorsSettings() {
  const [items, setItems] = useState<Connector[] | null>(null)
  const [editing, setEditing] = useState<Connector | 'new' | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const reload = () => void window.cm.connectors.list().then(setItems)
  useEffect(reload, [])

  if (!items) return <div className="flex justify-center py-10"><Spinner size={14} /></div>
  const shown = open ? items.find((c) => c.id === open) : null
  if (shown) return <ConnectorPage c={shown} onBack={() => setOpen(null)} onEdit={() => setEditing(shown)} onChanged={reload} editing={editing} setEditing={setEditing} />

  return (
    <>
      <div className="mb-4 flex justify-end">
        <Button size="sm" iconRight={<Plus size={13} />} onClick={() => setEditing('new')}>
          {t('Add connector')}
        </Button>
      </div>
      {items.length === 0 ? (
        <EmptyState title={t('No connectors yet')} action={<Button size="sm" variant="secondary" iconRight={<Plus size={13} />} onClick={() => setEditing('new')}>{t('Add connector')}</Button>} />
      ) : (
        <Group title={t('Connectors')}>
          {items.map((c) => (
            <button key={c.id} onClick={() => setOpen(c.id)} className="flex min-h-[52px] w-full items-center gap-3 px-4 py-3 text-left hover:bg-white/[.03]">
              <span className="grid size-7 shrink-0 place-items-center rounded-lg border border-line bg-panel text-dim"><Cable size={14} /></span>
              <span className="min-w-0 flex-1">
                <span className="block text-[13px] text-ink">{c.name}</span>
                <Marquee className="block text-[12px] text-mute" delay={300}>{c.url}</Marquee>
              </span>
              <StatusBadge c={c} />
            </button>
          ))}
        </Group>
      )}
      {editing && <ConnectorDialog c={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={(c) => { reload(); setEditing(null); setOpen(c.id) }} />}
    </>
  )
}

function StatusBadge({ c }: { c: Connector }) {
  if (!c.enabled) return <Badge tone="neutral">{t('Off')}</Badge>
  if (c.auth === 'oauth' && !c.signedIn) return <Badge tone="warning">{t('Sign in needed')}</Badge>
  if (c.testedAt) return <Badge tone="success">{t('{n} tools', { n: c.tools.length })}</Badge>
  return <Badge tone="neutral">{t('Not tested')}</Badge>
}

const AUTH_LABEL: Record<ConnectorAuth, string> = { none: 'No auth', token: 'Token', oauth: 'OAuth' }

/** One connector: its state, the connection test, the sign-in, and its tools – each one on or off */
function ConnectorPage({
  c, onBack, onEdit, onChanged, editing, setEditing
}: {
  c: Connector
  onBack: () => void
  onEdit: () => void
  onChanged: () => void
  editing: Connector | 'new' | null
  setEditing: (v: Connector | 'new' | null) => void
}) {
  const [busy, setBusy] = useState<'test' | 'signin' | null>(null)
  const [result, setResult] = useState<ConnectorTest | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [removing, setRemoving] = useState(false)

  const runTest = async () => {
    setBusy('test')
    setError(null)
    try {
      setResult(await window.cm.connectors.test(c.id))
      onChanged()
    } finally {
      setBusy(null)
    }
  }
  const signIn = async () => {
    setBusy('signin')
    setError(null)
    try {
      await window.cm.connectors.signIn(c.id)
      onChanged()
      setBusy(null)
      await runTest()
    } catch (e) {
      setError(t(clean(e)))
      setBusy(null)
    }
  }
  const tools = result?.ok ? result.tools : c.tools

  return (
    <>
      <div className="mb-4 flex items-center gap-2">
        <Button size="sm" variant="ghost" onClick={onBack}>
          {t('Connectors')}
        </Button>
        <span className="text-mute">/</span>
        <span className="text-[14px] font-medium text-ink">{c.name}</span>
        <StatusBadge c={c} />
        <div className="flex-1" />
        <DropdownMenu
          align="end"
          width={200}
          items={[
            { label: t('Edit'), icon: <Pencil size={14} />, onSelect: onEdit },
            ...(c.auth === 'oauth' && c.signedIn ? [{ label: t('Sign out'), icon: <LogOut size={14} />, onSelect: () => void window.cm.connectors.signOut(c.id).then(onChanged) }] : []),
            { label: t('Remove connector'), icon: <Trash2 size={14} />, danger: true, divider: true, onSelect: () => setRemoving(true) }
          ]}
          trigger={({ triggerProps }) => (
            <button {...triggerProps} aria-label={t('Connector actions')} className="grid size-7 place-items-center rounded-md text-mute hover:bg-white/[.06] hover:text-ink aria-expanded:bg-white/[.06]">
              <MoreHorizontal size={15} />
            </button>
          )}
        />
      </div>

      <Group title={t('Connection')}>
        <Row label={t('URL')} hint={<span className="font-mono">{c.url}</span>} />
        <Row label={t('Authentication')} hint={t(AUTH_LABEL[c.auth])}>
          {c.auth === 'oauth' && (
            <Button size="sm" variant={c.signedIn ? 'secondary' : 'primary'} loading={busy === 'signin'} iconRight={<LogIn size={13} />} onClick={() => void signIn()}>
              {c.signedIn ? t('Sign in again') : t('Sign in')}
            </Button>
          )}
        </Row>
        <Row label={t('Available to the agents')}>
          <Switch checked={c.enabled} onChange={(e) => void window.cm.connectors.setEnabled(c.id, e.currentTarget.checked).then(onChanged)} aria-label={t('Available to the agents')} />
        </Row>
        <Row
          label={t('Test the connection')}
          hint={
            result
              ? result.ok
                ? t('Connected: {n} tools', { n: result.tools.length })
                : <span className="text-bad">{t(result.error ?? 'Failed')}</span>
              : c.testedAt
                ? t('Last tested {date}', { date: new Date(c.testedAt).toLocaleString() })
                : undefined
          }
        >
          <Button size="sm" variant="secondary" loading={busy === 'test'} iconRight={<RefreshCw size={13} />} onClick={() => void runTest()}>
            {t('Test')}
          </Button>
        </Row>
      </Group>
      {error && <div className="mb-4 rounded-lg bg-bad/10 px-3 py-2 text-[12px] text-bad">{error}</div>}

      {tools.length > 0 && (
        <Group title={t('Tools ({n})', { n: tools.length })}>
          {tools.map((tool) => {
            const on = !c.disabledTools.includes(tool.name)
            return (
              <Row key={tool.name} label={tool.title || tool.name} hint={tool.description ? <span className="line-clamp-2">{tool.description}</span> : undefined}>
                <Switch
                  checked={on}
                  onChange={(e) => void window.cm.connectors.setTool(c.id, tool.name, e.currentTarget.checked).then(onChanged)}
                  aria-label={tool.title || tool.name}
                />
              </Row>
            )
          })}
        </Group>
      )}

      {editing && editing !== 'new' && <ConnectorDialog c={editing} onClose={() => setEditing(null)} onSaved={() => { onChanged(); setEditing(null) }} />}
      {removing && (
        <AlertDialog
          open
          onOpenChange={(o) => !o && setRemoving(false)}
          title={t('Remove {name}?', { name: c.name })}
          description={t('The agents stop using it, and its token or sign-in is deleted from this Mac.')}
          confirmLabel={t('Remove')}
          danger
          onConfirm={async () => {
            await window.cm.connectors.remove(c.id)
            onChanged()
            onBack()
          }}
        />
      )}
    </>
  )
}

/** Adds or edits a connector: a name, its MCP URL and how it signs in */
function ConnectorDialog({ c, onClose, onSaved }: { c: Connector | null; onClose: () => void; onSaved: (c: Connector) => void }) {
  const [name, setName] = useState(c?.name ?? '')
  const [url, setUrl] = useState(c?.url ?? '')
  const [auth, setAuth] = useState<ConnectorAuth>(c?.auth ?? 'none')
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const ready = !!name.trim() && !!url.trim() && (auth !== 'token' || !!token.trim() || !!c?.hasToken) && !busy

  const submit = async () => {
    if (!ready) return
    setBusy(true)
    setError(null)
    try {
      onSaved(await window.cm.connectors.save({ id: c?.id, name: name.trim(), url: url.trim(), auth, token: auth === 'token' ? token.trim() : null }))
    } catch (e) {
      setError(t(clean(e)))
      setBusy(false)
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && !busy && onClose()}
      title={c ? t('Edit connector') : t('Add connector')}
      size="sm"
      footer={
        <>
          <Button variant="secondary" size="sm" disabled={busy} onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button size="sm" loading={busy} disabled={!ready} iconRight={<Check size={13} />} onClick={() => void submit()}>
            {c ? t('Save') : t('Add')}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <TextField autoFocus label={t('Name')} placeholder="Flowspace" value={name} onChange={(e) => setName(e.target.value)} />
        <TextField label={t('MCP server URL')} placeholder="https://…/mcp" value={url} onChange={(e) => setUrl(e.target.value)} error={error ?? undefined} />
        <div className="space-y-1.5">
          <div className="text-[12.5px] font-medium text-ink">{t('Authentication')}</div>
          <SegmentedControl
            size="sm"
            fullWidth
            value={auth}
            onChange={setAuth}
            options={[
              { value: 'none', label: t('No auth') },
              { value: 'token', label: t('Token'), icon: <KeyRound size={13} /> },
              { value: 'oauth', label: t('OAuth'), icon: <LogIn size={13} /> }
            ]}
          />
        </div>
        {auth === 'token' && (
          <TextField
            label={t('Token')}
            type="password"
            placeholder={c?.hasToken ? '••••••••' : ''}
            value={token}
            onChange={(e) => setToken(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void submit()}
          />
        )}
      </div>
    </Dialog>
  )
}
