import type { ApprovalPreview, AuthUser } from '@/lib/types';
import type { ChatContentPart } from '@/lib/ai/contentParts';

/**
 * Shared contracts for the agentic chat pipeline.
 * Kept dependency-free so provider, tool registry, route and UI can be built
 * in parallel without circular imports.
 */

export const AGENT_MAX_TOOL_ROUNDS = 10;
export const AGENT_MAX_TOOL_RESULT_CHARS = 32_000;
/** get_note may return a full note body so the model can edit it accurately. */
export const AGENT_MAX_NOTE_TOOL_RESULT_CHARS = 240_000;
export const AGENT_MAX_OUTPUT_TOKENS = 8192;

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
  status?: 'running' | 'complete' | 'error' | 'pending_approval';
  /** Server-side approval id for write tools awaiting user confirmation. */
  approvalId?: string;
  approvalExpiresAt?: number;
  approvalStatus?: 'pending' | 'approved' | 'rejected' | 'expired';
  /** Server-built preview of the exact target this approval will change. */
  approvalPreview?: ApprovalPreview | null;
  /** Transient server notice shown on the approval card (e.g. stale re-review). */
  approvalNotice?: string | null;
}

/**
 * The notebook a chat is scoped to. `id: null` means Unfiled (notes that belong
 * to no notebook). Tools default to it instead of the whole workspace.
 */
export interface AgentNotebookScope {
  id: string | null;
  name: string;
}

export interface AgentToolContext {
  userId: string;
  user: AuthUser;
  /** Current notebook when the chat runs inside one (or Unfiled); absent for the workspace chat. */
  notebook?: AgentNotebookScope | null;
  /**
   * Called by web tools with each result/page they surface so the chat route
   * can turn cited web sources into clickable citations. Returns the citation
   * number assigned to each source (deduplicated by URL), which the tool echoes
   * back to the model so it can cite `[n]`. Absent outside a chat (e.g. tests).
   */
  registerWebSources?: (sources: AgentWebSource[]) => number[];
  /**
   * Resolved web search settings for this run. The route resolves them once
   * (Admin Console key, SERPER_API_KEY fallback) and passes them in; tests may
   * inject a mock endpoint here.
   */
  webSearch?: AgentWebSearchSettings | null;
}

export interface AgentWebSearchSettings {
  apiKey: string;
  /** Backup Serper keys tried in order after the primary when a key fails. */
  apiKeys?: string[];
  /** Override the Serper endpoint (tests use a local mock server). */
  endpointUrl?: string;
  /** Allow a loopback endpoint (mock server). */
  allowLocalEndpoint?: boolean;
}

/** A web page the assistant surfaced (search hit or fetched page). */
export interface AgentWebSource {
  title: string;
  url: string;
  snippet: string;
  /** Where the source came from. */
  via: 'search' | 'page';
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
  | {
      /** Write tool needs explicit user confirmation before it executes. */
      type: 'tool_approval_required';
      id: string;
      name: string;
      arguments: Record<string, unknown>;
      approvalId: string;
      expiresAt: number;
      preview?: ApprovalPreview | null;
    }
  | {
      /** Outcome of a previously pending approval (after the user approved/rejected). */
      type: 'tool_approval_resolved';
      id: string;
      name: string;
      approvalId: string;
      approved: boolean;
      output?: string;
      error?: boolean;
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
