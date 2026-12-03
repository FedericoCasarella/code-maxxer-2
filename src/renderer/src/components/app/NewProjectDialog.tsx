import { useEffect, useState } from 'react'
import { FolderOpen, FolderPlus } from 'lucide-react'
import { actions, getState, projectError } from '@/lib/store'
import { t } from '@/lib/i18n'
import { Dialog } from '../affect/dialog'
import { Button } from '../affect/button'
import { TextArea } from '../affect/text-area'
import { TextField } from '../affect/text-field'
import { loadPrefs } from './Composer'

/**
 * A project from scratch: a new folder with a git repository, added as a project. With a line on what to build,
 * the agent starts the scaffolding right away in the project's main chat.
 */
export function NewProjectDialog({ onClose, folderId }: { onClose: () => void; folderId?: string }) {
  const [name, setName] = useState('')
  const [parent, setParent] = useState('')
  const [what, setWhat] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    void window.cm.cloneDefaults().then((d) => setParent((p) => p || d.parent))
  }, [])
  const ready = !!name.trim() && !!parent.trim() && !busy

  const pick = async () => {
    const dir = await window.cm.pickFolder(parent || undefined)
    if (dir) setParent(dir)
  }
  const submit = async () => {
    if (!ready) return
    setBusy(true)
    setError(null)
    try {
      const p = await window.cm.createProject(name.trim(), parent.trim(), getState().space)
      if (folderId) await window.cm.updateProject(p.id, { folderId })
      await actions.openAddedProject(p)
      // What to build: the agent scaffolds it in the project's main chat
      const ws = getState().workspaces.find((w) => w.projectId === p.id)
      if (ws && what.trim()) {
        void window.cm.send({
          workspaceId: ws.id,
          text: t('Set up this new project from scratch: {what}. Create the structure, install the dependencies, make a first page that runs, then commit.', { what: what.trim() }),
          ...loadPrefs(),
          planFirst: false
        })
        window.dispatchEvent(new CustomEvent('cm-sent', { detail: ws.id }))
      }
      onClose()
    } catch (e: any) {
      setError(projectError(e) || t('Failed'))
      setBusy(false)
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && !busy && onClose()}
      title={t('New project')}
      size="sm"
      footer={
        <>
          <Button variant="secondary" size="sm" disabled={busy} onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button size="sm" loading={busy} disabled={!ready} iconRight={<FolderPlus size={13} />} onClick={() => void submit()}>
            {busy ? t('Creating') : t('Create')}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <TextField
          autoFocus
          label={t('Name')}
          placeholder="my-app"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void submit()}
          error={error ?? undefined}
        />
        <div className="flex items-end gap-2">
          <TextField className="min-w-0 flex-1" label={t('Destination')} value={parent} onChange={(e) => setParent(e.target.value)} />
          <Button variant="secondary" size="md" className="cm-clone-pick translate-y-px !h-[38px] !rounded-[11px]" iconRight={<FolderOpen size={14} />} onClick={() => void pick()}>
            {t('Choose')}
          </Button>
        </div>
        <TextArea
          label={t('What to build')}
          optional
          minRows={3}
          maxRows={8}
          value={what}
          onChange={(e) => setWhat(e.target.value)}
        />
      </div>
    </Dialog>
  )
}
