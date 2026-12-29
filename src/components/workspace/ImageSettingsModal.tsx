'use client';

import { useEffect, useRef, useState } from 'react';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Link2,
  Loader2,
  Minimize2,
  Unlink2,
} from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import {
  IMAGE_WIDTH_PRESETS,
  normalizeImageAlign,
  normalizeImageLink,
  normalizeImageWidth,
  type ImageAlign,
  type NoteImageAttrs,
} from '@/lib/editor/imageAttrs';

export type ImageSettingsMode = 'full' | 'link';
export type ImageSettingsFocus = 'width' | 'link' | 'alt';

export interface ImageSettingsSavePatch {
  alt?: string;
  title?: string | null;
  width?: string | null;
  align?: ImageAlign | null;
  link?: string | null;
}

interface ImageSettingsModalProps {
  open: boolean;
  mode?: ImageSettingsMode;
  focus?: ImageSettingsFocus;
  attrs: NoteImageAttrs | null;
  onClose: () => void;
  onSave: (patch: ImageSettingsSavePatch) => void;
}

type WidthSelection = string | 'custom';

function splitWidth(width: string | null): {
  selection: WidthSelection;
  number: string;
  unit: '%' | 'px';
} {
  const normalized = normalizeImageWidth(width);
  const preset = IMAGE_WIDTH_PRESETS.find((p) => p.value === normalized);
  if (preset) {
    const unit: '%' | 'px' =
      normalized && !normalized.endsWith('%') ? 'px' : '%';
    return { selection: preset.id, number: normalized ? normalized.replace(/%|px$/, '') : '', unit };
  }
  if (!normalized) return { selection: 'original', number: '', unit: '%' };
  const unit: '%' | 'px' = normalized.endsWith('%') ? '%' : 'px';
  return { selection: 'custom', number: normalized.replace(/%|px$/, ''), unit };
}

const inputClass =
  'w-full h-8 px-2.5 r-control bg-white dark:bg-ink-950 border border-paper-300 dark:border-ink-700 text-xs focus:outline-none focus:border-accent-600 placeholder:text-ink-400';

const fieldLabelClass =
  'block text-[11px] font-medium text-ink-600 dark:text-paper-200 mb-1';

/**
 * Custom dialog for image presentation settings: size, alignment, alt text,
 * caption and link. In `link` mode it only edits the image link.
 */
