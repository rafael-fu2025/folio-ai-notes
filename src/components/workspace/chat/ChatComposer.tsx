'use client';

import { useCallback, useEffect, useRef } from 'react';
import {
  ArrowUp,
  ChevronDown,
  Gauge,
  Loader2,
  Mic,
  Plus,
  Shield,
  Sparkles,
  Square,
} from 'lucide-react';
import { DropdownMenu } from '@/components/ui/DropdownMenu';

export type ChatScope = 'note' | 'meetings' | 'all';

const SCOPE_LABELS: Record<ChatScope, string> = {
  note: 'This note',
  meetings: 'Meetings',
  all: 'All notes',
};

export interface ChatDictationControls {
  recording: boolean;
  status: 'idle' | 'connecting' | 'listening' | 'error';
  supported: boolean;
  toggle: () => void;
}

interface ChatComposerProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  loading: boolean;
  onStop: () => void;
  dictation: ChatDictationControls;
  scope: ChatScope;
  onScopeChange: (scope: ChatScope) => void;
  model: string;
  /** Optional friendly name shown instead of the raw model id. */
  modelDisplayName?: string;
  agentic: boolean;
  onAgenticChange: (agentic: boolean) => void;
  onNewChat: () => void;
  isAdmin?: boolean;
}

/**
 * Chat composer styled like the reference AI input card:
 * a rounded outer card with a scope pill row on top, a bordered textarea box,
 * and a bottom toolbar (new chat + model on the left, mode + mic + circular
 * send on the right).
 */
