'use client';

import {
  Bold,
  Code2,
  Heading2,
  ImagePlus,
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
import { Tooltip } from '@/components/ui/Tooltip';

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
  uploadingAttachment?: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onFormat: (action: FormatAction) => void;
  onAiAction: (action: QuickAiAction) => void;
  onUploadAttachment?: () => void;
}

export function EditorToolbar({
  disabled,
  canUndo,
  canRedo,
  aiBusyAction,
  uploadingAttachment,
  onUndo,
  onRedo,
  onFormat,
  onAiAction,
  onUploadAttachment,
}: Props) {
  const formatBtnClass =
    'h-7 w-7 flex items-center justify-center r-control text-ink-600 dark:text-ink-300 hover:bg-paper-100 dark:hover:bg-ink-800 hover:text-ink-950 dark:hover:text-paper-50 transition-colors disabled:opacity-35 disabled:hover:bg-transparent';

  return (
    <div className="min-h-[40px] px-3 sm:px-4 py-1 flex flex-wrap items-center justify-between gap-2 border-b border-paper-200 dark:border-ink-800 bg-white dark:bg-ink-950 shrink-0">
      <div className="flex items-center gap-0.5">
        <Tooltip label="Undo" shortcut="Ctrl+Z" align="left">
          <button
            type="button"
            disabled={disabled || !canUndo}
            onClick={onUndo}
            aria-label="Undo"
            className={formatBtnClass}
          >
            <Undo2 className="w-3.5 h-3.5" />
          </button>
        </Tooltip>
        <Tooltip label="Redo" shortcut="Ctrl+Y">
          <button
            type="button"
            disabled={disabled || !canRedo}
            onClick={onRedo}
            aria-label="Redo"
            className={formatBtnClass}
          >
            <Redo2 className="w-3.5 h-3.5" />
          </button>
        </Tooltip>

        <span className="mx-1.5 h-4 w-px bg-paper-200 dark:bg-ink-800" aria-hidden="true" />

        <Tooltip label="Heading 2" shortcut="##">
          <button
            type="button"
            disabled={disabled}
            onClick={() => onFormat('h2')}
            aria-label="Heading 2"
            className={formatBtnClass}
          >
            <Heading2 className="w-3.5 h-3.5" />
          </button>
        </Tooltip>
        <Tooltip label="Bold" shortcut="Ctrl+B">
          <button
            type="button"
            disabled={disabled}
            onClick={() => onFormat('bold')}
            aria-label="Bold"
            className={formatBtnClass}
          >
            <Bold className="w-3.5 h-3.5" />
          </button>
        </Tooltip>
        <Tooltip label="Italic" shortcut="Ctrl+I">
          <button
            type="button"
            disabled={disabled}
            onClick={() => onFormat('italic')}
            aria-label="Italic"
            className={formatBtnClass}
          >
            <Italic className="w-3.5 h-3.5" />
          </button>
        </Tooltip>

        <span className="mx-1.5 h-4 w-px bg-paper-200 dark:bg-ink-800" aria-hidden="true" />

        <Tooltip label="Bullet list">
          <button
            type="button"
            disabled={disabled}
            onClick={() => onFormat('bullet')}
            aria-label="Bullet list"
            className={formatBtnClass}
          >
            <List className="w-3.5 h-3.5" />
          </button>
        </Tooltip>
        <Tooltip label="Task checklist">
          <button
            type="button"
            disabled={disabled}
            onClick={() => onFormat('todo')}
            aria-label="Task checklist"
            className={formatBtnClass}
          >
            <ListTodo className="w-3.5 h-3.5" />
          </button>
        </Tooltip>
        <Tooltip label="Wiki-link" shortcut="[[...]]">
          <button
            type="button"
            disabled={disabled}
            onClick={() => onFormat('wikilink')}
            aria-label="Wiki-link"
            className={formatBtnClass}
          >
            <Link2 className="w-3.5 h-3.5" />
          </button>
        </Tooltip>
        <Tooltip label="Blockquote">
          <button
            type="button"
            disabled={disabled}
            onClick={() => onFormat('quote')}
            aria-label="Blockquote"
            className={formatBtnClass}
          >
            <Quote className="w-3.5 h-3.5" />
          </button>
        </Tooltip>
        <Tooltip label="Inline code">
          <button
            type="button"
            disabled={disabled}
            onClick={() => onFormat('code')}
            aria-label="Inline code"
            className={formatBtnClass}
          >
            <Code2 className="w-3.5 h-3.5" />
          </button>
        </Tooltip>
        <Tooltip label="Horizontal rule">
          <button
            type="button"
            disabled={disabled}
            onClick={() => onFormat('hr')}
            aria-label="Horizontal rule"
            className={formatBtnClass}
          >
            <Minus className="w-3.5 h-3.5" />
          </button>
        </Tooltip>
        {onUploadAttachment && (
          <Tooltip label="Attach image or file">
            <button
              type="button"
              disabled={disabled || uploadingAttachment}
              onClick={onUploadAttachment}
              aria-label="Attach image or file"
              className={formatBtnClass}
            >
              {uploadingAttachment ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <ImagePlus className="w-3.5 h-3.5" />
              )}
            </button>
          </Tooltip>
        )}
      </div>

      <div className="flex items-center gap-1.5">
        <Tooltip label="Enhance note with AI diff" align="right">
          <button
            type="button"
            disabled={disabled || aiBusyAction !== null}
            onClick={() => onAiAction('enhance')}
            className="h-7 px-2.5 r-control bg-accent-50 dark:bg-accent-900/50 text-accent-700 dark:text-emerald-300 border border-accent-600/25 hover:bg-accent-100/70 dark:hover:bg-accent-900/70 text-xs font-medium flex items-center gap-1.5 transition-colors disabled:opacity-50"
          >
            {aiBusyAction === 'enhance' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Sparkles className="w-3.5 h-3.5" />
            )}
            <span>Enhance</span>
          </button>
        </Tooltip>
        {([
          ['summarize', 'Generate executive summary'],
          ['tasks', 'Extract tracked action items'],
          ['tighten', 'Tighten selection or full note'],
        ] as const).map(([action, tip]) => (
          <Tooltip key={action} label={tip} align="right">
            <button
              type="button"
              disabled={disabled || aiBusyAction !== null}
              onClick={() => onAiAction(action)}
              className="h-7 px-2.5 r-control bg-paper-50 dark:bg-ink-900 border border-paper-200 dark:border-ink-800 hover:bg-paper-100 dark:hover:bg-ink-800 text-xs font-medium text-ink-700 dark:text-paper-200 capitalize flex items-center gap-1 transition-colors disabled:opacity-50"
            >
              {aiBusyAction === action && <Loader2 className="w-3 h-3 animate-spin" />}
              <span>{action}</span>
            </button>
          </Tooltip>
        ))}
      </div>
    </div>
  );
}
