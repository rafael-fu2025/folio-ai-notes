import Link from 'next/link';
import { ensureDatabaseReady, getPool } from '@/lib/db';
import { FileText, ArrowLeft } from 'lucide-react';

export const dynamic = 'force-dynamic';

export default async function SharedNotePage({ params }: { params: { token: string } }) {
  await ensureDatabaseReady();
  const res = await getPool().query<{
    title: string;
    note_type: string;
    content_md: string;
    tags: string[] | null;
    updated_at: Date;
    is_private: boolean;
    share_expires_at: Date | string | null;
  }>(
    `SELECT title, note_type, content_md, tags, updated_at, is_private, share_expires_at
     FROM notes
     WHERE share_token = $1 AND is_archived = false
     LIMIT 1`,
    [params.token]
  );

  const note = res.rows[0];
  const expiresAtMs =
    note?.share_expires_at != null ? new Date(note.share_expires_at).getTime() : null;
  const hasExpiry = expiresAtMs !== null;
  const isExpired = hasExpiry && (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now());
  if (!note || note.is_private || isExpired) {
    return (
      <div className="min-h-screen bg-paper-50 text-ink-900 flex items-center justify-center px-4">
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

  const lines = (note.content_md || '').split('\n');

  return (
    <div className="min-h-screen bg-paper-50 text-ink-900 py-10 px-4">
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

          <div className="pt-2 space-y-2.5 text-sm leading-relaxed text-ink-800">
            {lines.map((line, i) => {
              if (!line.trim()) return <div key={i} className="h-2" />;
              if (line.startsWith('### ')) {
                return (
                  <h3 key={i} className="text-base font-semibold text-ink-950 pt-3">
                    {line.slice(4)}
                  </h3>
                );
              }
              if (line.startsWith('## ')) {
                return (
                  <h2 key={i} className="text-lg font-semibold text-ink-950 pt-4">
                    {line.slice(3)}
                  </h2>
                );
              }
              if (line.startsWith('# ')) {
                return (
                  <h1 key={i} className="text-xl font-semibold text-ink-950 pt-4">
                    {line.slice(2)}
                  </h1>
                );
              }
              if (line.startsWith('- [x] ') || line.startsWith('- [X] ')) {
                return (
                  <div key={i} className="flex items-start gap-2 text-ink-500 line-through">
                    <span className="mt-0.5">&#9745;</span>
                    <span>{line.slice(6)}</span>
                  </div>
                );
              }
              if (line.startsWith('- [ ] ')) {
                return (
                  <div key={i} className="flex items-start gap-2">
                    <span className="mt-0.5 text-ink-400">&#9744;</span>
                    <span>{line.slice(6)}</span>
                  </div>
                );
              }
              if (line.startsWith('- ') || line.startsWith('* ')) {
                return (
                  <div key={i} className="flex items-start gap-2 pl-2">
                    <span className="text-ink-400">&bull;</span>
                    <span>{line.slice(2)}</span>
                  </div>
                );
              }
              if (line.startsWith('> ')) {
                return (
                  <blockquote key={i} className="border-l-2 border-paper-300 pl-3 italic text-ink-600">
                    {line.slice(2)}
                  </blockquote>
                );
              }
              return <p key={i}>{line}</p>;
            })}
          </div>
        </div>
      </article>
    </div>
  );
}
