import { ensureDatabaseReady, getPool } from '@/lib/db';
import { WRITE_TOOL_NAMES } from '@/lib/ai/agentTools';
import type { ApprovalPreview } from '@/lib/types';

/**
 * Tool approval policy + persistence for agentic chat writes.
 *
 * The model can propose destructive or overwriting tool calls (delete a note,
 * rewrite a note, edit/delete a calendar event). Those are never executed as
 * soon as the model asks: a pending approval row is stored server-side and the
 * user must explicitly approve it. The approved call is executed with the exact
 * arguments that were stored at proposal time, so a compromised or confused
 * model cannot swap the action after the user clicks Approve.
 *
 * Mode is controlled by FOLIO_AGENT_WRITE_APPROVAL:
 * - "destructive" (default): delete/overwrite/update tools require approval
 * - "all": every write tool requires approval
 * - "off": no approval gate (not recommended)
 */

export type ApprovalMode = 'destructive' | 'all' | 'off';

export const APPROVAL_REQUIRED_TOOLS: ReadonlySet<string> = new Set([
  'delete_note',
  'replace_note_content',
  'update_note',
  'delete_calendar_event',
  'update_calendar_event',
]);

export function getApprovalMode(env: NodeJS.ProcessEnv = process.env): ApprovalMode {
  const raw = String(env.FOLIO_AGENT_WRITE_APPROVAL ?? '').trim().toLowerCase();
  if (raw === 'off' || raw === 'none' || raw === 'false' || raw === '0') return 'off';
  if (raw === 'destructive') return 'destructive';
  if (raw === 'all' || raw === 'every' || raw === 'writes') return 'all';
  // Secure default (F-10): require explicit approval for all write tools so
  // prompt-injected text cannot silently persist notes, flashcards, or events.
  return 'all';
}

/** Whether a tool call must be explicitly approved before execution. */
export function toolRequiresApproval(
  name: string,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  const mode = getApprovalMode(env);
  if (mode === 'off') return false;
  if (mode === 'all') return WRITE_TOOL_NAMES.has(name);
  return APPROVAL_REQUIRED_TOOLS.has(name);
}

/** Normalize a URL for comparison against turn-trusted web sources. */
export function normalizeTrustedUrl(raw: string): string | null {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    u.hash = '';
    return u.toString();
  } catch {
    return null;
  }
}

