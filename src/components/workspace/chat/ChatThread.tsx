'use client';

import { memo, useCallback, useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ArrowDown, ExternalLink, FileText, Trash2 } from 'lucide-react';
import { remarkCitations } from '@/lib/remarkCitations';
import { formatBytes } from '@/lib/chatAttachments';
import type { AgentToolCall, AiChatMessage, AiCitation, AiThreadMeta } from '@/lib/types';
import { useWorkspaceStore } from '@/store/useWorkspaceStore';
import { AgentToolSteps } from '@/components/workspace/chat/AgentToolSteps';
import { ThinkingBlock } from '@/components/workspace/chat/ThinkingBlock';
import { CitationSources, SiteFavicon } from '@/components/workspace/chat/CitationSources';
import { Tooltip } from '@/components/ui/Tooltip';

const EMPTY_MESSAGES: AiChatMessage[] = [];

export interface ChatThreadProps {
  aiLoading: boolean;
  aiTab: string;
  /** The conversation being shown (which notebook's chat, or the workspace chat). */
  thread: AiThreadMeta | null;
  threadLabel: string;
  /** Permanently delete the current previous chat (archived threads only). */
  onDeleteThread: () => void;
  activeNoteId: string | null;
  activeNoteContent: string;
  endpointUrl: string;
  modelLabel: string;
  onDecideApproval: (
    threadId: string,
    messageIndex: number,
    call: AgentToolCall,
    decision: 'approve' | 'reject'
  ) => Promise<{ ok: boolean; output?: string; error?: boolean; message?: string }>;
  onInsertIntoNote: (insertable: string) => void;
  onOpenSourceNote: (noteId: string) => void;
}

/**
 * The scrolling chat message list for the active thread. Subscribes to chat
 * state itself so streaming token updates only re-render this subtree, not the
 * entire workspace shell.
 */
