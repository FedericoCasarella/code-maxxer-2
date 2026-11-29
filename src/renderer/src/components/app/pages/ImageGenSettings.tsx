import { useEffect, useState } from 'react'
import { Save } from 'lucide-react'
import type { ImageGenState } from '@shared/designer'
import { t } from '@/lib/i18n'
import { Button } from '../../affect/button'
import { SegmentedControl } from '../../affect/segmented-control'
import { Spinner } from '../../affect/spinner'
import { TextField } from '../../affect/text-field'
import { Group, Row } from './SettingsPage'

const clean = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

/** Settings → Image generation: the providers Design mode generates its previews with. Secrets stay in the main process. */
export function ImageGenSettings() {
  const [st, setSt] = useState<ImageGenState | null>(null)
  const [url, setUrl] = useState('')
  const [token, setToken] = useState('')
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(
    () =>
      void window.cm.designer.imageGen().then((s) => {
        setSt(s)
        setUrl(s.higgsfield.url)
      }),
    []
  )
  if (!st) return <div className="flex justify-center py-10"><Spinner size={14} /></div>

  const save = async (k: string, p: Parameters<typeof window.cm.designer.saveImageGen>[0]) => {
    setBusy(k)
    setError(null)
    try {
      setSt(await window.cm.designer.saveImageGen(p))
      setToken('')
      setKey('')
    } catch (e) {
      setError(clean(e))
    } finally {
      setBusy(null)
    }
  }

  return (
    <>
      <Group title="Higgsfield">
        <Row label={t('MCP server URL')}>
          <TextField size="sm" className="w-80" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" />
        </Row>
        <Row label={t('Access token')}>
          <TextField size="sm" className="w-80" type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder={st.higgsfield.hasToken ? '••••••••' : ''} />
        </Row>
        <Row label="">
          <Button size="sm" iconRight={<Save size={13} />} loading={busy === 'hf'} onClick={() => void save('hf', { higgsfield: { url: url.trim(), ...(token ? { token } : {}) } })}>
            {t('Save')}
          </Button>
        </Row>
      </Group>

      <Group title="GPT">
        <Row label={t('Connection')}>
          <SegmentedControl
            size="sm"
            value={st.gpt.via}
            onChange={(v) => void save('via', { gpt: { via: v as 'cli' | 'api' } })}
            aria-label={t('Connection')}
            options={[
              { value: 'cli', label: 'Codex CLI' },
              { value: 'api', label: t('API key') }
            ]}
          />
        </Row>
        {st.gpt.via === 'cli' ? (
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
