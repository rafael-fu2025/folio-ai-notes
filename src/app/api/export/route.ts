import { NextResponse } from 'next/server';
import { loadWorkspace } from '@/lib/workspaceRepo';
import { createZipBuffer, ZipEntry } from '@/lib/zip';
import { Note } from '@/lib/types';

export const dynamic = 'force-dynamic';

function safeSlug(name: string): string {
  return (
    name
      .replace(/[<>:"/\\|?*\x00-\x1F]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80) || 'Untitled'
  );
}

function noteToMarkdown(note: Note): string {
  const lines: string[] = ['---'];
  lines.push(`title: "${(note.title || 'Untitled').replace(/"/g, '\\"')}"`);
  lines.push(`type: ${note.type}`);
  lines.push(`folder: "${(note.folder || 'Unfiled').replace(/"/g, '\\"')}"`);
  if (note.tags.length > 0) {
    lines.push(`tags: [${note.tags.map((t) => `"${t}"`).join(', ')}]`);
  }
  lines.push(`pinned: ${note.pinned}`);
  lines.push(`created: ${new Date(note.createdAt).toISOString()}`);
  lines.push(`updated: ${new Date(note.updatedAt).toISOString()}`);
  for (const [k, v] of Object.entries(note.properties || {})) {
    if (v) lines.push(`${k}: "${String(v).replace(/"/g, '\\"')}"`);
  }
  lines.push('---', '');
  lines.push(note.content || '');

  if (note.transcript && note.transcript.length > 0) {
    lines.push('', '## Transcript', '');
    for (const seg of note.transcript) {
      lines.push(`- **[${seg.time}] ${seg.speaker}:** ${seg.text}`);
    }
  }

  return lines.join('\n');
}

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const format = (searchParams.get('format') || 'zip').toLowerCase();
    const noteId = searchParams.get('noteId');
    const workspace = await loadWorkspace();

    if (noteId) {
      const target = workspace.notes.find((n) => n.id === noteId);
      if (!target) {
        return NextResponse.json({ error: 'Note not found.' }, { status: 404 });
      }
      const md = noteToMarkdown(target);
      const filename = `${safeSlug(target.title || 'Untitled')}.md`;
      return new Response(md, {
        headers: {
          'Content-Type': 'text/markdown; charset=utf-8',
          'Content-Disposition': `attachment; filename="${encodeURIComponent(filename)}"`,
        },
      });
    }

    if (format === 'json') {
      const payload = JSON.stringify(
        {
          exportedAt: new Date().toISOString(),
          notebooks: workspace.notebooks,
          notes: workspace.notes,
          recipes: workspace.recipes,
        },
        null,
        2
      );
      return new Response(payload, {
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': `attachment; filename="folio-workspace-backup.json"`,
        },
      });
    }

    // Default: ZIP of Markdown notes organized by notebook + JSON backup
    const entries: ZipEntry[] = [];
    const usedPaths = new Set<string>();

    for (const note of workspace.notes) {
      const folderDir = safeSlug(note.folder || 'Unfiled');
      const base = safeSlug(note.title || 'Untitled');
      let candidate = `notes/${folderDir}/${base}.md`;
      let n = 2;
      while (usedPaths.has(candidate.toLowerCase())) {
        candidate = `notes/${folderDir}/${base}-${n++}.md`;
      }
      usedPaths.add(candidate.toLowerCase());
      entries.push({
        name: candidate,
        content: noteToMarkdown(note),
      });
    }

    entries.push({
      name: 'workspace.json',
      content: JSON.stringify(
        {
          exportedAt: new Date().toISOString(),
          notebooks: workspace.notebooks,
          notes: workspace.notes,
          recipes: workspace.recipes,
        },
        null,
        2
      ),
    });

    const zipBuf = createZipBuffer(entries);
    const dateStamp = new Date().toISOString().slice(0, 10);
    return new Response(new Uint8Array(zipBuf), {
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="folio-export-${dateStamp}.zip"`,
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Export failed';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