/** Extract explicit http(s) URLs written by the user in their prompt. */
export function extractUrlsFromText(text: string): string[] {
  if (!text) return [];
  const matches = text.match(/https?:\/\/[^\s<>"'`)\]]+/gi) || [];
  const out: string[] = [];
  for (const raw of matches) {
    const cleaned = raw.replace(/[.,;:!?]+$/, '');
    const normalized = normalizeTrustedUrl(cleaned);
    if (normalized) out.push(normalized);
  }
  return out;
}

const MAX_UNAPPROVED_FETCH_URL_LEN = 1024;

/**
 * Prompt-injection exfiltration guard for `fetch_web_page` (F-10):
 * A page fetch requires explicit user approval unless the exact URL was either
 * typed by the user in this turn or returned by `web_search` in this turn, and
 * does not exceed a safe URL length.
 */
export function fetchUrlRequiresApproval(
  rawUrl: unknown,
  trustedUrls: ReadonlySet<string>,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  if (getApprovalMode(env) === 'off') return false;
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  if (rawUrl.length > MAX_UNAPPROVED_FETCH_URL_LEN) return true;
  const normalized = normalizeTrustedUrl(rawUrl);
  if (!normalized) return false;
  return !trustedUrls.has(normalized);
}

/** Default lifetime of a pending approval before it can no longer be executed. */
export const APPROVAL_TTL_MS = 15 * 60 * 1000;

export interface PendingApproval {
  approvalId: string;
  expiresAt: number;
  preview?: ApprovalPreview | null;
}

export async function createPendingApproval(input: {
  userId: string;
  toolCallId: string;
  toolName: string;
  args: Record<string, unknown>;
  preview?: ApprovalPreview | null;
  ttlMs?: number;
}): Promise<PendingApproval> {
  await ensureDatabaseReady();
  const ttlMs = Math.max(30_000, input.ttlMs ?? APPROVAL_TTL_MS);
  const expiresAt = new Date(Date.now() + ttlMs);
  const res = await getPool().query<{ id: string; expires_at: Date | string }>(
    `INSERT INTO agent_tool_approvals (user_id, tool_call_id, tool_name, arguments, preview, expires_at)
     VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6)
     RETURNING id, expires_at`,
    [
      input.userId,
      input.toolCallId,
      input.toolName,
      JSON.stringify(input.args ?? {}),
      input.preview ? JSON.stringify(input.preview) : null,
      expiresAt,
    ]
  );
  const row = res.rows[0];
  return {
    approvalId: row.id,
    expiresAt: new Date(row.expires_at).getTime(),
    ...(input.preview !== undefined ? { preview: input.preview } : {}),
  };
}

/** Link the approvals created during a run to the persisted assistant message. */
export async function linkApprovalsToMessage(
  userId: string,
  approvalIds: string[],
  messageId: string | null
): Promise<void> {
  if (!messageId || approvalIds.length === 0) return;
  try {
    await getPool().query(
      `UPDATE agent_tool_approvals
       SET message_id = $3
       WHERE user_id = $1 AND id = ANY($2::uuid[])`,
      [userId, approvalIds, messageId]
    );
  } catch (err) {
    console.warn(
      '[agentApprovals] failed to link approvals to message:',
      err instanceof Error ? err.message : err
    );
  }
}

export interface ApprovalRecord {
  id: string;
  userId: string;
  messageId: string | null;
  toolCallId: string;
  toolName: string;
  arguments: Record<string, unknown>;
  preview: ApprovalPreview | null;
  status: 'pending' | 'approved' | 'rejected' | 'expired';
  resultOutput: string | null;
  resultError: boolean;
  expiresAt: number;
}

interface ApprovalRow {
  id: string;
  user_id: string;
  message_id: string | null;
  tool_call_id: string;
  tool_name: string;
  arguments: Record<string, unknown> | null;
  preview: ApprovalPreview | null;
  status: 'pending' | 'approved' | 'rejected' | 'expired';
  result_output: string | null;
  result_error: boolean;
  expires_at: Date | string;
}

function mapApproval(row: ApprovalRow): ApprovalRecord {
  return {
    id: row.id,
    userId: row.user_id,
    messageId: row.message_id,
    toolCallId: row.tool_call_id,
    toolName: row.tool_name,
    arguments:
      row.arguments && typeof row.arguments === 'object' && !Array.isArray(row.arguments)
        ? row.arguments
        : {},
    preview:
      row.preview && typeof row.preview === 'object' && !Array.isArray(row.preview)
        ? (row.preview as ApprovalPreview)
        : null,
    status: row.status,
    resultOutput: row.result_output,
    resultError: Boolean(row.result_error),
    expiresAt: new Date(row.expires_at).getTime(),
  };
}

export async function getApprovalForUser(
  userId: string,
  approvalId: string
): Promise<ApprovalRecord | null> {
  await ensureDatabaseReady();
  const res = await getPool().query<ApprovalRow>(
    `SELECT id, user_id, message_id, tool_call_id, tool_name, arguments, preview, status,
            result_output, result_error, expires_at
     FROM agent_tool_approvals
     WHERE id = $1 AND user_id = $2
     LIMIT 1`,
    [approvalId, userId]
  );
  return res.rows[0] ? mapApproval(res.rows[0]) : null;
}

/** Replace the stored preview (and optionally arguments) of a still-pending approval. */
export async function updateApprovalPreview(
  userId: string,
  approvalId: string,
  preview: ApprovalPreview | null,
  nextArgs?: Record<string, unknown>
): Promise<void> {
  if (nextArgs) {
    await getPool().query(
      `UPDATE agent_tool_approvals
       SET preview = $3::jsonb, arguments = $4::jsonb
       WHERE id = $1 AND user_id = $2 AND status = 'pending'`,
      [approvalId, userId, preview ? JSON.stringify(preview) : null, JSON.stringify(nextArgs)]
    );
    return;
  }
  await getPool().query(
    `UPDATE agent_tool_approvals
     SET preview = $3::jsonb
     WHERE id = $1 AND user_id = $2 AND status = 'pending'`,
    [approvalId, userId, preview ? JSON.stringify(preview) : null]
  );
}

/** Atomically mark a pending approval as expired. */
export async function markApprovalExpired(userId: string, approvalId: string): Promise<void> {
  await getPool().query(
    `UPDATE agent_tool_approvals
     SET status = 'expired', decided_at = now()
     WHERE id = $1 AND user_id = $2 AND status = 'pending'`,
    [approvalId, userId]
  );
}

/**
 * Atomically claim a pending approval for execution. Returns false when the
 * approval was already decided, expired, or does not belong to the user.
 */
export async function claimApproval(
  userId: string,
  approvalId: string,
  nextStatus: 'approved' | 'rejected'
): Promise<boolean> {
  const res = await getPool().query<{ id: string }>(
    `UPDATE agent_tool_approvals
     SET status = $3, decided_at = now()
     WHERE id = $1 AND user_id = $2 AND status = 'pending' AND expires_at > now()
     RETURNING id`,
    [approvalId, userId, nextStatus]
  );
  return Boolean(res.rows[0]);
}

export async function recordApprovalResult(
  userId: string,
  approvalId: string,
  result: { output: string; error: boolean }
): Promise<void> {
  await getPool().query(
    `UPDATE agent_tool_approvals
     SET result_output = $3, result_error = $4
     WHERE id = $1 AND user_id = $2`,
    [approvalId, userId, result.output, result.error]
  );
}

/**
 * Patch one entry in a persisted assistant message's `tool_calls` JSONB array
 * and optionally fill an empty message body with a short confirmation.
 */
export async function updateMessageToolCall(
  userId: string,
  messageId: string | null,
  toolCallId: string,
  patch: Record<string, unknown>,
  confirmationText?: string
): Promise<void> {
  if (!messageId) return;
  try {
    await getPool().query(
      `UPDATE ai_chat_messages
       SET tool_calls = COALESCE((
             SELECT jsonb_agg(
               CASE WHEN elem->>'id' = $3 THEN elem || $4::jsonb ELSE elem END
             )
             FROM jsonb_array_elements(tool_calls) AS elem
           ), '[]'::jsonb),
           content = CASE
             WHEN $5::text IS NOT NULL AND btrim(content) = '' THEN $5::text
             ELSE content
           END
       WHERE id = $2 AND user_id = $1`,
      [userId, messageId, toolCallId, JSON.stringify(patch), confirmationText ?? null]
    );
  } catch (err) {
    console.warn(
      '[agentApprovals] failed to update message tool call:',
      err instanceof Error ? err.message : err
    );
  }
}

/** Extract a short human-readable confirmation message from a tool output JSON. */
export function extractConfirmationText(output: string): string {
  try {
    const parsed = JSON.parse(output) as { message?: unknown };
    if (typeof parsed.message === 'string' && parsed.message.trim()) {
      return parsed.message.trim();
    }
  } catch {
    // ignore malformed output
  }
  return 'Action completed.';
}
