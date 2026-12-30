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

export type BriefAnchor = { id: string; quote: string; /** Who wrote it: the dot's color */ author?: 'ai' | 'user' }
const anchorsKey = new PluginKey<DecorationSet>('briefAnchors')
/** A change of the planner's waiting for the user (see BriefChange) */
export type PendingChange = { id: string; before: string; after: string; anchor: string }

/** What was taken out, red and struck through, as plain text */
const removed = (text: string) => {
  const del = document.createElement('span')
  del.className = 'cm-change-del'
  del.setAttribute('contenteditable', 'false')
  del.textContent = quoteLines(text).join(' ¶ ')
  return del
}
/** Accept / reject, right after the change: the click goes to the page, not through the editor */
const decide = (id: string) => {
  const box = document.createElement('span')
  box.className = 'cm-change-actions'
  box.setAttribute('contenteditable', 'false')
  for (const [accept, label, path] of [
    [true, 'Accept', '<path d="M20 6 9 17l-5-5"/>'],
    [false, 'Reject', '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>']
  ] as const) {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = `cm-change-btn cm-change-btn--${accept ? 'ok' : 'no'}`
    b.setAttribute('aria-label', t(label))
    b.title = t(label)
    b.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`
    b.addEventListener('mousedown', (e) => {
      e.preventDefault()
      e.stopPropagation()
      b.dispatchEvent(new CustomEvent('cm-change-decide', { bubbles: true, detail: { id, accept } }))
    })
    box.appendChild(b)
  }
  return box
}
/** A change in the text: the new part green, what it replaced struck through in red before it, then ✓ / ✕ */
const changeDecorations = (doc: PMNode, c: PendingChange): Decoration[] => {
  const opts = (k: string, side: number) => ({ side, key: `${k}-${c.id}`, ignoreSelection: true, stopEvent: () => true })
  if (c.after.trim()) {
    const ranges = quoteLines(c.after).flatMap((line) => {
      const r = findText(doc, line)
      return r ? [r] : []
    })
    if (!ranges.length) return []
    const first = ranges[0]
    const last = ranges[ranges.length - 1]
    return [
      ...(c.before.trim() ? [Decoration.widget(first.from, () => removed(c.before), opts('del', -1))] : []),
      ...ranges.map((r) => Decoration.inline(r.from, r.to, { class: 'cm-change-add' })),
      Decoration.widget(last.to, () => decide(c.id), opts('act', 1))
    ]
  }
  // Only taken out: shown at the end of the line it followed (or at the top)
  const line = c.anchor ? quoteLines(c.anchor)[0] : ''
  const at = line ? findText(doc, line)?.to ?? null : 1
  if (at === null) return []
  return [Decoration.widget(at, () => removed(c.before), opts('del', 1)), Decoration.widget(at, () => decide(c.id), opts('act', 1))]
}

const decorate = (doc: PMNode, anchors: BriefAnchor[], flash: string | null = null, changes: PendingChange[] = []) =>
  DecorationSet.create(
    doc,
    [
    ...changes.flatMap((c) => changeDecorations(doc, c)),
    // A passage just located from its comment: highlighted for a moment
    ...(flash
      ? quoteLines(flash).flatMap((line) => {
          const r = findText(doc, line)
          return r ? [Decoration.inline(r.from, r.to, { class: 'cm-quote-flash' })] : []
        })
      : []),
    ...anchors.flatMap((a) => {
      const ranges = quoteLines(a.quote).flatMap((line) => {
        const r = findText(doc, line)
        return r ? [r] : []
      })
      const last = ranges[ranges.length - 1]
      return [
        // The pin marks the passage: no highlight on the text
        // The comment's pin, at the end of its passage: a bubble with the comment icon; a click opens its thread there
        ...(last
          ? [Decoration.widget(last.to, () => {
              const pin = document.createElement('span')
              pin.className = 'cm-comment-pin'
              pin.setAttribute('data-comment-dot', a.id)
              pin.setAttribute('contenteditable', 'false')
              pin.setAttribute('role', 'button')
              pin.innerHTML =
                '<span class="cm-comment-pin__icon"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
                '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M13 8H7"/><path d="M17 12H7"/></svg></span>'
              // Straight to the page, not through the editor: the editor's own handling never swallows it
              pin.addEventListener('mousedown', (e) => {
                e.preventDefault()
                e.stopPropagation()
                pin.dispatchEvent(new CustomEvent('cm-comment-pin', { bubbles: true, detail: { id: a.id, rect: pin.getBoundingClientRect() } }))
              })
              return pin
            }, { side: 1, key: `pin-${a.id}`, ignoreSelection: true, stopEvent: () => true })]
          : [])
      ]
    })
    ]
  )

export type BriefEditorHandle = {
  /** Selects the passage a comment quotes and scrolls to it */
  focusQuote(quote: string): void
  /** Scrolls to the passage a comment quotes and highlights it for a moment */
  locateQuote(quote: string): void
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
    /** A comment's dot was clicked: where it is on screen, to open its thread beside it */
    onDot?: (commentId: string, rect: DOMRect) => void
    /** The planner's changes waiting for the user: shown in the text with ✓ / ✕ */
    changes?: PendingChange[]
    onDecideChange?: (changeId: string, accept: boolean) => void
    /** Buttons at the right end of the toolbar */
    actions?: ReactNode
    /** Fills its parent: the toolbar stays put and only the text scrolls (so the scrollbar never sits beside the toolbar) */
    fill?: boolean
    /** The toolbar floats over the text, a pill at the bottom center */
    float?: boolean
  }>(
  function BriefEditor({ content, editable, placeholder, onChange, onComment, anchors, onAnchor, onDot, changes, onDecideChange, actions, fill, float }, ref) {
    const anchorsRef = useRef<BriefAnchor[]>(anchors ?? [])
    anchorsRef.current = anchors ?? []
    const onAnchorRef = useRef(onAnchor)
    onAnchorRef.current = onAnchor
    const onDotRef = useRef(onDot)
    const flashRef = useRef<string | null>(null)
    const changesRef = useRef<PendingChange[]>(changes ?? [])
    changesRef.current = changes ?? []
    const onDecideRef = useRef(onDecideChange)
    onDecideRef.current = onDecideChange
    const flashTimer = useRef(0)
    onDotRef.current = onDot
    const Anchors = useMemo(
      () =>
        Extension.create({
          name: 'briefAnchors',
          addProseMirrorPlugins: () => [
            new Plugin<DecorationSet>({
              key: anchorsKey,
              state: {
                init: (_, st) => decorate(st.doc, anchorsRef.current, flashRef.current, changesRef.current),
                apply: (tr, old) => (tr.docChanged || tr.getMeta(anchorsKey) ? decorate(tr.doc, anchorsRef.current, flashRef.current, changesRef.current) : old)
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
    const anchorKey = (anchors ?? []).map((a) => a.id + a.quote + (a.author ?? '')).join('|') + '#' + (changes ?? []).map((c) => c.id).join('|')
    useEffect(() => {
      if (editor && !editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta(anchorsKey, true))
    }, [editor, anchorKey])

    // A pin clicked in this editor: its thread opens beside it
    useEffect(() => {
      if (!editor) return
      // On the page: the editor's own element is only there once it is mounted, so it is checked at click time
      const on = (e: Event) => {
        if (editor.isDestroyed || !editor.view.dom.contains(e.target as Node)) return
        const d = (e as CustomEvent<{ id: string; rect: DOMRect }>).detail
        onDotRef.current?.(d.id, d.rect)
      }
      // ✓ / ✕ on a change of the planner's
      const decideOn = (e: Event) => {
        if (editor.isDestroyed || !editor.view.dom.contains(e.target as Node)) return
        const d = (e as CustomEvent<{ id: string; accept: boolean }>).detail
        onDecideRef.current?.(d.id, d.accept)
      }
      document.addEventListener('cm-comment-pin', on)
      document.addEventListener('cm-change-decide', decideOn)
      return () => {
        document.removeEventListener('cm-comment-pin', on)
        document.removeEventListener('cm-change-decide', decideOn)
      }
    }, [editor])

    useImperativeHandle(ref, () => ({
      focusQuote(quote) {
        if (!editor || !quote) return
        const line = quoteLines(quote)[0]
        const at = line ? findText(editor.state.doc, line) : null
        if (at) editor.chain().focus().setTextSelection(at).scrollIntoView().run()
      },
      locateQuote(quote) {
        if (!editor || editor.isDestroyed || !quote) return
        const line = quoteLines(quote)[0]
        const at = line ? findText(editor.state.doc, line) : null
        if (!at) return
        const el = editor.view.domAtPos(at.from).node
        ;(el instanceof Element ? el : el.parentElement)?.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
        flashRef.current = quote
        editor.view.dispatch(editor.state.tr.setMeta(anchorsKey, true))
        window.clearTimeout(flashTimer.current)
        flashTimer.current = window.setTimeout(() => {
          flashRef.current = null
          if (!editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta(anchorsKey, true))
        }, 2000)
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
      <RichTextEditor editor={editor} editable={editable} labels={labels} variant="subtle" className={`cm-rte cm-rte--page${fill ? ' cm-rte--fill' : ''}${float ? ' cm-rte--float' : ''}`}>
        <RichTextEditor.Toolbar sticky={!float}>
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
