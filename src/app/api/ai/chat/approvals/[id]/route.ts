import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireUser } from '@/lib/auth';
import { apiError, assertSameOrigin, HttpError, parseUuidParam, readJson } from '@/lib/api';
import { enforceRateLimitAsync, enforceRateLimitKeyAsync } from '@/lib/rateLimit';
import { executeAgentTool } from '@/lib/ai/agentTools';
import {
  claimApproval,
  extractConfirmationText,
  getApprovalForUser,
  markApprovalExpired,
  recordApprovalResult,
  updateApprovalPreview,
  updateMessageToolCall,
} from '@/lib/ai/agentApprovals';
import {
  buildApprovalPreview,
  previewIsActionable,
} from '@/lib/ai/approvalPreview';
import type { ApprovalPreview } from '@/lib/types';
import { publishWorkspaceEvent } from '@/lib/realtime';
import { ensureDatabaseReady } from '@/lib/db';
import { requireServiceUser } from '@/lib/serviceGuards';

export const dynamic = 'force-dynamic';

const decisionSchema = z.object({
  decision: z.enum(['approve', 'reject']),
});

/**
 * Decide a pending agent write-tool approval.
 *
 * - approve: executes the exact stored tool call once, records the result in the
 *   chat message, and returns it.
 * - reject: marks the call rejected without executing anything.
 *
 * The claim is atomic (`pending` -> `approved`/`rejected` with a TTL check), so
 * a double-click or concurrent request cannot run a destructive action twice.
 */
