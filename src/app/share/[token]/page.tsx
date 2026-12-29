import Link from 'next/link';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { FileText, ArrowLeft } from 'lucide-react';
import {
  remarkLineBreaks,
  remarkShareAttachments,
  remarkWikiLinks,
} from '@/lib/shareMarkdown';
import { remarkNoteImages } from '@/lib/remarkNoteImages';

export const dynamic = 'force-dynamic';

export default async function SharedNotePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  await ensureDatabaseReady();
  const res = await getPool().query<{
    title: string;
    note_type: string;
    content_md: string;
    tags: string[] | null;
    updated_at: Date;
    is_private: boolean;
    share_expires_at: Date | string | null;
    owner_sharing_revoked: boolean;
    owner_disabled: boolean;
  }>(
    `SELECT n.title, n.note_type, n.content_md, n.tags, n.updated_at, n.is_private, n.share_expires_at,
            COALESCE(('sharing' = ANY(u.disabled_services)), false) AS owner_sharing_revoked,
            (u.disabled_at IS NOT NULL) AS owner_disabled
     FROM notes n
     LEFT JOIN users u ON u.id = n.user_id
     WHERE n.share_token = $1 AND n.is_archived = false
     LIMIT 1`,
    [token]
  );

  const note = res.rows[0];
  const expiresAtMs =
    note?.share_expires_at != null ? new Date(note.share_expires_at).getTime() : null;
  const hasExpiry = expiresAtMs !== null;
  const isExpired = hasExpiry && (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now());
  if (!note || note.is_private || isExpired || note.owner_sharing_revoked || note.owner_disabled) {
    return (
      <div className="h-full overflow-y-auto bg-paper-50 text-ink-900 flex items-center justify-center px-4">
        <div className="max-w-md w-full r-panel bg-white border border-paper-200 p-6 text-center space-y-3 shadow-sm">
          <FileText className="w-8 h-8 mx-auto text-ink-400" />
          <h1 className="text-base font-semibold">Shared Note Unavailable</h1>
          <p className="text-xs text-ink-500">
            This share link has been revoked or the note is private.
          </p>
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 h-8 px-3 r-control bg-ink-900 text-paper-50 text-xs font-medium"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Open Folio</span>
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full overflow-y-auto bg-paper-50 text-ink-900 py-10 px-4">
      <article className="max-w-3xl mx-auto r-panel bg-white border border-paper-200 shadow-sm overflow-hidden">
        <div className="px-6 py-4 border-b border-paper-200 flex items-center justify-between bg-paper-50/70">
          <div className="flex items-center gap-2 text-xs text-ink-500">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/logo-light.png"
              alt=""
              aria-hidden="true"
              className="w-5 h-5 object-contain"
            />
            <span className="r-tag px-2 py-0.5 bg-paper-200 text-ink-700 font-medium">
              {note.note_type}
            </span>
            <span>Shared from Folio</span>
            <span>&middot;</span>
            <span>Updated {new Date(note.updated_at).toLocaleDateString()}</span>
          </div>
          <Link
            href="/"
            className="text-xs font-medium text-accent-600 hover:underline"
          >
            Open Folio
          </Link>
        </div>

        <div className="p-6 sm:p-10 space-y-4">
          <h1 className="text-2xl font-semibold tracking-tight text-ink-950">
            {note.title || 'Untitled Note'}
          </h1>

          {note.tags && note.tags.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {note.tags.map((t) => (
                <span
                  key={t}
                  className="r-tag px-2 py-0.5 text-[11px] bg-paper-100 text-ink-600 border border-paper-200"
                >
                  #{t}
                </span>
              ))}
            </div>
          )}

          <div className="markdown-body text-sm leading-7 text-ink-800 pt-2">
            {note.content_md?.trim() ? (
              <Markdown
                remarkPlugins={[
                  remarkGfm,
                  remarkNoteImages,
                  remarkLineBreaks,
                  remarkWikiLinks,
                  [remarkShareAttachments, { shareToken: token }],
                ]}
                components={{
                  a: ({ href, children }) => {
                    const external = typeof href === 'string' && /^https?:\/\//i.test(href);
                    return (
                      <a
                        href={href}
                        target={external ? '_blank' : undefined}
                        rel={external ? 'noopener noreferrer nofollow' : undefined}
                      >
                        {children}
                      </a>
                    );
                  },
                  img: ({ src, alt, title, style, ...rest }) => (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={typeof src === 'string' ? src : ''}
                      alt={alt || 'Attachment'}
                      title={typeof title === 'string' ? title : undefined}
                      style={style}
                      data-align={(rest as Record<string, unknown>)['data-align']}
                    />
                  ),
                  table: ({ children }) => (
                    <div className="overflow-x-auto">
                      <table>{children}</table>
                    </div>
                  ),
                }}
              >
                {note.content_md}
              </Markdown>
            ) : (
              <p className="text-ink-400">This note is empty.</p>
            )}
          </div>
        </div>
      </article>
    </div>
  );
}
