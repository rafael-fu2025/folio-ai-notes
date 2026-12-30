import type { ChatAttachmentMeta } from './chatAttachments';

export type NoteType = 'Note' | 'Meeting' | 'Spec' | 'Research' | 'Daily' | 'Web Clip' | 'Person' | 'Book' | 'Project';

export type WorkspaceView =
  | 'daily'
  | 'calendar'
  | 'database'
  | 'all'
  | 'unfiled'
  | 'pinned'
  | 'tasks'
  | 'transcripts'
  | 'graph'
  | 'whiteboard'
  | 'study'
  | 'smart:recent'
  | 'smart:meetings'
  | 'smart:tasks'
  | 'smart:clips'
  | 'smart:private'
  | 'archive'
  | 'trash'
  | `folder:${string}`;

export type UserRole = 'owner' | 'admin' | 'member';
export type WorkspaceTier = 'personal' | 'pro' | 'team';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  tier?: WorkspaceTier;
  isAdmin: boolean;
  isDefaultLocal?: boolean;
  /** True when two-factor authentication (TOTP) is enabled for this account. */
  mfaEnabled?: boolean;
  /** Services revoked for this account by an admin (empty = all allowed). */
  disabledServices?: string[];
}

export interface Notebook {
  id: string;
  name: string;
  createdAt: number;
}

export interface TranscriptSegment {
  id?: string;
  speaker: string;
  time: string;
  startMs?: number;
  text: string;
}

/**
 * A proposed context-aware correction for one transcript segment.
 * `segmentId` is null for segments that have not been saved to the server yet
 * (e.g. the live/optimistic row in the drawer).
 */
export interface TranscriptCorrection {
  segmentId: string | null;
  index: number;
  original: string;
  corrected: string;
  reason?: string;
}

export interface NoteSnapshot {
  id: string;
  reason: string;
  savedAt: number;
  title: string;
  content: string;
  metadata?: Record<string, unknown> | null;
}

export interface Note {
  id: string;
  title: string;
  notebookId: string | null;
  folder: string;
  type: NoteType;
  properties: Record<string, string>;
  tags: string[];
  pinned: boolean;
  archived: boolean;
  isPrivate?: boolean;
  shareToken?: string | null;
  shareExpiresAt?: number | null;
  hasTranscript: boolean;
  hasAudio?: boolean;
  transcript: TranscriptSegment[];
  snapshots: NoteSnapshot[];
  /**
   * False when `snapshots` only contains lightweight summaries (no `content`),
   * as returned by the initial workspace payload. Version History loads the
   * full snapshot bodies on demand and flips this to true.
   */
  snapshotsLoaded?: boolean;
  createdAt: number;
  updatedAt: number;
  content: string;
}

export interface CalendarEvent {
  id: string;
  title: string;
  startTime: number;
  endTime?: number | null;
  location?: string | null;
  description?: string | null;
  linkedNoteId?: string | null;
}

/** Lightweight summary of a deleted note waiting in Trash. */
export interface TrashNoteSummary {
  id: string;
  originalNoteId: string;
  title: string;
  displayTitle: string;
  noteType: NoteType;
  notebookName: string | null;
  preview: string;
  wordCount: number;
  charCount: number;
  isEmpty: boolean;
  deletedVia: 'user' | 'agent' | string;
  deletedAt: number;
  expiresAt: number;
}

/**
 * Server-built preview of the exact target a pending write approval will act
 * on. Shown on the approval card so the user never approves a bare id.
 */
export interface ApprovalPreview {
  kind: 'note' | 'calendar_event' | 'unknown';
  action: string;
  targetId: string;
  title: string;
  displayTitle?: string;
  untitled?: boolean;
  isEmpty?: boolean;
  preview?: string;
  wordCount?: number;
  charCount?: number;
  folder?: string;
  updatedAt?: number;
  flags?: string[];
  revision?: string;
  summary?: string;
  changes?: string[];
  replacementPreview?: string;
  replacementWordCount?: number;
  missing?: boolean;
  blockedReason?: string;
}

export interface ParsedTask {
  lineIndex: number;
  done: boolean;
  text: string;
  owner: string | null;
  due: string | null;
}

export interface AiModelOption {
  id: string;
  /** Friendly label for this model (falls back to the id). */
  displayName?: string;
  /** Data URL logo for this model (resolved from the logo library for display). */
  logo?: string;
  /** Reference to a reusable entry in the shared model logo library. */
  logoId?: string;
  /** When true, hidden from the workspace model selector and rejected for client requests. */
  disabled?: boolean;
}

/** Reusable, deduplicated model logo stored once in the admin logo library. */
export interface AiModelLogo {
  id: string;
  name: string;
  /** Data URL (raster image only). */
  logo: string;
  createdAt?: number;
}