export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    assertSameOrigin(req);
    const user = await requireServiceUser('ai');
    await Promise.all([
      enforceRateLimitAsync(req, 'agent-tool-approval', { max: 120, windowMs: 60_000 }),
      enforceRateLimitKeyAsync(`agent-tool-approval:user:${user.id}`, {
        max: 120,
        windowMs: 60_000,
      }),
    ]);
    const { id } = await context.params;
    const approvalId = parseUuidParam(id, 'id');
    const { decision } = await readJson(req, decisionSchema);

    await ensureDatabaseReady();
    const approval = await getApprovalForUser(user.id, approvalId);
    if (!approval) {
      throw new HttpError(404, 'Approval request not found.');
    }
    if (approval.status !== 'pending') {
      return NextResponse.json(
        { error: `This action was already ${approval.status}.`, status: approval.status },
        { status: 409 }
      );
    }
    if (approval.expiresAt <= Date.now()) {
      await markApprovalExpired(user.id, approvalId);
      return NextResponse.json(
        { error: 'This approval request has expired.', status: 'expired' },
        { status: 410 }
      );
    }

    if (decision === 'reject') {
      const claimed = await claimApproval(user.id, approvalId, 'rejected');
      if (!claimed) {
        return NextResponse.json(
          { error: 'This action was already decided.', status: 'rejected' },
          { status: 409 }
        );
      }
      const rejectedOutput = JSON.stringify({
        rejected: true,
        message: 'The user rejected this action. It was not executed.',
      });
      await Promise.all([
        recordApprovalResult(user.id, approvalId, { output: rejectedOutput, error: true }),
        updateMessageToolCall(
          user.id,
          approval.messageId,
          approval.toolCallId,
          {
            status: 'error',
            error: true,
            approvalStatus: 'rejected',
            approvalNotice: null,
            output: rejectedOutput,
          },
          'Action rejected by the user.'
        ),
      ]);
      publishWorkspaceEvent(user.id, { resource: 'workspace' });
      return NextResponse.json({
        status: 'rejected',
        approvalId,
        toolCallId: approval.toolCallId,
        name: approval.toolName,
        output: rejectedOutput,
        error: true,
      });
    }

    // Approve: re-resolve the target before claiming. If it disappeared or the
    // action is no longer possible, expire the approval. If it changed since
    // the proposal, refresh the preview and require a fresh confirmation.
    let freshPreview: ApprovalPreview | null = approval.preview;
    try {
      freshPreview = await buildApprovalPreview(approval.toolName, approval.arguments, {
        userId: user.id,
        user,
      });
    } catch (err) {
      console.warn(
        '[approvals] failed to refresh preview:',
        err instanceof Error ? err.message : err
      );
      freshPreview = approval.preview;
    }

    if (freshPreview && !previewIsActionable(freshPreview)) {
      await markApprovalExpired(user.id, approvalId);
      const expiredOutput = JSON.stringify({
        error: freshPreview.blockedReason || 'The target of this action no longer exists.',
        error_code: 'target_unavailable',
        preview: freshPreview,
      });
      await recordApprovalResult(user.id, approvalId, { output: expiredOutput, error: true });
      await updateMessageToolCall(
        user.id,
        approval.messageId,
        approval.toolCallId,
        {
          status: 'error',
          error: true,
          approvalStatus: 'expired',
          approvalNotice: freshPreview.blockedReason || 'The target of this action no longer exists.',
          approvalPreview: freshPreview,
          output: expiredOutput,
        },
        'Action expired: the target is no longer available.'
      );
      publishWorkspaceEvent(user.id, { resource: 'workspace' });
      return NextResponse.json(
        {
          error: freshPreview.blockedReason || 'The target of this action no longer exists.',
          status: 'expired',
          preview: freshPreview,
        },
        { status: 410 }
      );
    }

    const storedRevision = approval.preview?.revision ?? null;
    const freshRevision = freshPreview?.revision ?? null;
    const changed =
      Boolean(storedRevision) && Boolean(freshRevision) && storedRevision !== freshRevision;
    if (changed) {
      // Keep the user's confirmation (confirmNonEmpty) but bind it to the
      // revision they are now being asked to re-review, so the next approve
      // passes the guard's revision check.
      const nextArgs = { ...approval.arguments };
      if (approval.toolName === 'delete_note' && freshPreview?.revision) {
        nextArgs.expectedRevision = freshPreview.revision;
      }
      await updateApprovalPreview(user.id, approvalId, freshPreview, nextArgs);
      const staleNotice =
        'The note changed since this action was proposed. Review the updated preview and approve again.';
      await updateMessageToolCall(user.id, approval.messageId, approval.toolCallId, {
        approvalPreview: freshPreview,
        approvalNotice: staleNotice,
        ...(approval.toolName === 'delete_note' && freshPreview?.revision
          ? { arguments: nextArgs }
          : {}),
      });
      publishWorkspaceEvent(user.id, { resource: 'workspace' });
      return NextResponse.json(
        {
          error: staleNotice,
          status: 'stale',
          preview: freshPreview,
        },
        { status: 409 }
      );
    }

    // Approve: claim atomically before executing so the action runs at most once.
    const claimed = await claimApproval(user.id, approvalId, 'approved');
    if (!claimed) {
      return NextResponse.json(
        { error: 'This action was already decided or has expired.', status: 'conflict' },
        { status: 409 }
      );
    }

    // Execute the exact stored arguments (now including the re-reviewed revision).
    const execution = await executeAgentTool(approval.toolName, approval.arguments, {
      userId: user.id,
      user,
    });
    const output = typeof execution?.output === 'string' ? execution.output : '';
    const isError = Boolean(execution?.error);

    await Promise.all([
      recordApprovalResult(user.id, approvalId, { output, error: isError }),
      updateMessageToolCall(
        user.id,
        approval.messageId,
        approval.toolCallId,
        {
          status: isError ? 'error' : 'complete',
          error: isError,
          approvalStatus: 'approved',
          approvalNotice: null,
          output,
        },
        isError ? undefined : extractConfirmationText(output)
      ),
    ]);
    publishWorkspaceEvent(user.id, { resource: 'workspace' });

    return NextResponse.json({
      status: 'approved',
      approvalId,
      toolCallId: approval.toolCallId,
      name: approval.toolName,
      output,
      error: isError,
      ...(execution?.uiAction ? { uiAction: execution.uiAction } : {}),
    });
  } catch (err) {
    return apiError(err);
  }
}
