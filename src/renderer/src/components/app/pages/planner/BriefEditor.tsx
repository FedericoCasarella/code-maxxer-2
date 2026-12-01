import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef } from 'react'
import { useEditor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import Placeholder from '@tiptap/extension-placeholder'
import { Link, RichTextEditor } from '@/components/editor'
import { Markdown } from '@/components/extensions/markdown'
import '@/components/editor/style.css'
import { t } from '@/lib/i18n'
import { MessageSquarePlus } from 'lucide-react'
import { Button } from '../../../affect/button'

export type BriefEditorHandle = {
  /** Selects the passage a comment quotes and scrolls to it */
  focusQuote(quote: string): void
}

/** The Project Brief as rich text (editorcn), saved as markdown a moment after each change. */
export const BriefEditor = forwardRef<BriefEditorHandle, { content: string; editable: boolean; placeholder?: string; onChange: (markdown: string) => void; /** Comment on the selected passage */ onComment?: (quote: string) => void }>(
  function BriefEditor({ content, editable, placeholder, onChange, onComment }, ref) {
    const hint = useRef(placeholder)
    hint.current = placeholder
    const save = useRef<ReturnType<typeof setTimeout> | null>(null)
    const last = useRef(content)
    const onChangeRef = useRef(onChange)
    onChangeRef.current = onChange
    const editor = useEditor({
      immediatelyRender: false,
      editable,
      extensions: [
        StarterKit.configure({ link: false }),
        Link,
        Placeholder.configure({ placeholder: () => hint.current ?? t('Write the brief…') }),
        Markdown.configure({ pasteMarkdown: true })
      ],
      content,
      contentType: 'markdown',
      onUpdate: ({ editor: e }) => {
        if (save.current) clearTimeout(save.current)
        save.current = setTimeout(() => {
          const md = e.getMarkdown()
          if (md === last.current) return
          last.current = md
          onChangeRef.current(md)
        }, 700)
      }
    })
    // A change from elsewhere (the planner wrote it, a suggestion was applied): in, unless the user is typing
    useEffect(() => {
      if (!editor || content === last.current) return
      if (editor.isFocused && save.current) return
      last.current = content
      editor.commands.setContent(content, { contentType: 'markdown', emitUpdate: false })
    }, [editor, content])
    useEffect(() => () => void (save.current && clearTimeout(save.current)), [])

    useImperativeHandle(ref, () => ({
      focusQuote(quote) {
        if (!editor || !quote) return
        // The first line of the quote, found in the text of the document
        const needle = quote.split('\n').map((l) => l.replace(/^\s*([-*+]|\d+\.|#+|>)\s+/, '').replace(/[*_`]/g, '').trim()).find(Boolean)
        if (!needle) return
        let at: { from: number; to: number } | null = null
        editor.state.doc.descendants((node, pos) => {
          if (at || !node.isText || !node.text) return !at
          const i = node.text.indexOf(needle)
          if (i >= 0) at = { from: pos + i, to: pos + i + needle.length }
          return !at
        })
        if (at) editor.chain().focus().setTextSelection(at).scrollIntoView().run()
      }
    }), [editor])

    const labels = useMemo(
      () => ({
        h1ControlLabel: t('Heading 1'), h2ControlLabel: t('Heading 2'), h3ControlLabel: t('Heading 3'),
        boldControlLabel: t('Bold'), italicControlLabel: t('Italic'), strikeControlLabel: t('Strikethrough'), codeControlLabel: t('Code'),
        bulletListControlLabel: t('Bullet list'), orderedListControlLabel: t('Numbered list'), blockquoteControlLabel: t('Quote'),
        linkControlLabel: t('Link'), linkEditorInputLabel: t('Link address'), linkEditorSave: t('Save'),
        linkEditorExternalLink: t('Open in a new tab'), linkEditorInternalLink: t('Open in the same tab'),
        undoControlLabel: t('Undo'), redoControlLabel: t('Redo')
      }),
      []
    )

    return (
      <RichTextEditor editor={editor} editable={editable} labels={labels} variant="subtle" className="cm-rte cm-rte--page">
        <RichTextEditor.Toolbar sticky>
          <RichTextEditor.ControlsGroup>
            <RichTextEditor.H1 />
            <RichTextEditor.H2 />
            <RichTextEditor.H3 />
          </RichTextEditor.ControlsGroup>
          <RichTextEditor.ControlsGroup>
            <RichTextEditor.Bold />
            <RichTextEditor.Italic />
            <RichTextEditor.Strikethrough />
            <RichTextEditor.Code />
          </RichTextEditor.ControlsGroup>
          <RichTextEditor.ControlsGroup>
            <RichTextEditor.BulletList />
            <RichTextEditor.OrderedList />
            <RichTextEditor.Blockquote />
            <RichTextEditor.Link />
          </RichTextEditor.ControlsGroup>
          <RichTextEditor.ControlsGroup>
            <RichTextEditor.Undo />
            <RichTextEditor.Redo />
          </RichTextEditor.ControlsGroup>
        </RichTextEditor.Toolbar>
        <RichTextEditor.Content />
        <RichTextEditor.BubbleMenu editor={editor}>
          {onComment && editor ? (
            <Button
              size="sm"
              variant="ghost"
              iconRight={<MessageSquarePlus size={13} />}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                const { from, to } = editor.state.selection
                onComment(editor.state.doc.textBetween(from, to, '\n').trim())
              }}
            >
              {t('Comment')}
            </Button>
          ) : null}
        </RichTextEditor.BubbleMenu>
      </RichTextEditor>
    )
  }
)
