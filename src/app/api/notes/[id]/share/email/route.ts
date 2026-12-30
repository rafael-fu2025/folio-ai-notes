import { NextResponse } from 'next/server';
import { HttpError, apiError, assertSameOrigin, parseUuidParam, readJson } from '@/lib/api';
import { requireUser } from '@/lib/auth';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { getOwnedNote } from '@/lib/ownership';
import { createOrReuseShareLink } from '@/lib/noteShare';
import { shareEmailSchema } from '@/lib/validation';
import { enforceRateLimitKeyAsync } from '@/lib/rateLimit';
import { getAppOrigin, isEmailConfigured } from '@/lib/email/config';
import { recordEmailDelivery } from '@/lib/email/logs';
import { EmailError, isPlausibleEmail, sendEmail } from '@/lib/email/transport';
import { markdownExcerpt, shareNoteEmail } from '@/lib/email/templates';
import { requireServiceUser } from '@/lib/serviceGuards';

export const dynamic = 'force-dynamic';

/**
 * POST /api/notes/[id]/share/email
 * Creates/reuses the note's public share link and emails it to a recipient.
 */
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireServiceUser('sharing');
    assertSameOrigin(req);
    const noteId = parseUuidParam((await context.params).id, 'id');
    await enforceRateLimitKeyAsync(`share-email:user:${user.id}`, {
      max: 10,
      windowMs: 60_000,
    });

    const body = await readJson(req, shareEmailSchema);
    if (!isPlausibleEmail(body.to)) {
      throw new HttpError(400, 'Enter a valid recipient email address.');
    }
    if (!isEmailConfigured()) {
      await recordEmailDelivery({
        category: 'note_share',
        status: 'skipped',
        recipient: body.to,
        subject: 'Shared note from Folio',
        errorCode: 'NOT_CONFIGURED',
        errorSummary: 'Email is not configured. Ask an admin to set it up.',
        actorUserId: user.id,
      });
      throw new HttpError(503, 'Email is not configured. Ask an admin to set it up.');
    }

    await ensureDatabaseReady();
    const pool = getPool();
    const note = await getOwnedNote(pool, user.id, noteId);

    const link = await createOrReuseShareLink({
      user,
      note: {
        id: noteId,
        is_private: note.is_private,
        share_token: note.share_token,
        share_expires_at: note.share_expires_at,
      },
      clientId: req.headers.get('x-folio-client-id'),
    });

    const origin = getAppOrigin(req);
    const shareUrl = `${origin}${link.sharePath}`;
    const rendered = shareNoteEmail({
      senderName: user.name || user.email,
      noteTitle: note.title || 'Untitled Note',
      excerpt: markdownExcerpt(note.content_md || ''),
      shareUrl,
      message: body.message,
      expiresAt: link.expiresAt,
      appUrl: origin,
    });

    try {
      await sendEmail({
        to: body.to,
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        attachments: rendered.attachments,
        replyTo: user.email || undefined,
        category: 'note_share',
        actorUserId: user.id,
      });
    } catch (mailErr) {
      const safeMessage =
        mailErr instanceof EmailError
          ? mailErr.safeMessage
          : 'Could not send the email. Check the SMTP settings and try again.';
      return NextResponse.json({ ok: false, error: safeMessage }, { status: 502 });
    }

    return NextResponse.json({
      ok: true,
      shareToken: link.shareToken,
      sharePath: link.sharePath,
      expiresAt: link.expiresAt ? link.expiresAt.toISOString() : null,
      sentTo: body.to,
    });
  } catch (err) {
    return apiError(err);
  }
}
