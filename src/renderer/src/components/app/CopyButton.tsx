import { useRef, useState, type ComponentProps } from 'react'
import { Check, Copy } from 'lucide-react'
import { t } from '@/lib/i18n'
import { IconButton } from '../affect/icon-button'

/** Copies a text; the icon turns into a check for a moment. */
export function CopyButton({ text, label, variant }: { text: string | (() => string); label: string; variant?: 'ghost' | 'secondary' }) {
  const [done, setDone] = useState(false)
  return (
    <IconButton
      size="sm"
      variant={variant}
      icon={done ? <Check size={13} /> : <Copy size={13} />}
      label={done ? t('Copied') : label}
      onClick={() => {
        void navigator.clipboard.writeText(typeof text === 'string' ? text : text())
        setDone(true)
        setTimeout(() => setDone(false), 1400)
      }}
    />
  )
}

/** A code block in the chat's markdown: the copy button shows at the top right on hover (or keyboard focus). */
function Pre({ node: _node, ...props }: ComponentProps<'pre'> & { node?: unknown }) {
  const pre = useRef<HTMLPreElement>(null)
  return (
    <div className="group/code relative">
      <pre ref={pre} {...props} />
      <div className="absolute right-[5px] top-[5px] opacity-0 transition-opacity focus-within:opacity-100 group-hover/code:opacity-100">
        <CopyButton variant="secondary" label={t('Copy code')} text={() => (pre.current?.textContent ?? '').replace(/\n$/, '')} />
      </div>
    </div>
  )
}

/** For react-markdown's `components`, wherever the chat renders markdown */
export const chatMarkdown = { pre: Pre }
