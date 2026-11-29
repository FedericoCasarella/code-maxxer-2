import { useEffect, useState } from 'react'
import { Save } from 'lucide-react'
import type { ImageGenState } from '@shared/designer'
import { t } from '@/lib/i18n'
import { Badge } from '../../affect/badge'
import { Button } from '../../affect/button'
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
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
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
    setMsg(null)
    try {
      setSt(await window.cm.designer.saveImageGen(p))
      setToken('')
      setKey('')
      setMsg({ ok: true, text: t('Saved') })
    } catch (e) {
      setMsg({ ok: false, text: clean(e) })
    } finally {
      setBusy(null)
    }
  }
  const state = (ready: boolean) => <Badge tone={ready ? 'success' : 'neutral'} dot>{ready ? t('Connected') : t('Not connected')}</Badge>

  return (
    <>
      <Group title="Higgsfield" hint={t("Design mode's designer agent generates previews through Higgsfield's MCP server.")}>
        <Row label={t('State')}>{state(st.higgsfield.ready)}</Row>
        <Row label={t('MCP server URL')}>
          <TextField size="sm" className="w-80" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" />
        </Row>
        <Row label={t('Access token')} hint={st.higgsfield.hasToken ? t('Saved. Type a new one to replace it.') : t('Sent as Bearer to the MCP server, if it needs one.')}>
          <TextField size="sm" className="w-80" type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder={st.higgsfield.hasToken ? '••••••••' : ''} />
        </Row>
        <Row label="">
          <Button size="sm" iconRight={<Save size={13} />} loading={busy === 'hf'} onClick={() => void save('hf', { higgsfield: { url: url.trim(), ...(token ? { token } : {}) } })}>
            {t('Save')}
          </Button>
        </Row>
      </Group>

      <Group title="GPT" hint={t('OpenAI image generation, with your API key.')}>
        <Row label={t('State')}>{state(st.gpt.ready)}</Row>
        <Row label={t('API key')} hint={st.gpt.hasKey ? t('Saved. Type a new one to replace it.') : undefined}>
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
      </Group>
      {msg && <p className={msg.ok ? 'text-[12px] text-ok' : 'text-[12px] text-bad'}>{msg.text}</p>}
    </>
  )
}
