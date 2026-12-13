export type NoteType = 'Note' | 'Meeting' | 'Spec' | 'Research' | 'Daily' | 'Web Clip';

export type WorkspaceView =
  | 'daily'
  | 'all'
  | 'pinned'
  | 'tasks'
  | 'transcripts'
  | 'graph'
  | 'archive'
  | `folder:${string}`;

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

export interface NoteSnapshot {
  id: string;
  reason: string;
  savedAt: number;
  title: string;
  content: string;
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
  hasTranscript: boolean;
  transcript: TranscriptSegment[];
  snapshots: NoteSnapshot[];
  createdAt: number;
  updatedAt: number;
  content: string;
}

export interface ParsedTask {
  lineIndex: number;
  done: boolean;
  text: string;
  owner: string | null;
  due: string | null;
}

export interface AiConfig {
  provider: 'custom' | 'local';
  endpointUrl: string;
  model: string;
  apiKey: string;
  temperature: number;
  tone: 'concise' | 'executive' | 'detailed';
  systemPrompt: string;
}

export const EMPTY_AI_CONFIG: AiConfig = {
  provider: 'local',
  endpointUrl: 'http://localhost:11434/v1/chat/completions',
  model: 'llama3.2',
  apiKey: '',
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

export interface AiChatMessage {
  role: 'user' | 'assistant';
  text: string;
  citations?: AiCitation[];
  insertable?: string | null;
  error?: boolean;
}

export interface EnhanceBlock {
  id: string;
  kind: 'user' | 'ai';
  text: string;
  accepted?: boolean;
  dismissed?: boolean;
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