export interface AiConfig {
  provider: 'custom' | 'local';
  endpointUrl: string;
  model: string;
  /** Friendly label shown to users instead of the raw model id (optional). */
  modelDisplayName?: string;
  /** Optional data URL for a model/provider logo shown in the chat input. */
  modelLogo?: string;
  /** Selectable models for this provider, each with optional display name + logo. */
  models?: AiModelOption[];
  /** Shared logo library (admin responses only; omitted for regular workspace clients). */
  logoLibrary?: AiModelLogo[];
  apiKey: string;
  apiKeys?: string[];
  apiKeyStrategy?: 'failover' | 'sticky' | 'round_robin' | 'random' | 'least_used';
  temperature: number;
  tone: 'concise' | 'executive' | 'detailed';
  systemPrompt: string;
  activeProfileId?: string | null;
  /** True when an endpoint is stored server-side (endpointUrl may be masked). */
  endpointConfigured?: boolean;
  hasApiKey?: boolean;
  apiKeyHint?: string | null;
  backupKeyCount?: number;
  backupKeyHints?: string[];
}

export interface AiProviderProfile {
  id: string;
  name: string;
  provider: 'custom' | 'local';
  endpointUrl: string;
  model: string;
  /** Friendly label shown to users instead of the raw model id (optional). */
  modelDisplayName?: string;
  /** Optional data URL for this provider profile's logo. */
  modelLogo?: string;
  /** Selectable models for this profile. */
  models?: AiModelOption[];
  apiKey: string;
  apiKeys: string[];
  apiKeyStrategy?: 'failover' | 'sticky' | 'round_robin' | 'random' | 'least_used';
  temperature: number;
  tone: 'concise' | 'executive' | 'detailed';
  systemPrompt: string;
  updatedAt: number;
  endpointConfigured?: boolean;
  hasApiKey?: boolean;
  apiKeyHint?: string | null;
  backupKeyCount?: number;
  backupKeyHints?: string[];
}

export const EMPTY_AI_CONFIG: AiConfig = {
  provider: 'local',
  endpointUrl: 'http://localhost:11434/v1/chat/completions',
  model: 'llama3.2',
  modelDisplayName: '',
  modelLogo: '',
  models: [],
  apiKey: '',
  apiKeys: [],
  temperature: 0.3,
  tone: 'concise',
  systemPrompt:
    'You are Folio, a grounded personal knowledge assistant. Answer directly using only the provided notes and cite sources inline with [1], [2].',
};

export interface AiRecipe {
  id: string;
  name: string;
  prompt: string;
}

export interface AiCitation {
  num: number;
  /** Note id for note sources; empty string for web sources. */
  noteId: string;
  title: string;
  snippet: string;
  /** Set for web sources: the page URL the citation links to. */
  url?: string;
}

export interface AgentToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  output?: string;
  durationMs?: number;
  error?: boolean;
  status?: 'running' | 'complete' | 'error' | 'pending_approval';
  /** Server-side approval id for write tools awaiting user confirmation. */
  approvalId?: string;
  /** Epoch ms after which a pending approval can no longer be executed. */
  approvalExpiresAt?: number;
  /** Approval outcome for pending/decided write calls. */
  approvalStatus?: 'pending' | 'approved' | 'rejected' | 'expired';
  /** Server-built preview of the exact target the approval will change. */
  approvalPreview?: ApprovalPreview | null;
  /** Transient server notice shown on the approval card (e.g. stale re-review). */
  approvalNotice?: string | null;
  /** Chat message id that owns this tool call (used when approving later). */
  messageId?: string;
}

export interface AiChatMessage {
  role: 'user' | 'assistant';
  text: string;
  citations?: AiCitation[];
  insertable?: string | null;
  error?: boolean;
  streaming?: boolean;
  toolCalls?: AgentToolCall[];
  thinking?: string;
  /** File attachments uploaded with this message (user messages). */
  attachments?: ChatAttachmentMeta[];
}

/** Which scope an AI chat thread belongs to. */
export type AiThreadKind = 'workspace' | 'unfiled' | 'notebook';

/** What the assistant may use as context for a chat turn. */
export type AiScope = 'note' | 'notebook' | 'meetings' | 'all';

/** A conversation attached to a scope (metadata only; messages load on demand). */
export interface AiThreadMeta {
  id: string;
  kind: AiThreadKind;
  /**
   * Notebook this chat belongs to. Null for the workspace and Unfiled threads,
   * and for a notebook thread whose notebook has been deleted (archived).
   */
  notebookId: string | null;
  /** Last known notebook name ("All notebooks" / "Unfiled" for the fixed threads). */
  title: string;
  createdAt: number;
  updatedAt: number;
  messageCount: number;
}

/** A loaded conversation: its messages plus its compaction ("session memory") state. */
export interface AiThreadState {
  loaded: boolean;
  messages: AiChatMessage[];
  summary: string;
  compactedCount: number;
}

export interface EnhanceBlock {
  id: string;
  kind: 'user' | 'ai';
  text: string;
  accepted?: boolean;
  dismissed?: boolean;
  /** How accepting this draft should apply it (default: append). */
  applyMode?: 'append' | 'replace';
}

export interface ActionProposal {
  id: string;
  noteId: string;
  target: string;
  title: string;
  payload: string;
  status: 'pending' | 'approved' | 'dismissed';
  createdAt?: number;
}

export interface Flashcard {
  id: string;
  noteId: string | null;
  /** Source note title when the card is linked to an active note. */
  noteTitle?: string;
  front: string;
  back: string;
  easeFactor: number;
  intervalDays: number;
  nextReviewAt: number;
  createdAt: number;
}
