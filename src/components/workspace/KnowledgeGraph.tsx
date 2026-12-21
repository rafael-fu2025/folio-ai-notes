'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Note } from '@/lib/types';
import { extractWikiLinks } from '@/lib/parsers/noteParser';

interface Props {
  notes: Note[];
  activeNoteId: string | null;
  darkMode: boolean;
  onSelectNote: (id: string) => void;
}

interface GraphNode {
  id: string;
  title: string;
  folder: string;
  tags: string[];
  links: string[];
  x: number;
  y: number;
}

export function KnowledgeGraph({ notes, activeNoteId, darkMode, onSelectNote }: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const nodesRef = useRef<GraphNode[]>([]);
  const [showTags, setShowTags] = useState(true);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [tooltip, setTooltip] = useState<{ text: string; x: number; y: number } | null>(null);

  // Private and archived notes never appear in the graph.
  const activeNotes = useMemo(
    () => notes.filter((n) => !n.archived && !n.isPrivate),
    [notes]
  );

  // Extract wiki links once per note content instead of on every redraw (hover).
  const linksByNote = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const n of activeNotes) {
      map.set(n.id, extractWikiLinks(n.content || ''));
    }
    return map;
  }, [activeNotes]);

  // Precompute lowercase link sets for faster edge checks.
  const loweredLinksByNote = useMemo(() => {
    const map = new Map<string, string[]>();
    linksByNote.forEach((links, id) => {
      map.set(id, links.map((l) => l.toLowerCase()));
    });
    return map;
  }, [linksByNote]);

  useEffect(() => {
    const draw = () => {
      const wrap = wrapRef.current;
      const canvas = canvasRef.current;
      if (!wrap || !canvas) return;
      const dpr = window.devicePixelRatio || 1;
      const w = wrap.clientWidth || 640;
      const h = wrap.clientHeight || 420;
      canvas.width = w * dpr;
      canvas.height = h * dpr;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.scale(dpr, dpr);

      const cx = w / 2;
      const cy = h / 2;
      const radius = Math.min(w, h) * 0.34;

      const nodes: GraphNode[] = activeNotes.map((n, idx) => {
        const angle = (idx / Math.max(1, activeNotes.length)) * Math.PI * 2 - Math.PI / 2;
        return {
          id: n.id,
          title: n.title || 'Untitled',
          folder: n.folder,
          tags: n.tags || [],
          links: linksByNote.get(n.id) || [],
          x: cx + Math.cos(angle) * radius,
          y: cy + Math.sin(angle) * radius,
        };
      });
      nodesRef.current = nodes;

      ctx.clearRect(0, 0, w, h);

      nodes.forEach((a, i) => {
        const aLowerLinks = loweredLinksByNote.get(a.id) || [];
        const aLowerTitle = a.title.toLowerCase();
        const aTagSet = new Set(a.tags);
        nodes.forEach((b, j) => {
          if (j <= i) return;
          const bLowerLinks = loweredLinksByNote.get(b.id) || [];
          const bLowerTitle = b.title.toLowerCase();
          const wikiLinked =
            aLowerLinks.some((l) => l === bLowerTitle) ||
            bLowerLinks.some((l) => l === aLowerTitle);
          const sharedTag = showTags && b.tags.some((t) => aTagSet.has(t));

          if (wikiLinked) {
            ctx.save();
            ctx.strokeStyle = darkMode ? '#6EE7B7' : '#2F5D50';
            ctx.lineWidth = 1.8;
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.stroke();
            ctx.restore();
          } else if (sharedTag) {
            ctx.save();
            ctx.strokeStyle = darkMode ? 'rgba(154,151,142,0.32)' : 'rgba(111,109,102,0.30)';
            ctx.lineWidth = 1;
            ctx.setLineDash([4, 4]);
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.stroke();
            ctx.restore();
          }
        });
      });

      nodes.forEach((node) => {
        const isHover = hoverId === node.id;
        const isCurrent = activeNoteId === node.id;
        ctx.beginPath();
        ctx.arc(node.x, node.y, isHover ? 9 : 7, 0, Math.PI * 2);
        ctx.fillStyle =
          isCurrent || isHover
            ? darkMode
              ? '#6EE7B7'
              : '#2F5D50'
            : darkMode
              ? '#E8E5DF'
              : '#191918';
        ctx.fill();

        ctx.font = '500 11px Inter, sans-serif';
        ctx.fillStyle = darkMode ? '#F4F2EE' : '#232321';
        ctx.textAlign = 'center';
        const label = node.title.length > 26 ? `${node.title.slice(0, 24)}...` : node.title;
        ctx.fillText(label, node.x, node.y + 20);
      });
    };

    draw();
    window.addEventListener('resize', draw);
    return () => window.removeEventListener('resize', draw);
  }, [activeNotes, linksByNote, loweredLinksByNote, activeNoteId, darkMode, showTags, hoverId]);

  const hitTest = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    return {
      rect,
      x,
      y,
      node: nodesRef.current.find((n) => Math.hypot(n.x - x, n.y - y) <= 14) ?? null,
    };
  };

  return (
    <div className="flex-1 flex flex-col min-h-0">
      <div className="px-5 py-3 border-b border-paper-200 dark:border-ink-800 flex flex-wrap items-center justify-between gap-2 shrink-0 bg-paper-50/70 dark:bg-ink-900/40">
        <div>
          <h1 className="text-sm font-semibold tracking-tight">Knowledge Graph</h1>
          <p className="text-[11px] text-ink-500 dark:text-ink-400">
            Solid edges show <code className="font-mono">[[wiki-links]]</code>; dashed edges show shared tags. Click any node to open.
          </p>
        </div>
        <label className="flex items-center gap-1.5 text-[11px] text-ink-600 dark:text-ink-400 cursor-pointer">
          <input
            type="checkbox"
            checked={showTags}
            onChange={(e) => setShowTags(e.target.checked)}
            className="accent-[#2F5D50]"
          />
          <span>Show tag links</span>
        </label>
      </div>
      <div ref={wrapRef} className="flex-1 relative min-h-0 overflow-hidden bg-paper-50/40 dark:bg-ink-950">
        <canvas
          ref={canvasRef}
          role="img"
          tabIndex={0}
          aria-label={`Knowledge graph showing ${activeNotes.length} note${activeNotes.length === 1 ? '' : 's'}. Click a node to open that note.`}
          className="w-full h-full block cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-600"
          onMouseMove={(e) => {
            const { rect, x, y, node } = hitTest(e);
            setHoverId(node ? node.id : null);
            setTooltip(
              node
                ? { text: `${node.title} · ${node.folder}`, x: Math.min(rect.width - 180, x + 12), y: Math.max(8, y - 28) }
                : null
            );
          }}
          onMouseLeave={() => {
            setHoverId(null);
            setTooltip(null);
          }}
          onBlur={() => {
            setHoverId(null);
            setTooltip(null);
          }}
          onClick={(e) => {
            const { node } = hitTest(e);
            if (node) onSelectNote(node.id);
          }}
        />
        {activeNotes.length === 0 && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6 text-center text-xs text-ink-500">
            No notes to display in the graph yet.
          </div>
        )}
        {tooltip && (
          <div
            style={{ left: tooltip.x, top: tooltip.y }}
            className="pointer-events-none absolute px-2.5 py-1.5 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 text-[11px] font-medium shadow-md"
          >
            {tooltip.text}
          </div>
        )}
      </div>
    </div>
  );
}
