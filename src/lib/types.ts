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

export interface TranscriptSegment {
  speaker: string;
  time: string;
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
  provider: 'builtin' | 'custom' | 'local';
  endpointUrl: string;
  model: string;
  apiKey: string;
  temperature: number;
  tone: 'concise' | 'executive' | 'detailed';
  systemPrompt: string;
}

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
  notice?: string | null;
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
  target: string;
  title: string;
  payload: string;
  status: 'pending' | 'approved';
}
