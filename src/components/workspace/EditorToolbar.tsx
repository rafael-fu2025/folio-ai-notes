'use client';

import {
  Bold,
  ChevronDown,
  Code2,
  GraduationCap,
  Heading2,
  ImagePlus,
  Italic,
  Languages,
  Link2,
  List,
  ListTodo,
  Loader2,
  Minus,
  Quote,
  Redo2,
  Sparkles,
  SpellCheck,
  Undo2,
  Wand2,
} from 'lucide-react';
import { AiRecipe } from '@/lib/types';
import { Tooltip } from '@/components/ui/Tooltip';
import { DropdownMenu, DropdownMenuItem } from '@/components/ui/DropdownMenu';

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

export type QuickAiAction =
  | 'enhance'
  | 'summarize'
  | 'tasks'
  | 'tighten'
  | 'fix'
  | 'tone-friendly'
  | 'tone-professional'
  | 'tone-concise'
  | 'translate'
  | 'custom';

interface Props {
  disabled?: boolean;
  canUndo: boolean;
  canRedo: boolean;
  aiBusyAction: QuickAiAction | null;
  uploadingAttachment?: boolean;
  recipes?: AiRecipe[];
  onUndo: () => void;
  onRedo: () => void;
  onFormat: (action: FormatAction) => void;
  onAiAction: (
    action: QuickAiAction,
    opts?: { targetLanguage?: string; customPrompt?: string; label?: string }
  ) => void;
  onUploadAttachment?: () => void;
  onCreateFlashcard?: () => void;
}

const TRANSLATE_LANGUAGES = ['Spanish', 'French', 'German', 'Japanese', 'Filipino'];