export function ImageSettingsModal({
  open,
  mode = 'full',
  focus,
  attrs,
  onClose,
  onSave,
}: ImageSettingsModalProps) {
  const [alt, setAlt] = useState('');
  const [title, setTitle] = useState('');
  const [widthSelection, setWidthSelection] = useState<WidthSelection>('original');
  const [customNumber, setCustomNumber] = useState('');
  const [customUnit, setCustomUnit] = useState<'%' | 'px'>('%');
  const [align, setAlign] = useState<ImageAlign | null>(null);
  const [link, setLink] = useState('');
  const [error, setError] = useState<string | null>(null);

  const altRef = useRef<HTMLInputElement | null>(null);
  const linkRef = useRef<HTMLInputElement | null>(null);
  const widthFirstRef = useRef<HTMLButtonElement | null>(null);
  const customNumberRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open || !attrs) return;
    setAlt(attrs.alt ?? '');
    setTitle(attrs.title ?? '');
    const split = splitWidth(attrs.width);
    setWidthSelection(split.selection);
    setCustomNumber(split.number);
    setCustomUnit(split.unit);
    setAlign(normalizeImageAlign(attrs.align));
    setLink(attrs.link ?? '');
    setError(null);
  }, [open, attrs]);

  if (!attrs) return null;

  const isLinkMode = mode === 'link';
  const initialFocusRef =
    isLinkMode || focus === 'link'
      ? linkRef
      : focus === 'width'
      ? widthFirstRef
      : altRef;

  const handleSave = () => {
    setError(null);
    if (isLinkMode) {
      const raw = link.trim();
      if (!raw) {
        onSave({ link: null });
        return;
      }
      const normalized = normalizeImageLink(raw);
      if (!normalized) {
        setError('Enter a valid link (http, https, mailto, or a /path).');
        linkRef.current?.focus();
        return;
      }
      onSave({ link: normalized });
      return;
    }

    let width: string | null = null;
    if (widthSelection === 'custom') {
      const rawNumber = customNumber.trim();
      if (!rawNumber) {
        setError('Enter a width value or pick a preset.');
        customNumberRef.current?.focus();
        return;
      }
      const numeric = Number(rawNumber);
      if (!Number.isFinite(numeric) || numeric <= 0) {
        setError('Width must be a positive number.');
        customNumberRef.current?.focus();
        return;
      }
      width = normalizeImageWidth(`${numeric}${customUnit}`);
      if (!width) {
        setError('Enter a valid width.');
        customNumberRef.current?.focus();
        return;
      }
    } else if (widthSelection === 'original') {
      width = null;
    } else {
      width = IMAGE_WIDTH_PRESETS.find((p) => p.id === widthSelection)?.value ?? null;
    }

    const rawLink = link.trim();
    let normalizedLink: string | null = null;
    if (rawLink) {
      normalizedLink = normalizeImageLink(rawLink);
      if (!normalizedLink) {
        setError('Enter a valid link (http, https, mailto, or a /path).');
        linkRef.current?.focus();
        return;
      }
    }

    onSave({
      alt: alt.trim(),
      title: title.trim() ? title.trim() : null,
      width,
      align: align ? normalizeImageAlign(align) : null,
      link: normalizedLink,
    });
  };

  const alignmentOptions: Array<{ value: ImageAlign | null; label: string; icon: React.ReactNode }> = [
    { value: null, label: 'Default', icon: <Minimize2 className="w-3.5 h-3.5" aria-hidden="true" /> },
    { value: 'left', label: 'Left', icon: <AlignLeft className="w-3.5 h-3.5" aria-hidden="true" /> },
    { value: 'center', label: 'Center', icon: <AlignCenter className="w-3.5 h-3.5" aria-hidden="true" /> },
    { value: 'right', label: 'Right', icon: <AlignRight className="w-3.5 h-3.5" aria-hidden="true" /> },
  ];

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={
        <span className="inline-flex items-center gap-2">
          <Link2 className="w-4 h-4 text-accent-600 dark:text-emerald-300" aria-hidden="true" />
          <span>
            {isLinkMode
              ? attrs.link
                ? 'Edit Image Link'
                : 'Add Image Link'
              : 'Image Settings'}
          </span>
        </span>
      }
      initialFocusRef={initialFocusRef}
      className="max-w-md"
      footer={
        <div className="px-4 py-3 border-t border-paper-200 dark:border-ink-800 bg-paper-50/70 dark:bg-ink-950/40 flex items-center justify-between gap-2">
          {isLinkMode && attrs.link ? (
            <button
              type="button"
              onClick={() => onSave({ link: null })}
              className="h-8 px-2.5 r-control text-xs font-medium border border-paper-300 dark:border-ink-700 text-ink-600 dark:text-paper-200 hover:bg-paper-100 dark:hover:bg-ink-800 inline-flex items-center gap-1.5"
            >
              <Unlink2 className="w-3.5 h-3.5" aria-hidden="true" />
              Remove link
            </button>
          ) : (
            <span />
          )}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="h-8 px-3 r-control text-xs font-medium border border-paper-300 dark:border-ink-700 hover:bg-paper-100 dark:hover:bg-ink-800"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSave}
              className="h-8 px-3 r-control text-xs font-medium bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 hover:opacity-90"
            >
              {isLinkMode ? 'Save link' : 'Save changes'}
            </button>
          </div>
        </div>
      }
    >
      <div className="p-5 space-y-4 text-xs">
        {isLinkMode && (
          <div className="flex items-center gap-3 p-2 r-control bg-paper-50 dark:bg-ink-950 border border-paper-200 dark:border-ink-800">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={attrs.src}
              alt={attrs.alt || 'Selected image'}
              className="w-16 h-16 object-cover rounded border border-paper-200 dark:border-ink-800 shrink-0"
            />
            <p className="text-[11px] text-ink-500 dark:text-ink-400 leading-relaxed">
              Linked images open the URL in a new tab when clicked. Hold Ctrl/Cmd while clicking in
              the editor to open the link.
            </p>
          </div>
        )}

        {!isLinkMode && (
          <>
            <div>
              <label htmlFor="image-alt-input" className={fieldLabelClass}>
                Alt text
              </label>
              <input
                id="image-alt-input"
                ref={altRef}
                type="text"
                value={alt}
                onChange={(e) => setAlt(e.target.value)}
                placeholder="Describe the image for screen readers"
                className={inputClass}
              />
              <p className="mt-1 text-[10px] text-ink-400">
                Shown when the image cannot load and read by screen readers.
              </p>
            </div>

            <div>
              <label htmlFor="image-caption-input" className={fieldLabelClass}>
                Caption
              </label>
              <input
                id="image-caption-input"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Optional caption or title"
                className={inputClass}
              />
            </div>

            <div>
              <span className={fieldLabelClass}>Size</span>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                {IMAGE_WIDTH_PRESETS.map((preset, idx) => (
                  <button
                    key={preset.id}
                    ref={idx === 0 ? widthFirstRef : undefined}
                    type="button"
                    aria-pressed={widthSelection === preset.id}
                    onClick={() => {
                      setWidthSelection(preset.id);
                      setError(null);
                    }}
                    className={`h-8 px-2 r-control text-[11px] font-medium border transition-colors ${
                      widthSelection === preset.id
                        ? 'border-accent-600 bg-accent-50 text-accent-700 dark:bg-accent-900/40 dark:text-emerald-300'
                        : 'border-paper-300 dark:border-ink-700 hover:bg-paper-100 dark:hover:bg-ink-800'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
                <button
                  type="button"
                  aria-pressed={widthSelection === 'custom'}
                  onClick={() => {
                    setWidthSelection('custom');
                    setError(null);
                    requestAnimationFrame(() => customNumberRef.current?.focus());
                  }}
                  className={`h-8 px-2 r-control text-[11px] font-medium border transition-colors ${
                    widthSelection === 'custom'
                      ? 'border-accent-600 bg-accent-50 text-accent-700 dark:bg-accent-900/40 dark:text-emerald-300'
                      : 'border-paper-300 dark:border-ink-700 hover:bg-paper-100 dark:hover:bg-ink-800'
                  }`}
                >
                  Custom…
                </button>
              </div>
              {widthSelection === 'custom' && (
                <div className="mt-2 flex items-center gap-1.5">
                  <input
                    ref={customNumberRef}
                    type="number"
                    min={1}
                    max={customUnit === '%' ? 100 : 4000}
                    value={customNumber}
                    onChange={(e) => {
                      setCustomNumber(e.target.value);
                      setError(null);
                    }}
                    aria-label="Custom image width"
                    placeholder={customUnit === '%' ? '50' : '320'}
                    className={`${inputClass} w-28`}
                  />
                  <div className="inline-flex items-center border border-paper-300 dark:border-ink-700 r-control overflow-hidden">
                    {(['%', 'px'] as const).map((unit) => (
                      <button
                        key={unit}
                        type="button"
                        aria-pressed={customUnit === unit}
                        onClick={() => {
                          setCustomUnit(unit);
                          setError(null);
                          if (unit === '%' && Number(customNumber) > 100) setCustomNumber('100');
                        }}
                        className={`h-8 px-2.5 text-[11px] font-medium ${
                          customUnit === unit
                            ? 'bg-accent-600 text-white'
                            : 'hover:bg-paper-100 dark:hover:bg-ink-800'
                        }`}
                      >
                        {unit}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div>
              <span className={fieldLabelClass}>Alignment</span>
              <div className="flex items-center gap-1">
                {alignmentOptions.map((opt) => (
                  <button
                    key={opt.value ?? 'default'}
                    type="button"
                    aria-pressed={align === opt.value}
                    onClick={() => setAlign(opt.value)}
                    className={`h-8 px-2.5 r-control text-[11px] font-medium border inline-flex items-center gap-1.5 transition-colors ${
                      align === opt.value
                        ? 'border-accent-600 bg-accent-50 text-accent-700 dark:bg-accent-900/40 dark:text-emerald-300'
                        : 'border-paper-300 dark:border-ink-700 hover:bg-paper-100 dark:hover:bg-ink-800'
                    }`}
                  >
                    {opt.icon}
                    <span>{opt.label}</span>
                  </button>
                ))}
              </div>
            </div>
          </>
        )}

        <div>
          <label htmlFor="image-link-input" className={fieldLabelClass}>
            Link
          </label>
          <div className="relative">
            <Link2
              className="w-3.5 h-3.5 text-ink-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              id="image-link-input"
              ref={linkRef}
              type="text"
              inputMode="url"
              value={link}
              onChange={(e) => {
                setLink(e.target.value);
                setError(null);
              }}
              placeholder="https://example.com"
              className={`${inputClass} pl-8`}
            />
          </div>
          <p className="mt-1 text-[10px] text-ink-400">
            Opens in a new tab when the image is clicked. Leave empty for no link.
          </p>
        </div>

        {error && (
          <p role="alert" className="text-[11px] text-red-600 dark:text-red-400">
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
}
