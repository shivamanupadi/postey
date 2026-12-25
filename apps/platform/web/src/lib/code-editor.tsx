/**
 * The template editor's CodeMirror, in a file of its own so only that editor
 * downloads it. Its colours are the dashboard's variables, so it follows
 * dark mode by itself. Anything read-only uses CodeBlock in lib/ui.
 */
import type { ReactElement } from 'react';
import CodeMirror from '@uiw/react-codemirror';
import { html } from '@codemirror/lang-html';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import {
  Decoration,
  EditorView,
  MatchDecorator,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view';
import { tags as t } from '@lezer/highlight';

const look = EditorView.theme({
  '&': { backgroundColor: 'transparent', fontSize: '13px', height: '100%' },
  '.cm-content': {
    fontFamily: 'var(--font-mono)',
    padding: '12px 0',
    lineHeight: '1.65',
    color: 'var(--ink)',
    caretColor: 'var(--ink)',
  },
  '.cm-cursor': { borderLeftColor: 'var(--ink)' },
  '.cm-gutters': {
    backgroundColor: 'transparent',
    color: 'var(--mute)',
    border: 'none',
    fontFamily: 'var(--font-mono)',
  },
  '&.cm-focused': { outline: 'none' },
  '.cm-activeLine, .cm-activeLineGutter': {
    backgroundColor: 'color-mix(in oklab, var(--ink) 4%, transparent)',
  },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground': {
    backgroundColor: 'color-mix(in oklab, var(--p) 32%, transparent) !important',
  },
  '.cm-placeholder': { color: 'var(--mute)' },
  '.cm-tooltip': {
    backgroundColor: 'var(--card)',
    color: 'var(--ink)',
    border: '1px solid var(--edge)',
    borderRadius: '12px',
    overflow: 'hidden',
  },
  '.cm-tooltip-autocomplete ul li[aria-selected]': {
    backgroundColor: 'var(--tint)',
    color: 'var(--ink)',
  },
  '.cm-tplvar': {
    backgroundColor: 'color-mix(in oklab, var(--p) 34%, transparent)',
    borderRadius: '4px',
    fontWeight: '600',
  },
});

const colours = syntaxHighlighting(
  HighlightStyle.define([
    { tag: [t.tagName, t.angleBracket, t.keyword], fontWeight: '600' },
    { tag: [t.attributeName, t.propertyName], color: 'var(--warn)' },
    { tag: [t.string, t.attributeValue], color: 'var(--ok)' },
    { tag: [t.comment, t.meta], color: 'var(--mute)' },
  ])
);

/** {{variables}} stand out in HTML and in plain text. */
const variable = new MatchDecorator({
  regexp: /\{\{\{?[^{}\n]*\}?\}\}/g,
  decoration: Decoration.mark({ class: 'cm-tplvar' }),
});
const variables = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = variable.createDeco(view);
    }
    update(update: ViewUpdate) {
      this.decorations = variable.updateDeco(update, this.decorations);
    }
  },
  { decorations: (v) => v.decorations }
);

const shared = [look, colours, variables, EditorView.lineWrapping];
const EXTENSIONS = { html: [html(), ...shared], text: shared };
const SETUP = { foldGutter: false };

export default function CodeEditor({
  value,
  onChange,
  lang,
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  lang: keyof typeof EXTENSIONS;
  placeholder?: string;
}): ReactElement {
  return (
    <CodeMirror
      value={value}
      onChange={onChange}
      theme="none"
      extensions={EXTENSIONS[lang]}
      height="100%"
      className="h-full"
      basicSetup={SETUP}
      placeholder={placeholder}
    />
  );
}
