import { getPool } from '@/lib/db';
import { getOwnedNote } from '@/lib/ownership';
import { loadNoteSafetySnapshot, evaluateDeleteGuard } from '@/lib/ai/noteMetrics';
import { noteContentStats, computeNoteRevision, displayNoteTitle } from '@/lib/noteContent';
import type { ApprovalPreview, AuthUser } from '@/lib/types';

/**
 * Server-built previews for gated agent write tools.
 *
 * Before a write approval is stored (and again when the user clicks Approve),
 * the target is resolved from the database so the approval card can show the
 * exact note/event being changed (title, preview, word count, flags, revision)
 * instead of a bare id. The same preview lets the decision route detect a
 * target that changed or disappeared after the proposal.
 */

export interface PreviewContext {
  userId: string;
  user: AuthUser;
}

export type PrepareApprovalResult =
  | { kind: 'skip' }
  | { kind: 'approval'; preview: ApprovalPreview | null };

function asString(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function isUuidString(v: unknown): v is string {
  return typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}

/** Which gated tools this module understands; others get an `unknown` preview. */
const KNOWN_GATED = new Set([
  'delete_note',
  'update_note',
  'replace_note_content',
  'update_calendar_event',
  'delete_calendar_event',
]);

/**
 * Resolve the target of a gated tool call into a human-readable preview.
 * Never throws for a missing/private target: it returns `missing` or
 * `blockedReason` so the caller can expire or refuse the action.
 */
export async function buildApprovalPreview(
  toolName: string,
  args: Record<string, unknown>,
  ctx: PreviewContext
): Promise<ApprovalPreview> {
  if (!KNOWN_GATED.has(toolName)) {
    if (toolName === 'fetch_web_page') {
      const url = asString(args.url).slice(0, 500);
      return {
        kind: 'unknown',
        action: toolName,
        targetId: '',
        title: url || 'External web page',
        displayTitle: url || 'External web page',
        summary: url
          ? `Fetch external URL: ${url}`
          : 'Fetch an external web page.',
      };
    }
    if (toolName === 'create_note') {
      const title = asString(args.title).trim() || 'Untitled note';
      const folder = asString(args.folder).trim() || undefined;
      const content = asString(args.content);
      return {
        kind: 'unknown',
        action: toolName,
        targetId: '',
        title,
        displayTitle: title,
        folder,
        preview: content.slice(0, 240),
        summary: `Create note "${title}"${folder ? ` in ${folder}` : ''}.`,
      };
    }
    if (toolName === 'append_to_note') {
      const noteId = asString(args.noteId);
      const content = asString(args.content);
      return {
        kind: 'unknown',
        action: toolName,
        targetId: noteId,
        title: 'Append to note',
        displayTitle: 'Append to note',
        preview: content.slice(0, 240),
        summary: `Append ${content.length} characters to note.`,
      };
    }
    if (toolName === 'add_flashcards') {
      const count = Array.isArray(args.cards) ? args.cards.length : 0;
      return {
        kind: 'unknown',
        action: toolName,
        targetId: asString(args.noteId),
        title: `Add ${count || ''} flashcards`.trim(),
        summary: `Add ${count || 'new'} study flashcards.`,
      };
    }
    if (toolName === 'create_calendar_event') {
      const title = asString(args.title).trim() || 'Calendar event';
      return {
        kind: 'unknown',
        action: toolName,
        targetId: '',
        title,
        displayTitle: title,
        summary: `Create calendar event "${title}".`,
      };
    }
    return {
      kind: 'unknown',
      action: toolName,
      targetId: '',
      title: toolName,
      summary: 'This action changes workspace data.',
    };
  }

  if (toolName === 'delete_note' || toolName === 'update_note' || toolName === 'replace_note_content') {
    const noteId = asString(args.noteId);
    if (!isUuidString(noteId)) {
      return {
        kind: 'note',
        action: toolName,
        targetId: noteId,
        title: 'Unknown note',
        displayTitle: 'Unknown note',
        missing: true,
        blockedReason: 'The note id is not a valid UUID.',
      };
    }
    let snapshot;
    try {
      snapshot = await loadNoteSafetySnapshot(getPool(), ctx.userId, noteId);
    } catch {
      return {
        kind: 'note',
        action: toolName,
        targetId: noteId,
        title: 'Note not found',
        displayTitle: 'Note not found',
        missing: true,
        blockedReason: 'This note no longer exists (it may have been deleted).',
      };
    }
    if (snapshot.note.is_private) {
      return {
        kind: 'note',
        action: toolName,
        targetId: noteId,
        title: snapshot.title,
        displayTitle: snapshot.displayTitle,
        untitled: snapshot.untitled,
        isEmpty: snapshot.stats.isEmpty,
        missing: false,
        blockedReason: 'This note is privacy-locked and cannot be changed by the AI.',
      };
    }

    const base: ApprovalPreview = {
      kind: 'note',
      action: toolName,
      targetId: noteId,
      title: snapshot.title,
      displayTitle: snapshot.displayTitle,
      untitled: snapshot.untitled,
      isEmpty: snapshot.stats.isEmpty,
      preview: snapshot.stats.preview,
      wordCount: snapshot.stats.wordCount,
      charCount: snapshot.stats.charCount,
      folder: snapshot.folder,
      updatedAt: snapshot.updatedAt,
      flags: snapshot.stats.flags,
      revision: snapshot.revision,
    };

    if (toolName === 'delete_note') {
      const guard = evaluateDeleteGuard(snapshot, {
        confirmNonEmpty: args.confirmNonEmpty === true,
        expectedRevision: asString(args.expectedRevision),
      });
      if (!guard.allowed) {
        // A confirmed delete whose revision moved is NOT blocked: the decision
        // route refreshes the preview/revision and asks the user to re-review.
        if (guard.code === 'revision_mismatch') {
          return {
            ...base,
            summary: `This note has content (${snapshot.stats.wordCount} word${snapshot.stats.wordCount === 1 ? '' : 's'}). It will be moved to Trash and can be restored for 30 days.`,
          };
        }
        return {
          ...base,
          blockedReason: guard.message,
          summary: snapshot.stats.isEmpty
            ? 'This note is empty.'
            : `This note is NOT empty (${snapshot.stats.wordCount} word${snapshot.stats.wordCount === 1 ? '' : 's'}).`,
        };
      }
      return {
        ...base,
        summary: snapshot.stats.isEmpty
          ? 'This note is empty. It will be moved to Trash.'
          : `This note has content (${snapshot.stats.wordCount} word${snapshot.stats.wordCount === 1 ? '' : 's'}). It will be moved to Trash and can be restored for 30 days.`,
      };
    }

    if (toolName === 'replace_note_content') {
      const nextContent = asString(args.content);
      const nextStats = noteContentStats({ title: snapshot.title, content: nextContent });
      const changes: string[] = ['Replace the entire note body'];
      if (nextContent.length !== snapshot.stats.charCount) {
        const delta = nextContent.length - snapshot.stats.charCount;
        changes.push(`${delta >= 0 ? '+' : ''}${delta} characters`);
      }
      return {
        ...base,
        changes,
        replacementPreview: nextStats.preview,
        replacementWordCount: nextStats.wordCount,
        summary: `Replace the full body (${snapshot.stats.wordCount} → ${nextStats.wordCount} words). A version snapshot is saved first.`,
      };
    }

    // update_note
    const changes: string[] = [];
    if (typeof args.title === 'string' && args.title.trim() && args.title.trim() !== snapshot.title) {
      changes.push(`Rename to "${args.title.trim()}"`);
    }
    if (Array.isArray(args.tags)) {
      changes.push(`Set tags to ${args.tags.length ? args.tags.map((t) => `#${String(t)}`).join(' ') : 'none'}`);
    }
    if (typeof args.folder === 'string') {
      changes.push(`Move to notebook "${args.folder.trim() || 'Unfiled'}"`);
    }
    if (typeof args.type === 'string') changes.push(`Change type to ${args.type}`);
    if (typeof args.pinned === 'boolean') changes.push(args.pinned ? 'Pin the note' : 'Unpin the note');
    if (typeof args.archived === 'boolean') changes.push(args.archived ? 'Archive the note' : 'Unarchive the note');
    let replacementPreview: string | undefined;
    let replacementWordCount: number | undefined;
    if (typeof args.find === 'string' && typeof args.replace === 'string') {
      const count = args.find
        ? snapshot.note.content_md.split(args.find).length - 1
        : 0;
      changes.push(
        `Replace ${count > 0 ? `${count} occurrence${count === 1 ? '' : 's'}` : 'text'} of "${args.find.slice(0, 60)}" with "${args.replace.slice(0, 60)}"`
      );
      const replaced = args.find
        ? snapshot.note.content_md.split(args.find).join(args.replace)
        : snapshot.note.content_md;
      const nextStats = noteContentStats({ title: snapshot.title, content: replaced });
      replacementPreview = nextStats.preview;
      replacementWordCount = nextStats.wordCount;
    }
    return {
      ...base,
      changes,
      replacementPreview,
      replacementWordCount,
      summary: changes.length > 0 ? changes.join('; ') : 'No changes specified.',
    };
  }

  // Calendar event tools
  const eventId = asString(args.eventId);
  if (!isUuidString(eventId)) {
    return {
      kind: 'calendar_event',
      action: toolName,
      targetId: eventId,
      title: 'Unknown event',
      displayTitle: 'Unknown event',
      missing: true,
      blockedReason: 'The event id is not a valid UUID.',
    };
  }
  const res = await getPool().query<{
    id: string;
    title: string;
    start_time: Date | string;
    end_time: Date | string | null;
    location: string | null;
    description: string | null;
    linked_note_id: string | null;
  }>(
    `SELECT id, title, start_time, end_time, location, description, linked_note_id
     FROM calendar_events WHERE id = $1 AND user_id = $2 LIMIT 1`,
    [eventId, ctx.userId]
  );
  const row = res.rows[0];
  if (!row) {
    return {
      kind: 'calendar_event',
      action: toolName,
      targetId: eventId,
      title: 'Event not found',
      displayTitle: 'Event not found',
      missing: true,
      blockedReason: 'This calendar event no longer exists.',
    };
  }
  const startMs = new Date(row.start_time).getTime();
  const endMs = row.end_time ? new Date(row.end_time).getTime() : null;
  const revision = computeNoteRevision({
    title: row.title,
    content: `${new Date(row.start_time).toISOString()}|${row.end_time ? new Date(row.end_time).toISOString() : ''}|${row.location || ''}|${row.description || ''}`,
    updatedAtMs: Number.isFinite(startMs) ? startMs : 0,
  });
  const startLabel = Number.isFinite(startMs) ? new Date(startMs).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) : 'Unknown time';
  const changes: string[] = [];
  if (toolName === 'update_calendar_event') {
    if (typeof args.title === 'string') changes.push(`Rename to "${args.title}"`);
    if (typeof args.startTime === 'string') changes.push(`Start: ${args.startTime}`);
    if (typeof args.endTime === 'string') changes.push(args.endTime ? `End: ${args.endTime}` : 'Clear end time');
    if (typeof args.location === 'string') changes.push(`Location: ${args.location || 'none'}`);
    if (typeof args.description === 'string') changes.push('Update description');
  }
  return {
    kind: 'calendar_event',
    action: toolName,
    targetId: eventId,
    title: row.title,
    displayTitle: row.title || 'Untitled event',
    preview: row.description || '',
    folder: row.location || undefined,
    updatedAt: startMs,
    revision,
    changes: changes.length > 0 ? changes : undefined,
    summary:
      toolName === 'delete_calendar_event'
        ? `Delete event "${row.title}" on ${startLabel}.`
        : changes.length > 0
        ? `${startLabel}: ${changes.join('; ')}`
        : `Event on ${startLabel}.`,
  };
}

/** Whether a preview identifies a target that can still be acted on. */
export function previewIsActionable(preview: ApprovalPreview | null | undefined): boolean {
  if (!preview) return true;
  if (preview.missing) return false;
  if (preview.blockedReason) return false;
  return true;
}

/**
 * Pre-approval check run by the chat route.
 *
 * - `skip`: the call must NOT become an approval — it should execute right
 *   away so the tool returns its guard error to the model (e.g. an unconfirmed
 *   non-empty delete, a missing/private note, or an update whose find text is
 *   absent). This prevents an approval card from ever being shown for an
 *   action that would fail or delete content the model never verified.
 * - `approval`: store a pending approval, with the preview when available.
 */
export async function prepareAgentApproval(
  toolName: string,
  args: Record<string, unknown>,
  ctx: PreviewContext
): Promise<PrepareApprovalResult> {
  let preview: ApprovalPreview | null = null;
  try {
    preview = await buildApprovalPreview(toolName, args, ctx);
  } catch (err) {
    console.warn(
      '[approvalPreview] failed to build preview:',
      err instanceof Error ? err.message : err
    );
    return { kind: 'approval', preview: null };
  }

  if (preview.kind === 'note') {
    // Missing, private, or (for delete) an unconfirmed non-empty note: let the
    // tool execute immediately so its guard returns the real error to the model.
    if (preview.missing || preview.blockedReason) return { kind: 'skip' };
    if (toolName === 'update_note' && typeof args.find === 'string') {
      // If the find text is not present, executing now returns a helpful error
      // instead of an approval that can never succeed.
      try {
        const note = await getOwnedNote(getPool(), ctx.userId, asString(args.noteId));
        if (!note.content_md.includes(args.find)) return { kind: 'skip' };
      } catch {
        return { kind: 'skip' };
      }
    }
  }

  if (preview.kind === 'calendar_event' && preview.missing) {
    return { kind: 'skip' };
  }

  return { kind: 'approval', preview };
}

/** Display helper shared by tests: the preview title or a safe fallback. */
export function previewTitle(preview: ApprovalPreview | null | undefined, fallback = 'this item'): string {
  if (!preview) return fallback;
  if (preview.displayTitle) return preview.displayTitle;
  if (preview.title) return preview.title;
  return displayNoteTitle(preview.title) || fallback;
}
