import { useEffect, useRef } from 'react'
import { EditorContent, useEditor } from '@tiptap/react'
import { Extension } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import Placeholder from '@tiptap/extension-placeholder'
import { Markdown } from '@/components/extensions/markdown'

/**
 * A comment's reply as rich text: "- " starts a bulleted list, "1. " a numbered one, Enter adds the next item (on an
 * empty item it leaves the list). Outside a list Enter sends, Shift+Enter goes to a new line. The value is markdown.
 */
export function ReplyEditor({ value, onChange, onSend, placeholder, onFocusChange }: {
  value: string
  onChange: (markdown: string) => void
  onSend: () => void
  placeholder: string
  onFocusChange?: (focused: boolean) => void
}) {
  const last = useRef(value)
  const cb = useRef({ onChange, onSend, onFocusChange })
  cb.current = { onChange, onSend, onFocusChange }
  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      StarterKit.configure({ heading: false, codeBlock: false, horizontalRule: false, blockquote: false, link: false }),
      Placeholder.configure({ placeholder }),
      Markdown,
      Extension.create({
        name: 'replySend',
        priority: 1000,
        addKeyboardShortcuts: () => ({
          // In a list Enter is the list's own (next item, or out of the list); elsewhere it sends
          Enter: ({ editor: e }) => {
            if (e.isActive('bulletList') || e.isActive('orderedList')) return false
            cb.current.onSend()
            return true
          },
          'Mod-Enter': () => {
            cb.current.onSend()
            return true
          }
        })
      })
    ],
    content: value,
    contentType: 'markdown',
    editorProps: { attributes: { class: 'cm-reply__text prose-chat' } },
    onUpdate: ({ editor: e }) => {
      const md = e.isEmpty ? '' : e.getMarkdown()
      last.current = md
      cb.current.onChange(md)
    },
    onFocus: () => cb.current.onFocusChange?.(true),
    onBlur: () => cb.current.onFocusChange?.(false)
  })
  // A change from outside (sent and cleared, a dictation added words): into the editor
  useEffect(() => {
    if (!editor || editor.isDestroyed || value === last.current) return
    last.current = value
    editor.commands.setContent(value, { contentType: 'markdown', emitUpdate: false })
    if (value) editor.commands.focus('end')
  }, [editor, value])
  return <EditorContent editor={editor} className="cm-reply" />
}
