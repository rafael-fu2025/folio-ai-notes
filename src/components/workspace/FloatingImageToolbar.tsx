'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Expand,
  Link2,
  Pencil,
  Shrink,
  SlidersHorizontal,
  Trash2,
  Unlink2,
} from 'lucide-react';
import type { Editor } from '@tiptap/react';
import {
  deleteImageNode,
  getSelectedImageNode,
  updateImageNode,
  type ImageAttrPatch,
  type SelectedImage,
} from '@/lib/editor/imageEditing';
import { imageWidthLabel, type ImageAlign } from '@/lib/editor/imageAttrs';
import { Tooltip } from '@/components/ui/Tooltip';
import type { ImageSettingsFocus } from './ImageSettingsModal';

interface FloatingImageToolbarProps {
  editor: Editor | null;
  onBeforeEdit: () => void;
  onRequestReplace: (pos: number) => void;
  onRequestSettings: (mode: 'full' | 'link', focus?: ImageSettingsFocus, pos?: number) => void;
  onNotify: (message: string) => void;
}

interface ToolbarPosition {
  top: number;
  left: number;
  placement: 'above' | 'below';
}

const TOOLBAR_WIDTH = 356;
const TOOLBAR_HEIGHT = 44;
const VIEWPORT_MARGIN = 8;

/** Position the floating toolbar above the selected image (or below if no room). */
function computeToolbarPosition(host: HTMLElement): ToolbarPosition | null {
  const rect = host.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return null;
  const width = Math.min(TOOLBAR_WIDTH, Math.max(220, window.innerWidth - VIEWPORT_MARGIN * 2));
  const centerX = rect.left + rect.width / 2;
  let left = centerX - width / 2;
  left = Math.max(VIEWPORT_MARGIN, Math.min(left, window.innerWidth - width - VIEWPORT_MARGIN));
  const spaceAbove = rect.top - VIEWPORT_MARGIN;
  const placement: 'above' | 'below' = spaceAbove >= TOOLBAR_HEIGHT + 8 ? 'above' : 'below';
  const top = placement === 'above' ? rect.top - TOOLBAR_HEIGHT - 8 : rect.bottom + 8;
  return { top: Math.max(VIEWPORT_MARGIN, top), left, placement };
}

function sameImage(a: SelectedImage | null, b: SelectedImage | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.pos === b.pos &&
    a.attrs.src === b.attrs.src &&
    a.attrs.alt === b.attrs.alt &&
    a.attrs.title === b.attrs.title &&
    a.attrs.width === b.attrs.width &&
    a.attrs.height === b.attrs.height &&
    a.attrs.align === b.attrs.align &&
    a.attrs.link === b.attrs.link
  );
}

/**
 * Floating action bar shown while an image node is selected in the note
 * editor. Provides quick resize steps, alignment, link, alt/caption settings,
 * replace and delete without leaving the editor.
 */
