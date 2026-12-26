import type { AuthUser } from '@/lib/types';
import type { ChatContentPart } from '@/lib/ai/contentParts';

/**
 * Shared contracts for the agentic chat pipeline.
 * Kept dependency-free so provider, tool registry, route and UI can be built
 * in parallel without circular imports.
 */

export const AGENT_MAX_TOOL_ROUNDS = 10;
export const AGENT_MAX_TOOL_RESULT_CHARS = 8000;
/** get_note may return a full note body so the model can edit it accurately. */
export const AGENT_MAX_NOTE_TOOL_RESULT_CHARS = 160_000;
export const AGENT_MAX_OUTPUT_TOKENS = 4096;

export interface AgentToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface AgentToolCallRequest {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface AgentToolCallInfo {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  output?: string;
  durationMs?: number;
  error?: boolean;
  status?: 'running' | 'complete' | 'error';
}

export interface AgentToolContext {
  userId: string;
  user: AuthUser;
}

export interface AgentUiAction {
  type: string;
  [key: string]: unknown;
}

export interface AgentToolExecution {
  output: string;
  error: boolean;
  /** Optional client-side UI navigation requested by the tool (e.g. open a calendar event). */
  uiAction?: AgentUiAction;
}

export type AgentSseEvent =
  | { type: 'status' }
  | { type: 'delta'; text: string }
  | { type: 'thinking'; text: string }
  | { type: 'tool_call'; id: string; name: string; arguments: Record<string, unknown> }
  | {
      type: 'tool_result';
      id: string;
      name: string;
      output: string;
      durationMs: number;
      error: boolean;
    }
  | { type: 'ui_action'; action: AgentUiAction }
  | { type: 'done'; [key: string]: unknown }
  | { type: 'error'; error: string };

/** Chat message shaped for GPT-style tool calling. */
export interface OpenAiChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | ChatContentPart[] | null;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
}

export interface ToolCallDelta {
  index: number;
  id?: string;
  name?: string;
  argumentsDelta?: string;
}

export interface StreamChunk {
  textDelta?: string;
  toolCallDeltas?: ToolCallDelta[];
  finishReason?: string | null;
}

export interface ToolChatResponse {
  ok: boolean;
  status?: number;
  error?: string;
  content?: string;
  toolCalls?: AgentToolCallRequest[];
  finishReason?: string;
}

export interface ToolChatRequest {
  messages: OpenAiChatMessage[];
  tools?: AgentToolDefinition[];
  toolChoice?: 'auto' | 'none';
  temperature?: number;
  maxTokens?: number;
  stream?: boolean;
  signal?: AbortSignal;
}
