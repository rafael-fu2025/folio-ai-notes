'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  BookOpen,
  ChevronDown,
  File as FileIcon,
  FileArchive,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Gauge,
  Image as ImageIcon,
  Loader2,
  Mic,
  Music,
  Plus,
  Presentation,
  Shield,
  Sparkles,
  Square,
  Video,
  X,
} from 'lucide-react';
import { DropdownMenu } from '@/components/ui/DropdownMenu';
import { Tooltip } from '@/components/ui/Tooltip';
import {
  formatBytes,
  type ChatAttachmentKind,
  type ChatAttachmentMeta,
} from '@/lib/chatAttachments';
import { modelDisplayLabel, modelOptionLabel } from '@/lib/modelOptions';
import type { AiModelOption, AiScope } from '@/lib/types';

/** What the assistant may use as context for the next message. */
export type ChatScope = AiScope;

const SCOPE_LABELS: Record<ChatScope, string> = {
  note: 'This note',
  notebook: 'This notebook',
  meetings: 'Meetings',
  all: 'All notebooks',
};

export interface ChatDictationControls {
  recording: boolean;
  status: 'idle' | 'connecting' | 'listening' | 'stopping' | 'error';
  supported: boolean;
  /** Shown in the mic tooltip when voice input is blocked by the account's service access. */
  disabledReason?: string;
  /** Rolling mic loudness history (0-100) for the live waveform. */
  audioLevels: number[];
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
  /** Scope choices offered for the current chat (depends on its notebook). */
  scopeOptions?: ChatScope[];
  onScopeChange: (scope: ChatScope) => void;
  model: string;
  /** Optional friendly name shown instead of the raw model id. */
  modelDisplayName?: string;
  /** Optional admin-uploaded model logo (data URL). */
  modelLogo?: string;
  /** All models configured for the active provider. */
  modelOptions?: AiModelOption[];
  /** Switch the model used for subsequent chat messages. */
  onModelSelect?: (modelId: string) => void;
  agentic: boolean;
  onAgenticChange: (agentic: boolean) => void;
  /** Files attached to the next chat message. */
  attachments: ChatAttachmentMeta[];
  /** True while one or more attachment uploads are in flight. */
  uploadingAttachments?: boolean;
  /** Upload one or more files; the picker, drag/drop and paste all call this. */
  onUploadFiles: (files: File[]) => void;
  /** Remove a pending or failed attachment chip. */
  onRemoveAttachment: (id: string) => void;
  isAdmin?: boolean;
}

function AttachmentKindIcon({ kind }: { kind: ChatAttachmentKind }) {
  const cls = 'w-3.5 h-3.5 shrink-0';
  switch (kind) {
    case 'image':
      return <ImageIcon className={cls} aria-hidden="true" />;
    case 'spreadsheet':
    case 'data':
      return <FileSpreadsheet className={cls} aria-hidden="true" />;
    case 'presentation':
      return <Presentation className={cls} aria-hidden="true" />;
    case 'code':
      return <FileCode2 className={cls} aria-hidden="true" />;
    case 'archive':
      return <FileArchive className={cls} aria-hidden="true" />;
    case 'audio':
      return <Music className={cls} aria-hidden="true" />;
    case 'video':
      return <Video className={cls} aria-hidden="true" />;
    case 'ebook':
      return <BookOpen className={cls} aria-hidden="true" />;
    case 'pdf':
    case 'document':
    case 'text':
      return <FileText className={cls} aria-hidden="true" />;
    default:
      return <FileIcon className={cls} aria-hidden="true" />;
  }
}

/**
 * Chat composer styled like the reference AI input card:
 * a rounded outer card with a scope pill row on top, a bordered textarea box,
 * attachment chips, and a bottom toolbar (+ upload + model on the left,
 * mode + mic + circular send on the right).
 */