export function FloatingImageToolbar({
  editor,
  onBeforeEdit,
  onRequestReplace,
  onRequestSettings,
  onNotify,
}: FloatingImageToolbarProps) {
  const [selected, setSelected] = useState<SelectedImage | null>(null);
  const [position, setPosition] = useState<ToolbarPosition | null>(null);
  const selectedRef = useRef<SelectedImage | null>(null);
  selectedRef.current = selected;

  const syncFromEditor = useCallback(() => {
    if (!editor) {
      setSelected((prev) => (prev ? null : prev));
      return;
    }
    const next = getSelectedImageNode(editor);
    setSelected((prev) => (sameImage(prev, next) ? prev : next));
  }, [editor]);

  useEffect(() => {
    if (!editor) return;
    const update = () => syncFromEditor();
    editor.on('selectionUpdate', update);
    editor.on('transaction', update);
    editor.on('update', update);
    editor.on('focus', update);
    editor.on('blur', update);
    syncFromEditor();
    return () => {
      editor.off('selectionUpdate', update);
      editor.off('transaction', update);
      editor.off('update', update);
      editor.off('focus', update);
      editor.off('blur', update);
    };
  }, [editor, syncFromEditor]);

  // Keep the toolbar anchored to the selected image while scrolling/resizing.
  // Hide it when the image scrolls out of view.
  const updatePosition = useCallback(() => {
    if (!editor) {
      setPosition(null);
      return;
    }
    const current = getSelectedImageNode(editor);
    if (!current) {
      setPosition(null);
      return;
    }
    const nodeDom = editor.view.nodeDOM(current.pos);
    const host =
      nodeDom instanceof HTMLElement
        ? (nodeDom.closest('[data-note-image-node]') as HTMLElement | null) ?? nodeDom
        : null;
    if (!host) {
      setPosition(null);
      return;
    }
    const rect = host.getBoundingClientRect();
    const visible =
      rect.bottom > 0 &&
      rect.top < window.innerHeight &&
      rect.right > 0 &&
      rect.left < window.innerWidth;
    if (!visible) {
      setPosition(null);
      return;
    }
    setPosition(computeToolbarPosition(host));
  }, [editor]);

  const selectedPos = selected?.pos ?? null;
  const selectedWidth = selected?.attrs.width ?? null;
  const selectedHeight = selected?.attrs.height ?? null;
  const selectedAlign = selected?.attrs.align ?? null;
  const selectedSrc = selected?.attrs.src ?? null;

  useLayoutEffect(() => {
    if (selectedPos === null) {
      setPosition(null);
      return;
    }
    updatePosition();
    const raf = requestAnimationFrame(updatePosition);
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    let observer: ResizeObserver | null = null;
    let target: HTMLElement | null = null;
    if (typeof ResizeObserver !== 'undefined' && editor) {
      const nodeDom = editor.view.nodeDOM(selectedPos);
      target =
        nodeDom instanceof HTMLElement
          ? (nodeDom.closest('[data-note-image-node]') as HTMLElement | null) ?? nodeDom
          : null;
      if (target) {
        observer = new ResizeObserver(() => updatePosition());
        observer.observe(target);
      }
    }
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
      observer?.disconnect();
    };
  }, [
    selectedPos,
    selectedWidth,
    selectedHeight,
    selectedAlign,
    selectedSrc,
    updatePosition,
    editor,
  ]);

  const applyPatch = (patch: ImageAttrPatch, message?: string) => {
    const ed = editor;
    const current = selectedRef.current;
    if (!ed || !current) return;
    onBeforeEdit();
    const ok = updateImageNode(ed, current.pos, patch);
    if (!ok) {
      onNotify('Could not update the image.');
      return;
    }
    syncFromEditor();
    ed.commands.focus();
    if (message) onNotify(message);
  };

  const stepWidth = (direction: 1 | -1) => {
    const current = selectedRef.current;
    if (!current || !editor) return;
    // Step between percentages based on the rendered image width relative to
    // the editor column, so the control works from any starting width (even px).
    const nodeDom = editor.view.nodeDOM(current.pos);
    const img = nodeDom instanceof HTMLElement ? nodeDom.querySelector('img') : null;
    const column =
      nodeDom instanceof HTMLElement ? nodeDom.parentElement?.clientWidth ?? 0 : 0;
    let percent = 100;
    if (current.attrs.width && current.attrs.width.endsWith('%')) {
      percent = Number(current.attrs.width.replace('%', '')) || 100;
    } else if (img && column > 0) {
      percent = Math.round((img.getBoundingClientRect().width / column) * 100);
    } else if (current.attrs.width) {
      percent = Math.round((Number(current.attrs.width) / 720) * 100);
    }
    const next = Math.max(10, Math.min(100, percent + direction * 10));
    applyPatch({ width: `${next}%` }, `Image width ${next}%`);
  };

  const handleDelete = () => {
    const current = selectedRef.current;
    if (!current || !editor) return;
    onBeforeEdit();
    if (deleteImageNode(editor, current.pos)) {
      setSelected(null);
      setPosition(null);
      onNotify('Image removed');
    }
  };

  if (!selected || !position || typeof document === 'undefined') return null;

  const { attrs } = selected;
  const align = attrs.align;
  const hasLink = Boolean(attrs.link);
  const sizeLabel = imageWidthLabel(attrs.width);
  const alignButtons: Array<{
    value: ImageAlign;
    label: string;
    icon: React.ReactNode;
  }> = [
    {
      value: 'left',
      label: 'Align left',
      icon: <AlignLeft className="w-3.5 h-3.5" aria-hidden="true" />,
    },
    {
      value: 'center',
      label: 'Align center',
      icon: <AlignCenter className="w-3.5 h-3.5" aria-hidden="true" />,
    },
    {
      value: 'right',
      label: 'Align right',
      icon: <AlignRight className="w-3.5 h-3.5" aria-hidden="true" />,
    },
  ];

  const btnClass =
    'h-7 w-7 inline-flex items-center justify-center r-control text-ink-600 dark:text-paper-200 hover:bg-paper-100 dark:hover:bg-ink-800 hover:text-ink-950 dark:hover:text-paper-50 transition-colors';

  return createPortal(
    <div
      role="toolbar"
      aria-label="Image actions"
      aria-orientation="horizontal"
      data-testid="image-floating-toolbar"
      style={{
        top: position.top,
        left: position.left,
        width: Math.min(TOOLBAR_WIDTH, Math.max(220, typeof window !== 'undefined' ? window.innerWidth - VIEWPORT_MARGIN * 2 : TOOLBAR_WIDTH)),
      }}
      className="fixed z-40 h-11 px-1.5 flex items-center gap-0.5 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 shadow-xl text-xs animate-menu-in overflow-x-auto"
      onMouseDown={(e) => e.preventDefault()}
      onContextMenu={(e) => e.preventDefault()}
    >
      <Tooltip label="Decrease size" side="top">
        <button
          type="button"
          onClick={() => stepWidth(-1)}
          aria-label="Decrease image size"
          className={btnClass}
        >
          <Shrink className="w-3.5 h-3.5" aria-hidden="true" />
        </button>
      </Tooltip>
      <Tooltip label="Resize image" side="top">
        <button
          type="button"
          onClick={() => onRequestSettings('full', 'width', selected.pos)}
          aria-label="Resize image"
          className="h-7 px-2 inline-flex items-center justify-center r-control text-[11px] font-medium text-ink-700 dark:text-paper-200 hover:bg-paper-100 dark:hover:bg-ink-800 whitespace-nowrap min-w-[68px]"
        >
          <span className="truncate max-w-[80px]">{sizeLabel}</span>
        </button>
      </Tooltip>
      <Tooltip label="Increase size" side="top">
        <button
          type="button"
          onClick={() => stepWidth(1)}
          aria-label="Increase image size"
          className={btnClass}
        >
          <Expand className="w-3.5 h-3.5" aria-hidden="true" />
        </button>
      </Tooltip>

      <span className="mx-1 h-4 w-px bg-paper-200 dark:bg-ink-800 shrink-0" aria-hidden="true" />

      {alignButtons.map((opt) => {
        const active = align === opt.value;
        return (
          <Tooltip key={opt.value} label={opt.label} side="top">
            <button
              type="button"
              aria-label={opt.label}
              aria-pressed={active}
              onClick={() => applyPatch({ align: active ? null : opt.value })}
              className={`${btnClass} ${
                active
                  ? 'bg-accent-50 dark:bg-accent-900/40 text-accent-700 dark:text-emerald-300'
                  : ''
              }`}
            >
              {opt.icon}
            </button>
          </Tooltip>
        );
      })}

      <span className="mx-1 h-4 w-px bg-paper-200 dark:bg-ink-800 shrink-0" aria-hidden="true" />

      <Tooltip label={hasLink ? 'Edit image link' : 'Add image link'} side="top">
        <button
          type="button"
          aria-label={hasLink ? 'Edit image link' : 'Add image link'}
          aria-pressed={hasLink}
          onClick={() => onRequestSettings('link', 'link', selected.pos)}
          className={`${btnClass} ${
            hasLink
              ? 'bg-accent-50 dark:bg-accent-900/40 text-accent-700 dark:text-emerald-300'
              : ''
          }`}
        >
          <Link2 className="w-3.5 h-3.5" aria-hidden="true" />
        </button>
      </Tooltip>
      {hasLink && (
        <Tooltip label="Remove image link" side="top">
          <button
            type="button"
            aria-label="Remove image link"
            onClick={() => applyPatch({ link: null }, 'Image link removed')}
            className={btnClass}
          >
            <Unlink2 className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </Tooltip>
      )}
      <Tooltip label="Image settings (alt, caption, alignment)" side="top">
        <button
          type="button"
          aria-label="Image settings"
          onClick={() => onRequestSettings('full', undefined, selected.pos)}
          className={btnClass}
        >
          <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
        </button>
      </Tooltip>

      <span className="mx-1 h-4 w-px bg-paper-200 dark:bg-ink-800 shrink-0" aria-hidden="true" />

      <Tooltip label="Replace image" side="top">
        <button
          type="button"
          aria-label="Replace image"
          onClick={() => onRequestReplace(selected.pos)}
          className={btnClass}
        >
          <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
        </button>
      </Tooltip>
      <Tooltip label="Remove image" side="top">
        <button
          type="button"
          aria-label="Remove image"
          onClick={handleDelete}
          className="h-7 w-7 inline-flex items-center justify-center r-control text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors"
        >
          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
        </button>
      </Tooltip>
    </div>,
    document.body
  );
}