export const ChatThread = memo(function ChatThread({
  aiLoading,
  aiTab,
  thread,
  threadLabel,
  onDeleteThread,
  activeNoteId,
  activeNoteContent,
  endpointUrl,
  modelLabel,
  onDecideApproval,
  onInsertIntoNote,
  onOpenSourceNote,
}: ChatThreadProps) {
  const threadId = useWorkspaceStore((s) => s.aiActiveThreadId);
  const messages = useWorkspaceStore(
    (s) => (threadId ? s.aiThreadsById[threadId]?.messages : undefined) ?? EMPTY_MESSAGES
  );
  const aiCompactedCount = useWorkspaceStore(
    (s) => (threadId ? s.aiThreadsById[threadId]?.compactedCount : 0) ?? 0
  );
  const clearAiMessages = useWorkspaceStore((s) => s.clearAiMessages);
  const archived = thread?.kind === 'notebook' && thread.notebookId === null;

  const [activeCitation, setActiveCitation] = useState<AiCitation | null>(null);
  const [showScrollDown, setShowScrollDown] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const atBottomRef = useRef(true);

  const lastMessage = messages[messages.length - 1];
  const lastText = lastMessage?.text ?? '';
  const lastStreaming = Boolean(lastMessage?.streaming);

  useEffect(() => {
    if (aiTab !== 'ask') return;
    atBottomRef.current = true;
    setShowScrollDown(false);
  }, [aiTab]);

  // A different conversation: start at its latest message.
  useEffect(() => {
    atBottomRef.current = true;
    setShowScrollDown(false);
  }, [threadId]);

  useEffect(() => {
    if (aiTab !== 'ask') return;
    const el = scrollRef.current;
    if (!el || !atBottomRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [messages.length, lastText, lastStreaming, aiTab]);

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const atBottom = distance <= 64;
    atBottomRef.current = atBottom;
    setShowScrollDown((prev) => (prev === !atBottom ? prev : !atBottom));
  }, []);

  const scrollToBottom = useCallback(() => {
    atBottomRef.current = true;
    setShowScrollDown(false);
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  }, []);

  if (aiTab !== 'ask') return null;

  return (
    <div className="flex-1 flex flex-col min-h-0">
      {archived && (
        <div className="px-3.5 py-2 border-b border-paper-200 dark:border-ink-800 flex items-center justify-between gap-2 text-[11px] bg-paper-100/70 dark:bg-ink-950/60">
          <span className="text-ink-600 dark:text-paper-200 min-w-0">
            This notebook was deleted. This conversation is kept for reference.
          </span>
          <button
            type="button"
            onClick={onDeleteThread}
            className="shrink-0 inline-flex items-center gap-1 text-red-600 dark:text-red-400 hover:underline"
          >
            <Trash2 className="w-3 h-3" />
            <span>Delete this chat</span>
          </button>
        </div>
      )}
      {(messages.length > 0 || aiCompactedCount > 0) && (
        <div className="px-3.5 py-1.5 border-b border-paper-200 dark:border-ink-800 flex items-center justify-between text-[10px]">
          <div className="flex items-center gap-1.5">
            {aiCompactedCount > 0 ? (
              <Tooltip
                label={`${aiCompactedCount} earlier messages summarized into session memory to preserve context.`}
                side="bottom"
              >
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 r-tag bg-accent-50 dark:bg-accent-900/40 text-accent-700 dark:text-emerald-300 border border-accent-600/20 font-medium">
                  <span>Compacted ({aiCompactedCount})</span>
                </span>
              </Tooltip>
            ) : (
              <span className="text-ink-400">Chat history saved in {threadLabel}</span>
            )}
          </div>
          <button
            type="button"
            disabled={aiLoading || !threadId}
            onClick={async () => {
              if (threadId) await clearAiMessages(threadId);
            }}
            className="inline-flex items-center gap-1 text-ink-500 hover:text-ink-900 dark:hover:text-paper-100 disabled:opacity-40"
          >
            <Trash2 className="w-3 h-3" />
            <span>Clear chat</span>
          </button>
        </div>
      )}

      <div className="relative flex-1 min-h-0">
        <div
          ref={scrollRef}
          onScroll={handleScroll}
          className="h-full overflow-y-auto px-3 pt-3.5 pb-10 space-y-2.5 text-xs"
        >
          {messages.length === 0 ? (
            <div className="r-panel bg-white dark:bg-ink-950 border border-paper-200 dark:border-ink-800 p-3.5 text-ink-500 space-y-2">
              <p>
                {thread?.kind === 'workspace' || !thread
                  ? 'Ask anything about your notes across all notebooks—summarize meetings, pull out decisions, or search your workspace.'
                  : `Ask anything about the notes in "${threadLabel}"—this chat searches that notebook by default and keeps its history separate.`}
              </p>
              <p className="text-[11px] text-ink-400 truncate">
                {endpointUrl
                  ? `Model: ${modelLabel || 'Configured by admin'}`
                  : 'AI has not been configured by the admin yet.'}
              </p>
            </div>
          ) : (
            messages.map((msg, idx) => (
              <div key={idx} className={msg.role === 'user' ? 'flex justify-end pl-6' : 'pr-3'}>
                <div
                  className={`px-3.5 py-3 leading-relaxed ${
                    msg.role === 'user'
                      ? 'w-fit max-w-full break-words whitespace-pre-wrap rounded-xl bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950'
                      : msg.error
                      ? 'whitespace-pre-wrap rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800 text-amber-900 dark:text-amber-200'
                      : 'rounded-xl bg-white dark:bg-ink-950 border border-paper-200 dark:border-ink-800'
                  }`}
                >
                  {msg.role === 'user' && msg.attachments && msg.attachments.length > 0 && (
                    <div className="mb-1.5 flex flex-wrap gap-1">
                      {msg.attachments.map((att) => (
                        <Tooltip
                          key={att.id}
                          label={`${att.filename} — ${formatBytes(att.sizeBytes)}${
                            att.note ? ` (${att.note})` : ''
                          }`}
                          side="top"
                        >
                          <a
                            href={att.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 max-w-full px-1.5 py-0.5 r-tag bg-white/10 dark:bg-ink-900/40 border border-white/15 dark:border-ink-700 text-[10px] hover:underline"
                          >
                            <FileText className="w-3 h-3 shrink-0" aria-hidden="true" />
                            <span className="truncate max-w-[150px]">{att.filename}</span>
                            <span className="opacity-70 shrink-0">{formatBytes(att.sizeBytes)}</span>
                          </a>
                        </Tooltip>
                      ))}
                    </div>
                  )}
                  {msg.role === 'assistant' && msg.toolCalls && msg.toolCalls.length > 0 && (
                    <AgentToolSteps
                      toolCalls={msg.toolCalls}
                      onDecideApproval={(call, decision) =>
                        onDecideApproval(threadId ?? '', idx, call, decision)
                      }
                    />
                  )}
                  {msg.role === 'assistant' && msg.thinking && (
                    <ThinkingBlock thinking={msg.thinking} />
                  )}
                  {msg.role === 'assistant' && !msg.error ? (
                    msg.text ? (
                      <div className="markdown-body text-xs leading-relaxed">
                        <ReactMarkdown
                          remarkPlugins={[remarkGfm, remarkCitations]}
                          components={{
                            a: ({ href, children }) => {
                              if (href && href.startsWith('citation:')) {
                                const num = Number(href.slice('citation:'.length));
                                const citation = msg.citations?.find((c) => c.num === num);
                                if (citation) {
                                  return (
                                    <Tooltip label={citation.title} side="top">
                                      <button
                                        type="button"
                                        onClick={() => setActiveCitation(citation)}
                                        className="inline-flex items-center align-baseline px-1 mx-0.5 rounded bg-accent-50 dark:bg-accent-900/50 text-accent-700 dark:text-emerald-300 border border-accent-600/25 text-[10px] font-mono leading-none hover:bg-accent-100 dark:hover:bg-accent-900"
                                      >
                                        [{num}]
                                      </button>
                                    </Tooltip>
                                  );
                                }
                                return <span>{children}</span>;
                              }
                              return (
                                <a href={href} target="_blank" rel="noopener noreferrer">
                                  {children}
                                </a>
                              );
                            },
                          }}
                        >
                          {msg.text}
                        </ReactMarkdown>
                      </div>
                    ) : msg.streaming ? (
                      <div
                        className="flex items-center gap-1.5 text-ink-400"
                        role="status"
                        aria-live="polite"
                      >
                        <span className="inline-flex gap-1" aria-hidden="true">
                          <span className="w-1.5 h-1.5 rounded-full bg-current animate-pulse" />
                          <span className="w-1.5 h-1.5 rounded-full bg-current animate-pulse [animation-delay:150ms]" />
                          <span className="w-1.5 h-1.5 rounded-full bg-current animate-pulse [animation-delay:300ms]" />
                        </span>
                        <span>
                          {msg.toolCalls && msg.toolCalls.length > 0 ? 'Working…' : 'Thinking…'}
                        </span>
                      </div>
                    ) : null
                  ) : (
                    msg.text
                  )}
                  {msg.streaming && msg.text && (
                    <span
                      className="inline-block w-1.5 h-3 ml-0.5 align-middle bg-current opacity-50 animate-pulse"
                      aria-hidden="true"
                    />
                  )}
                  {msg.citations && msg.citations.length > 0 && (
                    <CitationSources citations={msg.citations} onSelect={setActiveCitation} />
                  )}
                  {msg.insertable && activeNoteId && (
                    <button
                      onClick={() => onInsertIntoNote(msg.insertable as string)}
                      className="mt-2 block text-[11px] text-accent-600 dark:text-emerald-400 hover:underline font-medium"
                    >
                      Insert into note
                    </button>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
        <div
          className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-paper-50 via-paper-50/80 to-transparent dark:from-ink-900 dark:via-ink-900/80"
          aria-hidden="true"
        />
        {showScrollDown && (
          <div className="absolute left-1/2 -translate-x-1/2 bottom-2.5 z-10">
            <Tooltip
              label={
                aiLoading
                  ? 'Answer in progress — scroll to latest messages'
                  : 'Scroll to latest messages'
              }
              side="top"
            >
              <button
                type="button"
                onClick={scrollToBottom}
                aria-label="Scroll to latest messages"
                aria-busy={aiLoading}
                data-streaming={aiLoading ? 'true' : undefined}
                className="relative h-8 w-8 rounded-full bg-white dark:bg-ink-800 border border-paper-200 dark:border-ink-700 text-ink-600 dark:text-paper-200 shadow-lg hover:bg-paper-100 dark:hover:bg-ink-700 flex items-center justify-center transition-colors"
              >
                {aiLoading && (
                  <svg
                    className="pointer-events-none absolute -inset-[3px] h-[38px] w-[38px] animate-folio-spin text-sky-400 dark:text-sky-400"
                    viewBox="0 0 38 38"
                    fill="none"
                    aria-hidden="true"
                    data-testid="scroll-fab-progress"
                  >
                    <defs>
                      <linearGradient
                        id="folio-scroll-fab-ring"
                        x1="0%"
                        y1="0%"
                        x2="100%"
                        y2="100%"
                      >
                        <stop offset="0%" stopColor="currentColor" stopOpacity="0.12" />
                        <stop offset="100%" stopColor="currentColor" stopOpacity="1" />
                      </linearGradient>
                    </defs>
                    <circle
                      cx="19"
                      cy="19"
                      r="17"
                      stroke="currentColor"
                      strokeOpacity="0.16"
                      strokeWidth="2.5"
                    />
                    <circle
                      cx="19"
                      cy="19"
                      r="17"
                      stroke="url(#folio-scroll-fab-ring)"
                      strokeWidth="2.5"
                      strokeLinecap="round"
                      strokeDasharray="50 57"
                    />
                  </svg>
                )}
                <ArrowDown className="w-4 h-4" aria-hidden="true" />
              </button>
            </Tooltip>
          </div>
        )}
      </div>

      {activeCitation && (
        <div className="mx-3 mb-2 p-2.5 r-panel bg-white dark:bg-ink-950 border border-accent-600/30 text-[11px]">
          <div className="flex justify-between gap-2 font-semibold">
            <span className="truncate inline-flex items-center gap-1.5 min-w-0">
              {activeCitation.url && (
                <span className="w-4 h-4 rounded-sm bg-paper-100 dark:bg-ink-800 flex items-center justify-center overflow-hidden shrink-0">
                  <SiteFavicon url={activeCitation.url} className="w-3 h-3 object-contain" />
                </span>
              )}
              <span className="truncate">
                [{activeCitation.num}] {activeCitation.title}
              </span>
            </span>
            <button onClick={() => setActiveCitation(null)} aria-label="Close citation">
              ×
            </button>
          </div>
          <p className="text-ink-500 mt-1 line-clamp-3">{activeCitation.snippet}</p>
          {activeCitation.url ? (
            <a
              href={activeCitation.url}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-1 inline-flex items-center gap-1 text-accent-600 dark:text-emerald-400 font-medium hover:underline break-all"
            >
              <ExternalLink className="w-3 h-3 shrink-0" aria-hidden="true" />
              <span className="truncate">{activeCitation.url}</span>
            </a>
          ) : (
            <button
              onClick={() => {
                onOpenSourceNote(activeCitation.noteId);
                setActiveCitation(null);
              }}
              className="mt-1 text-accent-600 dark:text-emerald-400 font-medium hover:underline"
            >
              Open source note
            </button>
          )}
        </div>
      )}
    </div>
  );
});
