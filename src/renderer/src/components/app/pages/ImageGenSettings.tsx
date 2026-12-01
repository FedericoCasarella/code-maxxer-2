import { useEffect, useState } from 'react'
import { LogIn, Save } from 'lucide-react'
import type { ImageGenState } from '@shared/designer'
import { t } from '@/lib/i18n'
import { Badge } from '../../affect/badge'
import { Button } from '../../affect/button'
import { HiggsfieldSquare, OpenAISquare } from '../Logos'
import { SegmentedControl } from '../../affect/segmented-control'
import { Spinner } from '../../affect/spinner'
import { TextField } from '../../affect/text-field'
import { Group, Row } from './SettingsPage'

const clean = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

/** Settings → Image generation: the providers Design mode generates its previews with. Secrets stay in the main process. */
export function ImageGenSettings() {
  const [st, setSt] = useState<ImageGenState | null>(null)
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(
    () =>
      void window.cm.designer.imageGen().then(setSt),
    []
  )
  if (!st) return <div className="flex justify-center py-10"><Spinner size={14} /></div>
  // The CLI unless an API key was picked (an older main process doesn't say)
  const via = st.gpt.via ?? 'cli'

  const run = async (k: string, fn: () => Promise<ImageGenState>) => {
    setBusy(k)
    setError(null)
    try {
      setSt(await fn())
    } catch (e) {
      setError(clean(e))
    } finally {
      setBusy(null)
    }
  }
  const save = async (k: string, p: Parameters<typeof window.cm.designer.saveImageGen>[0]) => {
    setBusy(k)
    setError(null)
    try {
      setSt(await window.cm.designer.saveImageGen(p))
      setKey('')
    } catch (e) {
      setError(clean(e))
    } finally {
      setBusy(null)
    }
  }

  return (
    <>
      <Group title="Higgsfield" icon={<HiggsfieldSquare />}>
        <Row label={t('Account')}>
          {st.higgsfield.connected ? (
            <div className="flex items-center gap-2">
              <Badge tone="success" dot>{t('Connected')}</Badge>
              <Button size="sm" variant="secondary" loading={busy === 'hf-off'} onClick={() => void run('hf-off', () => window.cm.designer.higgsfieldDisconnect())}>
                {t('Disconnect')}
              </Button>
            </div>
          ) : (
            <Button size="sm" iconRight={<LogIn size={13} />} loading={busy === 'hf'} onClick={() => void run('hf', () => window.cm.designer.higgsfieldConnect())}>
              {t('Connect')}
            </Button>
          )}
        </Row>
      </Group>

      <Group title="GPT" icon={<OpenAISquare />}>
        <Row label={t('Connection')}>
          <SegmentedControl
            size="sm"
            value={via}
            onChange={(v) => void save('via', { gpt: { via: v as 'cli' | 'api' } })}
            aria-label={t('Connection')}
            options={[
              { value: 'cli', label: 'Codex CLI' },
              { value: 'api', label: t('API key') }
            ]}
          />
        </Row>
        {via === 'cli' ? (
          // Only when it can't work: the CLI missing or signed out
          !st.gpt.cli && (
            <Row label="Codex CLI">
              <span className="text-[12px] text-warn">{t('Not found or not signed in: run codex login in a terminal.')}</span>
            </Row>
          )
        ) : (
          <>
            <Row label={t('API key')}>
              <TextField size="sm" className="w-80" type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder={st.gpt.hasKey ? '••••••••' : 'sk-…'} />
            </Row>
            <Row label="">
              <div className="flex gap-2">
                {st.gpt.hasKey && (
                  <Button size="sm" variant="secondary" loading={busy === 'gpt-off'} onClick={() => void save('gpt-off', { gpt: { key: '' } })}>
                    {t('Remove')}
                  </Button>
                )}
                <Button size="sm" iconRight={<Save size={13} />} disabled={!key} loading={busy === 'gpt'} onClick={() => void save('gpt', { gpt: { key } })}>
                  {t('Save')}
                </Button>
              </div>
            </Row>
          </>
        )}
      </Group>
      {error && <p className="text-[12px] text-bad">{error}</p>}
    </>
  )
}