export function ChatComposer({
  value,
  onChange,
  onSubmit,
  loading,
  onStop,
  dictation,
  scope,
  scopeOptions,
  onScopeChange,
  model,
  modelDisplayName = '',
  modelLogo = '',
  modelOptions = [],
  onModelSelect,
  agentic,
  onAgenticChange,
  attachments,
  uploadingAttachments = false,
  onUploadFiles,
  onRemoveAttachment,
  isAdmin = false,
}: ChatComposerProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [dragActive, setDragActive] = useState(false);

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

  const canSend = (value.trim().length > 0 || attachments.length > 0) && !loading;
  const scopeMenuItems = (scopeOptions ?? (['note', 'meetings', 'all'] as ChatScope[])).map((sc) => ({
    id: `scope-${sc}`,
    label: SCOPE_LABELS[sc],
    onClick: () => onScopeChange(sc),
  }));

  const modeLabel = agentic ? 'Agent' : 'Quick';
  const dictationStopping = dictation.status === 'stopping';
  const dictationConnecting = dictation.recording && dictation.status === 'connecting';
  const dictationListening = dictation.recording && dictation.status !== 'connecting';
  const dictationBusy = dictation.recording || dictationStopping;
  const waveLevels =
    dictation.audioLevels && dictation.audioLevels.length > 0
      ? dictation.audioLevels
      : [0, 0, 0, 0, 0, 0, 0];
  const activeOption = modelOptions.find((opt) => opt.id === model);
  // Never show the raw model id: prefer the option's display name, then the
  // explicit display name prop, then a generic label.
  const activeDisplayName =
    (activeOption?.displayName || '').trim() ||
    modelDisplayName.trim() ||
    modelDisplayLabel(modelOptions, model, 'Default model');
  const activeLogo = activeOption?.logo || modelLogo;
  const modelMenuItems = [
    ...(modelOptions.length > 0
      ? modelOptions.map((opt, idx) => ({
          id: `model-option-${opt.id}`,
          label: modelOptionLabel(opt, idx),
          keywords: `${opt.displayName || ''} ${opt.id}`,
          icon: opt.logo ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={opt.logo}
              alt=""
              className="w-4 h-4 rounded object-cover border border-paper-200 dark:border-ink-700 bg-paper-50 dark:bg-ink-950"
            />
          ) : (
            <Sparkles className="w-3.5 h-3.5" />
          ),
          shortcut: opt.id === model ? '✓' : undefined,
          onClick: () => onModelSelect?.(opt.id),
        }))
      : [
          {
            id: 'model-current',
            label: model ? activeDisplayName : 'No model configured',
            disabled: true,
            onClick: () => undefined,
          },
        ]),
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
  ];

  const handleFilesPicked = (fileList: FileList | null | undefined) => {
    if (!fileList || fileList.length === 0) return;
    onUploadFiles(Array.from(fileList));
  };

  return (
    <div className="px-2.5 pb-2.5 pt-1 shrink-0">
      <div
        className={`rounded-2xl border p-1.5 transition-colors ${
          dragActive
            ? 'border-accent-600 dark:border-emerald-500 bg-accent-50/60 dark:bg-accent-900/20'
            : 'border-paper-200 dark:border-ink-800 bg-paper-100/70 dark:bg-ink-950/70'
        }`}
        onDragOver={(e) => {
          if (e.dataTransfer?.types?.includes('Files')) {
            e.preventDefault();
            setDragActive(true);
          }
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragActive(false);
        }}
        onDrop={(e) => {
          if (e.dataTransfer?.files?.length) {
            e.preventDefault();
            setDragActive(false);
            handleFilesPicked(e.dataTransfer.files);
          }
        }}
      >
        {/* Top row: context scope pill */}
        <div className="flex items-center justify-between gap-2 px-0.5 pb-1.5">
          <DropdownMenu
            ariaLabel="Chat context scope"
            align="left"
            widthClass="w-44"
            trigger={
              <Tooltip label="Chat context scope" side="top">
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
              </Tooltip>
            }
            items={scopeMenuItems}
          />
          {dragActive && (
            <span className="text-[10px] font-medium text-accent-700 dark:text-emerald-300 truncate">
              Drop files to attach
            </span>
          )}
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
          {attachments.length > 0 && (
            <div
              className="mb-1.5 flex flex-wrap gap-1"
              aria-label="Attached files"
            >
              {attachments.map((att) => (
                <span
                  key={att.id}
                  className="inline-flex items-center gap-1 max-w-full pl-1.5 pr-0.5 py-0.5 r-tag border border-paper-200 dark:border-ink-700 bg-paper-50 dark:bg-ink-950 text-[10px] text-ink-700 dark:text-paper-200"
                >
                  <AttachmentKindIcon kind={att.kind} />
                  <Tooltip
                    label={`${att.filename}${att.note ? ` (${att.note})` : ''} — ${formatBytes(att.sizeBytes)}`}
                    side="top"
                  >
                    <a
                      href={att.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="truncate max-w-[130px] hover:underline"
                    >
                      {att.filename}
                    </a>
                  </Tooltip>
                  <span className="text-ink-400 shrink-0">{formatBytes(att.sizeBytes)}</span>
                  <Tooltip label="Remove attachment" side="top">
                    <button
                      type="button"
                      onClick={() => {
                        if (att.id.startsWith('pending:')) return;
                        onRemoveAttachment(att.id);
                      }}
                      disabled={att.id.startsWith('pending:')}
                      aria-label={`Remove ${att.filename}`}
                      className="shrink-0 h-4 w-4 flex items-center justify-center r-control text-ink-400 hover:text-ink-900 dark:hover:text-paper-100 disabled:opacity-40"
                    >
                      <X className="w-2.5 h-2.5" aria-hidden="true" />
                    </button>
                  </Tooltip>
                </span>
              ))}
              {uploadingAttachments && (
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] text-ink-500">
                  <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                  <span>Extracting…</span>
                </span>
              )}
            </div>
          )}

          <textarea
            ref={textareaRef}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={handleKeyDown}
            onPaste={(e) => {
              const files: File[] = [];
              for (const item of Array.from(e.clipboardData?.items || [])) {
                if (item.kind !== 'file') continue;
                const file = item.getAsFile();
                if (file) files.push(file);
              }
              if (files.length > 0) {
                e.preventDefault();
                onUploadFiles(files);
              }
            }}
            rows={1}
            placeholder={
              dictationConnecting
                ? 'Connecting voice input…'
                : dictationStopping
                ? 'Finishing voice input…'
                : dictation.recording
                ? 'Listening… speak to type'
                : attachments.length > 0
                ? 'Ask about the attached files…'
                : 'Ask anything about your notes...'
            }
            aria-label="Ask AI about your notes"
            className="w-full resize-none bg-transparent text-xs leading-relaxed text-ink-900 dark:text-paper-50 placeholder:text-ink-400 dark:placeholder:text-ink-500 focus:outline-none min-h-[34px] max-h-[140px]"
          />

          {/* Bottom toolbar */}
          <div className="mt-1 flex items-center justify-between gap-1 min-w-0">
            <div className="flex items-center gap-0.5 min-w-0 flex-1 overflow-hidden">
              <input
                ref={fileInputRef}
                type="file"
                multiple
                className="hidden"
                aria-hidden="true"
                tabIndex={-1}
                onChange={(e) => {
                  handleFilesPicked(e.target.files);
                  // Reset so the same file can be picked again immediately.
                  e.target.value = '';
                }}
              />
              <Tooltip label="Attach files" side="top">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={loading}
                  aria-label="Attach files"
                  className="shrink-0 h-6 w-6 flex items-center justify-center r-control text-ink-500 dark:text-ink-400 hover:text-ink-900 dark:hover:text-paper-100 hover:bg-paper-100 dark:hover:bg-ink-800 disabled:opacity-40"
                >
                  <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </Tooltip>

              <DropdownMenu
                ariaLabel="AI model"
                align="left"
                widthClass="w-64"
                searchable
                searchPlaceholder="Search models..."
                emptyLabel="No matching models."
                maxVisibleItems={5}
                triggerClassName="min-w-0 flex-1"
                trigger={
                  <Tooltip
                    label={activeDisplayName}
                    side="top"
                    className="inline-flex items-center min-w-0 max-w-full"
                  >
                    <span className="inline-flex items-center gap-1 min-w-0 max-w-full px-1 py-1 text-[11px] font-medium text-ink-600 dark:text-paper-200 hover:text-ink-900 dark:hover:text-paper-50 transition-colors">
                      {activeLogo ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={activeLogo}
                          alt=""
                          aria-hidden="true"
                          className="w-4 h-4 rounded object-cover shrink-0 border border-paper-200 dark:border-ink-700 bg-paper-50 dark:bg-ink-950"
                        />
                      ) : (
                        <Sparkles className="w-3 h-3 shrink-0 text-accent-600 dark:text-emerald-400" aria-hidden="true" />
                      )}
                      <span className="truncate min-w-0">
                        {model ? activeDisplayName : 'AI model'}
                      </span>
                      <ChevronDown className="w-3 h-3 shrink-0 opacity-60" aria-hidden="true" />
                    </span>
                  </Tooltip>
                }
                items={modelMenuItems}
              />
            </div>

            <div className="flex items-center gap-0.5 shrink-0">
              <DropdownMenu
                ariaLabel="Assistant mode"
                align="right"
                widthClass="w-64"
                trigger={
                  <Tooltip label={agentic ? 'Agent mode' : 'Quick answer'} side="top">
                    <span className="inline-flex items-center gap-1 px-1 py-1 text-[11px] font-medium text-ink-600 dark:text-paper-200 hover:text-ink-900 dark:hover:text-paper-50 transition-colors">
                      {agentic ? (
                        <Shield className="w-3 h-3 shrink-0" aria-hidden="true" />
                      ) : (
                        <Gauge className="w-3 h-3 shrink-0" aria-hidden="true" />
                      )}
                      <span>{modeLabel}</span>
                      <ChevronDown className="w-3 h-3 shrink-0 opacity-60" aria-hidden="true" />
                    </span>
                  </Tooltip>
                }
                items={[
                  {
                    id: 'mode-agent',
                    label: 'Agent mode',
                    description: 'Use workspace tools to read and update notes.',
                    icon: <Shield className="w-3.5 h-3.5" />,
                    selected: agentic,
                    onClick: () => onAgenticChange(true),
                  },
                  {
                    id: 'mode-quick',
                    label: 'Quick answer',
                    description: 'Answer directly without using tools.',
                    icon: <Gauge className="w-3.5 h-3.5" />,
                    selected: !agentic,
                    onClick: () => onAgenticChange(false),
                  },
                ]}
              />

              {dictationBusy ? (
                dictationListening ? (
                  <div
                    className="inline-flex items-center gap-1.5 rounded-full bg-ink-900 dark:bg-accent-900/80 pl-2 pr-1 py-1 shrink-0"
                    role="group"
                    aria-label="Voice input active"
                  >
                    <span className="flex items-center gap-[2px] h-5" aria-hidden="true">
                      {waveLevels.map((level, idx) => {
                        const clamped = Math.min(100, Math.max(0, level));
                        const height = 4 + Math.round((clamped / 100) * 14);
                        return (
                          <span
                            key={idx}
                            className="w-[2px] rounded-full bg-paper-50 dark:bg-emerald-200 transition-[height] duration-75 ease-out"
                            style={{ height: `${height}px` }}
                          />
                        );
                      })}
                    </span>
                    <Tooltip label="Stop dictating" side="top">
                      <button
                        type="button"
                        onClick={dictation.toggle}
                        aria-label="Stop dictating"
                        className="h-5 w-5 rounded-full bg-paper-50/15 hover:bg-paper-50/25 text-paper-50 flex items-center justify-center transition-colors"
                      >
                        <Square className="w-2.5 h-2.5 fill-current" aria-hidden="true" />
                      </button>
                    </Tooltip>
                  </div>
                ) : (
                  <Tooltip
                    label={
                      dictationStopping
                        ? 'Stopping voice input…'
                        : 'Connecting voice input… click to cancel'
                    }
                    side="top"
                  >
                    <button
                      type="button"
                      onClick={dictation.toggle}
                      disabled={dictationStopping}
                      aria-busy={dictationConnecting || dictationStopping}
                      aria-label={
                        dictationStopping ? 'Stopping voice input' : 'Cancel connecting voice input'
                      }
                      className="inline-flex items-center gap-1.5 rounded-full bg-ink-900 dark:bg-accent-900/80 px-2 py-1 text-[10px] font-medium text-paper-50 dark:text-emerald-100 shrink-0 disabled:cursor-default"
                    >
                      <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                      <span>{dictationStopping ? 'Stopping…' : 'Connecting…'}</span>
                    </button>
                  </Tooltip>
                )
              ) : (
                <Tooltip
                  label={
                    dictation.disabledReason
                      ? dictation.disabledReason
                      : dictation.supported
                      ? 'Voice input'
                      : 'Voice input unavailable — ask an admin to configure Gemini Live in the Admin Console'
                  }
                  side="top"
                >
                  <button
                    type="button"
                    onClick={dictation.toggle}
                    disabled={loading || !dictation.supported || Boolean(dictation.disabledReason)}
                    aria-label="Dictate message"
                    aria-pressed={false}
                    className="relative shrink-0 h-6 w-6 flex items-center justify-center r-control transition-colors text-ink-500 dark:text-ink-400 hover:text-ink-900 dark:hover:text-paper-100 hover:bg-paper-100 dark:hover:bg-ink-800 disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <Mic className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </Tooltip>
              )}

              {loading ? (
                <Tooltip label="Stop generating" side="top">
                  <button
                    type="button"
                    onClick={onStop}
                    aria-label="Stop generating"
                    className="shrink-0 h-7 w-7 flex items-center justify-center rounded-full bg-red-600 text-white"
                  >
                    <Square className="w-3 h-3 fill-current" aria-hidden="true" />
                  </button>
                </Tooltip>
              ) : (
                <Tooltip label="Send message" side="top">
                  <button
                    type="submit"
                    disabled={!canSend}
                    aria-label="Send message"
                    className="shrink-0 h-7 w-7 flex items-center justify-center rounded-full bg-ink-900 dark:bg-paper-50 text-paper-50 dark:text-ink-950 transition-opacity disabled:opacity-30 disabled:cursor-not-allowed"
                  >
                    <ArrowUp className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </Tooltip>
              )}
            </div>
          </div>
        </form>

        {dictationBusy && !value.trim() && (
          <span className="sr-only" role="status" aria-live="polite">
            {dictationConnecting
              ? 'Connecting voice input'
              : dictationStopping
              ? 'Finishing voice input'
              : 'Listening for speech'}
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
