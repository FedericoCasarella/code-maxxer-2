import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, type ReactNode } from 'react'
import { useEditor } from '@tiptap/react'
import { Extension } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import StarterKit from '@tiptap/starter-kit'
import Placeholder from '@tiptap/extension-placeholder'
import { Link, RichTextEditor } from '@/components/editor'
import { Markdown } from '@/components/extensions/markdown'
import '@/components/editor/style.css'
import { t } from '@/lib/i18n'
import { MessageSquarePlus } from 'lucide-react'
import { Button } from '../../../affect/button'

/** A quote of the brief as plain text lines: no list, heading or quote markers, no bold, italic or code marks */
const quoteLines = (quote: string) =>
  quote.split('\n').map((l) => l.replace(/^\s*([-*+]|\d+\.|#+|>)\s+/, '').replace(/[*_`]/g, '').trim()).filter(Boolean)

/** Where a piece of text sits in the document, also across bold, links and code inside one paragraph */
function findText(doc: PMNode, needle: string): { from: number; to: number } | null {
  let at: { from: number; to: number } | null = null
  doc.descendants((node, pos) => {
    if (at) return false
    if (!node.isTextblock) return true
    const i = node.textContent.indexOf(needle)
    if (i < 0) return false
    // Text offset -> document position, walking the paragraph's inline nodes
    const map = (off: number) => {
      let acc = 0
      let res: number | null = null
      node.forEach((child, o) => {
        const len = child.isText ? child.text!.length : 0
        if (res === null && off <= acc + len) res = pos + 1 + o + (off - acc)
        acc += len
      })
      return res ?? pos + 1 + node.content.size
    }
    at = { from: map(i), to: map(i + needle.length) }
    return false
  })
  return at
}

export type BriefAnchor = { id: string; quote: string }
const anchorsKey = new PluginKey<DecorationSet>('briefAnchors')
const decorate = (doc: PMNode, anchors: BriefAnchor[]) =>
  DecorationSet.create(
    doc,
    anchors.flatMap((a) =>
      quoteLines(a.quote).flatMap((line) => {
        const r = findText(doc, line)
        return r ? [Decoration.inline(r.from, r.to, { class: 'cm-anchor', 'data-comment': a.id }, { id: a.id })] : []
      })
    )
  )

export type BriefEditorHandle = {
  /** Selects the passage a comment quotes and scrolls to it */
  focusQuote(quote: string): void
}

/** The Project Brief as rich text (editorcn), saved as markdown a moment after each change. */
export const BriefEditor = forwardRef<BriefEditorHandle, {
    content: string
    editable: boolean
    placeholder?: string
    onChange: (markdown: string) => void
    /** Comment on the selected passage */
    onComment?: (quote: string) => void
    /** The open comments' passages, highlighted in the text */
    anchors?: BriefAnchor[]
    /** A highlighted passage was clicked: its comment */
    onAnchor?: (commentId: string) => void
    /** Buttons at the right end of the toolbar */
    actions?: ReactNode
    /** Fills its parent: the toolbar stays put and only the text scrolls (so the scrollbar never sits beside the toolbar) */
    fill?: boolean
  }>(
  function BriefEditor({ content, editable, placeholder, onChange, onComment, anchors, onAnchor, actions, fill }, ref) {
    const anchorsRef = useRef<BriefAnchor[]>(anchors ?? [])
    anchorsRef.current = anchors ?? []
    const onAnchorRef = useRef(onAnchor)
    onAnchorRef.current = onAnchor
    const Anchors = useMemo(
      () =>
        Extension.create({
          name: 'briefAnchors',
          addProseMirrorPlugins: () => [
            new Plugin<DecorationSet>({
              key: anchorsKey,
              state: {
                init: (_, st) => decorate(st.doc, anchorsRef.current),
                apply: (tr, old) => (tr.docChanged || tr.getMeta(anchorsKey) ? decorate(tr.doc, anchorsRef.current) : old)
              },
              props: {
                decorations: (st) => anchorsKey.getState(st),
                handleClick: (_view, _pos, e) => {
                  const id = (e.target as HTMLElement | null)?.closest?.('[data-comment]')?.getAttribute('data-comment')
                  if (id) onAnchorRef.current?.(id)
                  return false
                }
              }
            })
          ]
        }),
      []
    )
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
        Markdown.configure({ pasteMarkdown: true }),
        Anchors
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
    // New or resolved comments: highlight their passages again
    const anchorKey = (anchors ?? []).map((a) => a.id + a.quote).join('|')
    useEffect(() => {
      if (editor && !editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta(anchorsKey, true))
    }, [editor, anchorKey])

    useImperativeHandle(ref, () => ({
      focusQuote(quote) {
        if (!editor || !quote) return
        const line = quoteLines(quote)[0]
        const at = line ? findText(editor.state.doc, line) : null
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
      <RichTextEditor editor={editor} editable={editable} labels={labels} variant="subtle" className={fill ? 'cm-rte cm-rte--page cm-rte--fill' : 'cm-rte cm-rte--page'}>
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
          {actions && <div className="cm-rte__actions">{actions}</div>}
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
