'use client';

import {
  Bold,
  Code2,
  Heading2,
  Italic,
  Link2,
  List,
  ListTodo,
  Loader2,
  Minus,
  Quote,
  Redo2,
  Sparkles,
  Undo2,
} from 'lucide-react';

export type FormatAction =
  | 'h2'
  | 'bold'
  | 'italic'
  | 'bullet'
  | 'todo'
  | 'wikilink'
  | 'quote'
  | 'code'
  | 'hr';

export type QuickAiAction = 'enhance' | 'summarize' | 'tasks' | 'tighten';

interface Props {
  disabled?: boolean;
  canUndo: boolean;
  canRedo: boolean;
  aiBusyAction: QuickAiAction | null;
  onUndo: () => void;
  onRedo: () => void;
  onFormat: (action: FormatAction) => void;
  onAiAction: (action: QuickAiAction) => void;
}

export function EditorToolbar({
  disabled,
  canUndo,
  canRedo,
  aiBusyAction,
  onUndo,
  onRedo,
  onFormat,
  onAiAction,
}: Props) {
  const formatBtnClass =
    'h-7 w-7 flex items-center justify-center r-control text-ink-600 dark:text-ink-300 hover:bg-paper-100 dark:hover:bg-ink-800 hover:text-ink-950 dark:hover:text-paper-50 transition-colors disabled:opacity-35 disabled:hover:bg-transparent';

  return (
    <div className="min-h-[40px] px-3 sm:px-4 py-1 flex flex-wrap items-center justify-between gap-2 border-b border-paper-200 dark:border-ink-800 bg-white dark:bg-ink-950 shrink-0">
      <div className="flex items-center gap-0.5">
        <button
          type="button"
          disabled={disabled || !canUndo}
          onClick={onUndo}
          title="Undo (Ctrl/⌘+Z)"
          className={formatBtnClass}
        >
          <Undo2 className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          disabled={disabled || !canRedo}
          onClick={onRedo}
          title="Redo (Ctrl/⌘+Shift+Z)"
          className={formatBtnClass}
        >
          <Redo2 className="w-3.5 h-3.5" />
        </button>

        <span className="mx-1.5 h-4 w-px bg-paper-200 dark:bg-ink-800" aria-hidden="true" />

        <button
          type="button"
          disabled={disabled}
          onClick={() => onFormat('h2')}
          title="Heading 2 (##)"
          className={formatBtnClass}
        >
          <Heading2 className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => onFormat('bold')}
          title="Bold (Ctrl/⌘+B)"
          className={formatBtnClass}
        >
          <Bold className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => onFormat('italic')}
          title="Italic (Ctrl/⌘+I)"
          className={formatBtnClass}
        >
          <Italic className="w-3.5 h-3.5" />
        </button>

        <span className="mx-1.5 h-4 w-px bg-paper-200 dark:bg-ink-800" aria-hidden="true" />

        <button
          type="button"
          disabled={disabled}
          onClick={() => onFormat('bullet')}
          title="Bullet list"
          className={formatBtnClass}
        >
          <List className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => onFormat('todo')}
          title="Action item checklist"
          className={formatBtnClass}
        >
          <ListTodo className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => onFormat('wikilink')}
          title="Wiki-link [[Note]]"
          className={formatBtnClass}
        >
          <Link2 className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => onFormat('quote')}
          title="Blockquote"
          className={formatBtnClass}
        >
          <Quote className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => onFormat('code')}
          title="Inline code"
          className={formatBtnClass}
        >
          <Code2 className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => onFormat('hr')}
          title="Horizontal rule"
          className={formatBtnClass}
        >
          <Minus className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="flex items-center gap-1.5">
        <button
          type="button"
          disabled={disabled || aiBusyAction !== null}
          onClick={() => onAiAction('enhance')}
          className="h-7 px-2.5 r-control bg-accent-50 dark:bg-accent-900/50 text-accent-700 dark:text-emerald-300 border border-accent-600/25 hover:bg-accent-100/70 dark:hover:bg-accent-900/70 text-xs font-medium flex items-center gap-1.5 disabled:opacity-50"
        >
          {aiBusyAction === 'enhance' ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Sparkles className="w-3.5 h-3.5" />
          )}
          <span>Enhance</span>
        </button>
        {(['summarize', 'tasks', 'tighten'] as const).map((action) => (
          <button
            key={action}
            type="button"
            disabled={disabled || aiBusyAction !== null}
            onClick={() => onAiAction(action)}
            className="h-7 px-2.5 r-control bg-paper-50 dark:bg-ink-900 border border-paper-200 dark:border-ink-800 hover:bg-paper-100 dark:hover:bg-ink-800 text-xs font-medium text-ink-700 dark:text-paper-200 capitalize flex items-center gap-1 disabled:opacity-50"
          >
            {aiBusyAction === action && <Loader2 className="w-3 h-3 animate-spin" />}
            <span>{action}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