export function EditorToolbar({
  disabled,
  canUndo,
  canRedo,
  aiBusyAction,
  uploadingAttachment,
  recipes = [],
  onUndo,
  onRedo,
  onFormat,
  onAiAction,
  onUploadAttachment,
  onCreateFlashcard,
}: Props) {
  const formatBtnClass =
    'h-7 w-7 flex items-center justify-center r-control text-ink-600 dark:text-paper-200 hover:bg-paper-100 dark:hover:bg-ink-800 hover:text-ink-950 dark:hover:text-paper-50 transition-colors disabled:opacity-35 disabled:hover:bg-transparent';

  const writingMenuItems: DropdownMenuItem[] = [
    {
      id: 'fix',
      label: 'Fix Spelling & Grammar',
      icon: <SpellCheck className="w-3.5 h-3.5" />,
      onClick: () => onAiAction('fix', { label: 'Fixed spelling & grammar' }),
    },
    {
      id: 'tone-friendly',
      label: 'Tone: Friendly',
      icon: <Wand2 className="w-3.5 h-3.5" />,
      dividerBefore: true,
      onClick: () => onAiAction('tone-friendly', { label: 'Shifted to friendly tone' }),
    },
    {
      id: 'tone-professional',
      label: 'Tone: Professional',
      icon: <Wand2 className="w-3.5 h-3.5" />,
      onClick: () => onAiAction('tone-professional', { label: 'Shifted to professional tone' }),
    },
    {
      id: 'tone-concise',
      label: 'Tone: Concise',
      icon: <Wand2 className="w-3.5 h-3.5" />,
      onClick: () => onAiAction('tone-concise', { label: 'Shifted to concise tone' }),
    },
    ...TRANSLATE_LANGUAGES.map((lang, idx) => ({
      id: `translate-${lang.toLowerCase()}`,
      label: `Translate to ${lang}`,
      icon: <Languages className="w-3.5 h-3.5" />,
      dividerBefore: idx === 0,
      onClick: () =>
        onAiAction('translate', { targetLanguage: lang, label: `Translated to ${lang}` }),
    })),
    ...recipes.slice(0, 6).map((r, idx) => ({
      id: `recipe-${r.id}`,
      label: `Run: ${r.name}`,
      icon: <Sparkles className="w-3.5 h-3.5" />,
      dividerBefore: idx === 0,
      onClick: () =>
        onAiAction('custom', { customPrompt: r.prompt, label: `Applied "${r.name}"` }),
    })),
  ];

  if (onCreateFlashcard) {
    writingMenuItems.push({
      id: 'flashcard',
      label: 'Flashcard from Selection',
      shortcut: 'Ctrl+Shift+F',
      icon: <GraduationCap className="w-3.5 h-3.5" />,
      dividerBefore: true,
      onClick: onCreateFlashcard,
    });
  }

  // Mobile collapses the four separate quick-AI buttons and the Tools menu
  // into one compact "AI" dropdown so the toolbar stays a single row.
  const mobileAiMenuItems: DropdownMenuItem[] = [
    {
      id: 'ai-enhance',
      label: 'Enhance note with AI',
      icon: <Sparkles className="w-3.5 h-3.5" />,
      disabled: disabled || aiBusyAction !== null,
      onClick: () => onAiAction('enhance'),
    },
    {
      id: 'ai-summarize',
      label: 'Summarize selection or note',
      icon: <Sparkles className="w-3.5 h-3.5" />,
      disabled: disabled || aiBusyAction !== null,
      onClick: () => onAiAction('summarize'),
    },
    {
      id: 'ai-tasks',
      label: 'Extract tracked action items',
      icon: <Sparkles className="w-3.5 h-3.5" />,
      disabled: disabled || aiBusyAction !== null,
      onClick: () => onAiAction('tasks'),
    },
    {
      id: 'ai-tighten',
      label: 'Shorten selection or full note',
      icon: <Sparkles className="w-3.5 h-3.5" />,
      disabled: disabled || aiBusyAction !== null,
      onClick: () => onAiAction('tighten'),
    },
    ...writingMenuItems,
  ];

  return (
    <div className="min-h-[40px] px-3 sm:px-4 py-1 flex flex-nowrap md:flex-wrap items-center justify-between gap-2 border-b border-paper-200 dark:border-ink-800 bg-white dark:bg-ink-950 shrink-0">
      <div className="flex items-center gap-0.5 flex-nowrap min-w-0 overflow-x-auto no-scrollbar md:flex-wrap md:overflow-visible md:shrink">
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

        <Tooltip label="Heading 2">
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

      <div className="flex items-center gap-1.5 flex-nowrap shrink-0 md:flex-wrap">
        {/* Desktop: separate quick-AI buttons + Tools menu */}
        <div className="hidden md:contents">
          <Tooltip label="Enhance note with AI diff" align="right">
            <button
              type="button"
              disabled={disabled || aiBusyAction !== null}
              onClick={() => onAiAction('enhance')}
              className="h-7 px-2.5 r-control bg-accent-50 dark:bg-accent-900/50 text-accent-700 dark:text-emerald-300 border border-accent-600/25 hover:bg-accent-50/80 dark:hover:bg-accent-900/70 text-xs font-medium flex items-center gap-1.5 transition-colors disabled:opacity-50"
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
            ['summarize', 'Summarize selection or note'],
            ['tasks', 'Extract tracked action items'],
            ['tighten', 'Shorten selection or full note'],
          ] as const).map(([action, tip]) => (
            <Tooltip key={action} label={tip} align="right">
              <button
                type="button"
                disabled={disabled || aiBusyAction !== null}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onAiAction(action)}
                className="h-7 px-2.5 r-control bg-paper-50 dark:bg-ink-900 border border-paper-200 dark:border-ink-800 hover:bg-paper-100 dark:hover:bg-ink-800 text-xs font-medium text-ink-700 dark:text-paper-200 capitalize flex items-center gap-1 transition-colors disabled:opacity-50"
              >
                {aiBusyAction === action && <Loader2 className="w-3 h-3 animate-spin" />}
                <span>{action}</span>
              </button>
            </Tooltip>
          ))}

          <DropdownMenu
            ariaLabel="Writing and translation tools"
            align="right"
            widthClass="w-64"
            trigger={
              <span className="h-7 px-2.5 r-control bg-paper-50 dark:bg-ink-900 border border-paper-200 dark:border-ink-800 hover:bg-paper-100 dark:hover:bg-ink-800 text-xs font-medium text-ink-700 dark:text-paper-200 inline-flex items-center gap-1 cursor-pointer">
                {aiBusyAction && !['enhance', 'summarize', 'tasks', 'tighten'].includes(aiBusyAction) ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <Wand2 className="w-3 h-3" />
                )}
                <span>Tools</span>
                <ChevronDown className="w-3 h-3 opacity-65" />
              </span>
            }
            items={writingMenuItems}
          />
        </div>

        {/* Mobile: one compact AI menu replaces the four buttons + Tools */}
        <DropdownMenu
          ariaLabel="AI writing tools"
          align="right"
          widthClass="w-64"
          triggerClassName="md:hidden"
          trigger={
            <span className="h-7 px-2.5 r-control bg-accent-50 dark:bg-accent-900/50 text-accent-700 dark:text-emerald-300 border border-accent-600/25 inline-flex items-center gap-1.5 text-xs font-medium cursor-pointer">
              {aiBusyAction ? (
                <Loader2 className="w-3 h-3 animate-spin" />
              ) : (
                <Sparkles className="w-3.5 h-3.5" />
              )}
              <span>AI</span>
              <ChevronDown className="w-3 h-3 opacity-65" />
            </span>
          }
          items={mobileAiMenuItems}
        />
      </div>
    </div>
  );
}