export function ChatComposer({
  value,
  onChange,
  onSubmit,
  loading,
  onStop,
  dictation,
  scope,
  onScopeChange,
  model,
  modelDisplayName = '',
  agentic,
  onAgenticChange,
  onNewChat,
  isAdmin = false,
}: ChatComposerProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);

  const resize = useCallback((el: HTMLTextAreaElement | null) => {
    if (!el) return;
    el.style.height = 'auto';
    const next = Math.min(140, Math.max(34, el.scrollHeight));
    el.style.height = `${next}px`;
  }, []);

  useEffect(() => {
    resize(textareaRef.current);
  }, [value, resize]);

  // When dictation fills the field we want the caret at the end and the
  // textarea scrolled, without stealing focus from any open menu.
  useEffect(() => {
    if (dictation.recording && textareaRef.current) {
      const el = textareaRef.current;
      el.scrollTop = el.scrollHeight;
    }
  }, [value, dictation.recording]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      if ((e.nativeEvent as KeyboardEvent).isComposing) return;
      e.preventDefault();
      formRef.current?.requestSubmit();
    }
  };

  const canSend = value.trim().length > 0 && !loading;
  const scopeMenuItems = (['note', 'meetings', 'all'] as const).map((sc) => ({
    id: `scope-${sc}`,
    label: SCOPE_LABELS[sc],
    onClick: () => onScopeChange(sc),
  }));

  const modeLabel = agentic ? 'Agent' : 'Quick';

  return (
    <div className="px-2.5 pb-2.5 pt-1 shrink-0">
      <div className="rounded-2xl border border-paper-200 dark:border-ink-800 bg-paper-100/70 dark:bg-ink-950/70 p-1.5">
        {/* Top row: context scope pill */}
        <div className="flex items-center px-0.5 pb-1.5">
          <DropdownMenu
            ariaLabel="Chat context scope"
            align="left"
            widthClass="w-44"
            trigger={
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  scope === 'note'
                    ? 'bg-paper-200/90 dark:bg-ink-800 text-ink-800 dark:text-paper-100 hover:bg-paper-300/70 dark:hover:bg-ink-700'
                    : 'bg-accent-50 dark:bg-accent-900/50 text-accent-700 dark:text-emerald-300 hover:bg-accent-100 dark:hover:bg-accent-900'
                }`}
              >
                <span>{SCOPE_LABELS[scope]}</span>
                <ChevronDown className="w-3 h-3 opacity-70" aria-hidden="true" />
              </span>
            }
            items={scopeMenuItems}
          />
        </div>

        {/* Inner bordered input box */}
        <form
          ref={formRef}
          onSubmit={(e) => {
            e.preventDefault();
            if (!canSend) return;
            onSubmit();
          }}
          className={`rounded-xl border bg-white dark:bg-ink-900/80 px-2.5 pt-2 pb-1.5 transition-colors ${
            dictation.recording
              ? 'border-red-400 dark:border-red-700 ring-1 ring-red-500/20'
              : 'border-paper-300 dark:border-ink-700 focus-within:border-accent-600/50 dark:focus-within:border-emerald-500/40'
          }`}
        >
          <textarea
            ref={textareaRef}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={handleKeyDown}
            rows={1}
            placeholder={
              dictation.recording
                ? dictation.status === 'connecting'
                  ? 'Connecting voice input…'
                  : 'Listening… speak to type'
                : 'Ask anything about your notes...'
            }
            aria-label="Ask AI about your notes"
            className="w-full resize-none bg-transparent text-xs leading-relaxed text-ink-900 dark:text-paper-50 placeholder:text-ink-400 dark:placeholder:text-ink-500 focus:outline-none min-h-[34px] max-h-[140px]"
          />

          {/* Bottom toolbar */}
          <div className="mt-1 flex items-center justify-between gap-1 min-w-0">
            <div className="flex items-center gap-0.5 min-w-0 flex-1 overflow-hidden">
              <button
                type="button"
                onClick={onNewChat}
                disabled={loading}
                title="New chat"
                aria-label="New chat"
                className="shrink-0 h-6 w-6 flex items-center justify-center r-control text-ink-500 dark:text-ink-400 hover:text-ink-900 dark:hover:text-paper-100 hover:bg-paper-100 dark:hover:bg-ink-800 disabled:opacity-40"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              </button>

              <DropdownMenu
                ariaLabel="AI model"
                align="left"
                widthClass="w-56"
                trigger={
                  <span
                    className="inline-flex items-center gap-1 min-w-0 max-w-full px-1 py-1 text-[11px] font-medium text-ink-600 dark:text-paper-200 hover:text-ink-900 dark:hover:text-paper-50 transition-colors"
                    title={
                      modelDisplayName && model
                        ? `${modelDisplayName} (${model})`
                        : model || 'Configure AI'
                    }
                  >
                    <Sparkles className="w-3 h-3 shrink-0 text-accent-600 dark:text-emerald-400" aria-hidden="true" />
                    <span className="truncate max-w-[82px]">
                      {modelDisplayName || model || 'AI model'}
                    </span>
                    <ChevronDown className="w-3 h-3 shrink-0 opacity-60" aria-hidden="true" />
                  </span>
                }
                items={[
                  {
                    id: 'model-current',
                    label: model
                      ? `Model: ${
                          modelDisplayName ? `${modelDisplayName} (${model})` : model
                        }`
                      : 'No model configured',
                    disabled: true,
                    onClick: () => undefined,
                  },
                  ...(isAdmin
                    ? [
                        {
                          id: 'model-admin',
                          label: 'Configure in Admin Console',
                          dividerBefore: true,
                          onClick: () => {
                            window.location.assign('/admin');
                          },
                        },
                      ]
                    : []),
                ]}
              />
            </div>

            <div className="flex items-center gap-0.5 shrink-0">
              <DropdownMenu
                ariaLabel="Assistant mode"
                align="right"
                widthClass="w-44"
                trigger={
                  <span className="inline-flex items-center gap-1 px-1 py-1 text-[11px] font-medium text-ink-600 dark:text-paper-200 hover:text-ink-900 dark:hover:text-paper-50 transition-colors">
                    {agentic ? (
                      <Shield className="w-3 h-3 shrink-0" aria-hidden="true" />
                    ) : (
                      <Gauge className="w-3 h-3 shrink-0" aria-hidden="true" />
                    )}
                    <span>{modeLabel}</span>
                    <ChevronDown className="w-3 h-3 shrink-0 opacity-60" aria-hidden="true" />
                  </span>
                }
                items={[
                  {
                    id: 'mode-agent',
                    label: 'Agent — use workspace tools',
                    icon: <Shield className="w-3.5 h-3.5" />,
                    onClick: () => onAgenticChange(true),
                  },
                  {
                    id: 'mode-quick',
                    label: 'Quick — answer directly',
                    icon: <Gauge className="w-3.5 h-3.5" />,
                    onClick: () => onAgenticChange(false),
                  },
                ]}
              />

              <button
                type="button"
                onClick={dictation.toggle}
                disabled={!dictation.recording && (loading || !dictation.supported)}
                aria-label={dictation.recording ? 'Stop dictating' : 'Dictate message'}
                aria-pressed={dictation.recording}
                title={
                  dictation.recording
                    ? 'Stop dictating'
                    : dictation.supported
                    ? 'Voice input'
                    : 'Voice input unavailable — ask an admin to configure Gemini Live in the Admin Console'
                }
                className={`relative shrink-0 h-6 w-6 flex items-center justify-center r-control transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                  dictation.recording
                    ? 'bg-red-600 text-white'
                    : 'text-ink-500 dark:text-ink-400 hover:text-ink-900 dark:hover:text-paper-100 hover:bg-paper-100 dark:hover:bg-ink-800'
                }`}
              >
                {dictation.recording && (
                  <span
                    className="absolute inset-0 r-control ring-2 ring-red-500/50 animate-pulse"
                    aria-hidden="true"
                  />
                )}
                {dictation.recording ? (
                  <Square className="w-3 h-3 fill-current" aria-hidden="true" />
                ) : (
                  <Mic className="w-3.5 h-3.5" aria-hidden="true" />
                )}
              </button>

              {loading ? (
                <button
                  type="button"
                  onClick={onStop}
                  title="Stop generating"
                  aria-label="Stop generating"
                  className="shrink-0 h-7 w-7 flex items-center justify-center rounded-full bg-red-600 text-white"
                >
                  <Square className="w-3 h-3 fill-current" aria-hidden="true" />
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={!canSend}
                  aria-label="Send message"
                  title="Send message"
                  className="shrink-0 h-7 w-7 flex items-center justify-center rounded-full bg-ink-900 dark:bg-paper-50 text-paper-50 dark:text-ink-950 transition-opacity disabled:opacity-30 disabled:cursor-not-allowed"
                >
                  <ArrowUp className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              )}
            </div>
          </div>
        </form>

        {dictation.recording && !value.trim() && (
          <span className="sr-only" role="status" aria-live="polite">
            {dictation.status === 'connecting' ? 'Connecting voice input' : 'Listening for speech'}
          </span>
        )}
        {loading && (
          <span className="sr-only" role="status" aria-live="polite">
            <Loader2 className="w-3 h-3 animate-spin inline" aria-hidden="true" /> Assistant is working
          </span>
        )}
      </div>
    </div>
  );
}
