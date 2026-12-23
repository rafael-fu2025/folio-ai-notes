import type { ChatAttachmentMeta } from './chatAttachments';

export type NoteType = 'Note' | 'Meeting' | 'Spec' | 'Research' | 'Daily' | 'Web Clip' | 'Person' | 'Book' | 'Project';

export type WorkspaceView =
  | 'daily'
  | 'calendar'
  | 'database'
  | 'all'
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
  /** Data URL logo for this model. */
  logo?: string;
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
  apiKey: string;
  apiKeys?: string[];
  temperature: number;
  tone: 'concise' | 'executive' | 'detailed';
  systemPrompt: string;
  activeProfileId?: string | null;
  /** True when an endpoint is stored server-side (endpointUrl may be masked). */
  endpointConfigured?: boolean;
  hasApiKey?: boolean;
  apiKeyHint?: string | null;
  backupKeyCount?: number;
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
  temperature: number;
  tone: 'concise' | 'executive' | 'detailed';
  systemPrompt: string;
  updatedAt: number;
  endpointConfigured?: boolean;
  hasApiKey?: boolean;
  apiKeyHint?: string | null;
  backupKeyCount?: number;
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
  noteId: string;
  title: string;
  snippet: string;
}

export interface AgentToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  output?: string;
  durationMs?: number;
  error?: boolean;
  status?: 'running' | 'complete' | 'error';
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
  front: string;
  back: string;
  easeFactor: number;
  intervalDays: number;
  nextReviewAt: number;
  createdAt: number;
}
