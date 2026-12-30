import { useEffect, useState } from 'react'
import { FolderOpen, FolderPlus } from 'lucide-react'
import { actions, getState, projectError } from '@/lib/store'
import { t } from '@/lib/i18n'
import { Dialog } from '../affect/dialog'
import { Button } from '../affect/button'
import { TextField } from '../affect/text-field'

/**
 * A project from scratch: a new folder with a git repository, added as a project. Nothing is sent to the agent:
 * the user decides what happens next.
 */
export function NewProjectDialog({ onClose, folderId }: { onClose: () => void; folderId?: string }) {
  const [name, setName] = useState('')
  const [parent, setParent] = useState('')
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
      </div>
    </Dialog>
  )
}
