'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Eye,
  EyeOff,
  GripVertical,
  Image as ImageIcon,
  Images,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import type { AiModelLogo, AiModelOption } from '@/lib/types';
import { moveModelOption } from '@/lib/modelOptions';
import { makeLogoId } from '@/lib/logoLibrary';
import {
  MODEL_LOGO_MAX_BYTES,
  MODEL_LOGO_MIME_TYPES,
  isValidModelLogoDataUrl,
} from '@/lib/modelLogo';

/** Downscale uploaded logos so multiple models stay small in config payloads. */
const MODEL_LOGO_MAX_DIMENSION = 128;

function loadImageFile(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Could not decode image.'));
    };
    img.src = url;
  });
}

async function compactLogoDataUrl(file: File): Promise<string> {
  const img = await loadImageFile(file);
  const maxSide = Math.max(img.naturalWidth, img.naturalHeight);
  if (!maxSide) throw new Error('Image has no dimensions.');
  const scale = Math.min(1, MODEL_LOGO_MAX_DIMENSION / maxSide);
  const width = Math.max(1, Math.round(img.naturalWidth * scale));
  const height = Math.max(1, Math.round(img.naturalHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable.');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, width, height);
  const webp = canvas.toDataURL('image/webp', 0.9);
  const dataUrl = webp.startsWith('data:image/webp')
    ? webp
    : canvas.toDataURL('image/png');
  if (!isValidModelLogoDataUrl(dataUrl)) throw new Error('Could not encode image.');
  return dataUrl;
}

interface Props {
  models: AiModelOption[];
  activeModel: string;
  logoLibrary: AiModelLogo[];
  fetchedModels: string[];
  manualInput: boolean;
  fetchingModels: boolean;
  notice: { ok: boolean; msg: string } | null;
  onChange: (models: AiModelOption[], activeModel: string) => void;
  onLogoLibraryChange: (library: AiModelLogo[]) => void;
  onFetchModels: () => void;
  onManualInputChange: (manual: boolean) => void;
  onToast: (msg: string, ok?: boolean) => void;
}

export function ModelOptionsEditor({
  models,
  activeModel,
  logoLibrary,
  fetchedModels,
  manualInput,
  fetchingModels,
  notice,
  onChange,
  onLogoLibraryChange,
  onFetchModels,
  onManualInputChange,
  onToast,
}: Props) {
  const [search, setSearch] = useState('');
  const [manualId, setManualId] = useState('');
  const [libraryOpenFor, setLibraryOpenFor] = useState<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const cardRefs = useRef(new Map<string, HTMLDivElement>());
  const dragRef = useRef<{ id: string; from: number; target: number } | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  const selectedIds = useMemo(() => new Set(models.map((m) => m.id)), [models]);
  const modelUsesSelect = fetchedModels.length > 0 && !manualInput;
  const filteredModels = useMemo(() => {
    const q = search.trim().toLowerCase();
    return fetchedModels.filter((m) => !q || m.toLowerCase().includes(q));
  }, [fetchedModels, search]);

  const commit = (nextModels: AiModelOption[], preferredActive?: string) => {
    const enabled = nextModels.filter((m) => !m.disabled);
    const pool = enabled.length > 0 ? enabled : nextModels;
    const preferred =
      preferredActive && pool.some((m) => m.id === preferredActive)
        ? preferredActive
        : pool.some((m) => m.id === activeModel)
        ? activeModel
        : pool[0]?.id || '';
    onChange(nextModels, preferred);
  };

  const toggleDisabled = (id: string) => {
    const target = models.find((m) => m.id === id);
    if (!target) return;
    const nextDisabled = !target.disabled;
    const nextModels: AiModelOption[] = models.map((m) => {
      if (m.id !== id) return m;
      if (nextDisabled) return { ...m, disabled: true };
      const copy: AiModelOption = { ...m };
      delete copy.disabled;
      return copy;
    });
    if (nextDisabled && nextModels.every((m) => m.disabled)) {
      onToast('Keep at least one model enabled for workspace users.', false);
      return;
    }
    commit(nextModels, activeModel === id && nextDisabled ? undefined : activeModel);
  };

  const toggleModel = (id: string) => {
    if (selectedIds.has(id)) {
      commit(
        models.filter((m) => m.id !== id),
        activeModel === id ? undefined : activeModel
      );
    } else {
      commit([...models, { id, displayName: '', logo: '' }], activeModel || id);
    }
  };

  const addManualModel = () => {
    const id = manualId.trim();
    if (!id) return;
    if (selectedIds.has(id)) {
      onToast(`"${id}" is already selected.`);
      setManualId('');
      return;
    }
    commit([...models, { id, displayName: '', logo: '' }], activeModel || id);
    setManualId('');
  };

  const updateModel = (id: string, patch: Partial<AiModelOption>) => {
    onChange(
      models.map((m) => (m.id === id ? { ...m, ...patch } : m)),
      activeModel
    );
  };

  const removeModel = (id: string) => {
    commit(
      models.filter((m) => m.id !== id),
      activeModel === id ? undefined : activeModel
    );
  };

  const moveBy = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= models.length) return;
    commit(moveModelOption(models, index, target), activeModel);
  };

  const endDrag = (apply: boolean) => {
    dragCleanupRef.current?.();
    dragCleanupRef.current = null;
    const drag = dragRef.current;
    dragRef.current = null;
    setDraggingId(null);
    setDropIndex(null);
    if (apply && drag && drag.target !== drag.from) {
      commit(moveModelOption(models, drag.from, drag.target), activeModel);
    }
  };

  const startDrag = (
    e: React.PointerEvent<HTMLButtonElement>,
    id: string,
    index: number
  ) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (models.length < 2) return;
    e.preventDefault();
    const started = { id, from: index, target: index };
    dragRef.current = started;
    setDraggingId(id);
    setDropIndex(index);
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.userSelect = 'none';

    const computeTarget = (clientY: number) => {
      let target = started.target;
      let bestDistance = Infinity;
      models.forEach((m, i) => {
        const el = cardRefs.current.get(m.id);
        if (!el) return;
        const rect = el.getBoundingClientRect();
        const distance = Math.abs(clientY - (rect.top + rect.height / 2));
        if (distance < bestDistance) {
          bestDistance = distance;
          target = i;
        }
      });
      return target;
    };

    const onMove = (ev: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      const target = computeTarget(ev.clientY);
      if (target !== drag.target) {
        drag.target = target;
        setDropIndex(target);
      }
    };
    const onUp = () => endDrag(true);
    const onCancel = () => endDrag(false);
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') endDrag(false);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey);
    dragCleanupRef.current = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey);
      document.body.style.userSelect = prevUserSelect;
    };
  };

  useEffect(() => () => dragCleanupRef.current?.(), []);

  const handleLogoUpload = async (model: AiModelOption, file: File | null | undefined) => {
    if (!file) return;
    if (!(MODEL_LOGO_MIME_TYPES as readonly string[]).includes(file.type)) {
      onToast('Model logo must be a PNG, JPG, WebP, or GIF image.', false);
      return;
    }
    if (file.size > MODEL_LOGO_MAX_BYTES) {
      onToast('Model logo must be 512 KB or smaller.', false);
      return;
    }
    try {
      const logo = await compactLogoDataUrl(file);
      const existing = logoLibrary.find((entry) => entry.logo === logo);
      let entry = existing;
      if (!entry) {
        const baseName = (model.displayName || model.id || 'Logo').trim().slice(0, 72) || 'Logo';
        const taken = new Set(logoLibrary.map((item) => item.name.toLowerCase()));
        let name = baseName;
        let suffix = 2;
        while (taken.has(name.toLowerCase())) {
          name = `${baseName} ${suffix}`.slice(0, 80);
          suffix += 1;
        }
        entry = { id: makeLogoId(), name, logo, createdAt: Date.now() };
        onLogoLibraryChange([...logoLibrary, entry]);
      }
      updateModel(model.id, { logo, logoId: entry.id });
      onToast(
        existing
          ? `Reused the saved logo "${entry.name}" from your library — save to apply.`
          : 'Model logo saved to the library — save to apply.'
      );
    } catch {
      onToast('Could not read that logo image.', false);
    }
  };

  const assignLibraryLogo = (modelId: string, entry: AiModelLogo) => {
    updateModel(modelId, { logo: entry.logo, logoId: entry.id });
    setLibraryOpenFor(null);
    onToast(`Using saved logo "${entry.name}" — save to apply.`);
  };

  const selectAllFiltered = () => {
    const additions = filteredModels
      .filter((id) => !selectedIds.has(id))
      .map((id) => ({ id, displayName: '', logo: '' }));
    if (additions.length === 0) return;
    commit([...models, ...additions], activeModel || additions[0].id);
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <span className="font-semibold">Models</span>{' '}
          <span className="text-[11px] text-ink-500 dark:text-ink-400">
            ({models.length} selected — pick one or more; each can have its own display name and logo)
          </span>
        </div>
        <div className="flex items-center gap-2">
          {fetchedModels.length > 0 && (
            <button
              type="button"
              onClick={() => onManualInputChange(!manualInput)}
              className="text-[10px] text-ink-600 dark:text-paper-200 hover:text-ink-900 dark:hover:text-paper-100 underline"
            >
              {manualInput ? 'Pick from list' : 'Type manually'}
            </button>
          )}
          <button
            type="button"
            disabled={fetchingModels}
            aria-busy={fetchingModels}
            onClick={onFetchModels}
            className="inline-flex items-center gap-1 r-tag px-1.5 py-0.5 text-[10px] font-medium bg-paper-100 dark:bg-ink-800 hover:bg-paper-200 dark:hover:bg-ink-700 text-ink-700 dark:text-paper-200 disabled:opacity-50"
          >
            {fetchingModels ? (
              <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
            ) : (
              <RefreshCw className="w-3 h-3" aria-hidden="true" />
            )}
            <span>Fetch Models</span>
          </button>
        </div>
      </div>

      {modelUsesSelect ? (
        <div className="space-y-1.5">
          <div className="relative">
            <Search
              className="w-3 h-3 text-ink-400 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter models..."
              aria-label="Filter available models"
              className="w-full h-8 pl-7 pr-2 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 text-xs focus:outline-none focus:border-accent-600"
            />
          </div>
          <div className="flex items-center justify-between text-[10px] text-ink-500 dark:text-ink-400">
            <span>
              {filteredModels.length} available · click to select multiple
            </span>
            {filteredModels.length > 0 && (
              <button
                type="button"
                onClick={selectAllFiltered}
                className="hover:text-ink-900 dark:hover:text-paper-100 underline"
              >
                Select all shown
              </button>
            )}
          </div>
          <div className="max-h-44 overflow-y-auto r-control border border-paper-200 dark:border-ink-800 bg-paper-50 dark:bg-ink-950 divide-y divide-paper-200/70 dark:divide-ink-800/70">
            {filteredModels.length === 0 ? (
              <div className="px-2.5 py-3 text-[11px] text-ink-400">No matching models.</div>
            ) : (
              filteredModels.map((id) => (
                <label
                  key={id}
                  className="flex items-center gap-2 px-2.5 py-1.5 text-[11px] font-mono cursor-pointer hover:bg-paper-100 dark:hover:bg-ink-900"
                >
                  <input
                    type="checkbox"
                    checked={selectedIds.has(id)}
                    onChange={() => toggleModel(id)}
                    className="accent-[#2F5D50]"
                  />
                  <span className="truncate">{id}</span>
                </label>
              ))
            )}
          </div>
        </div>
      ) : (
        <div className="flex gap-2">
          <input
            type="text"
            value={manualId}
            onChange={(e) => setManualId(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                addManualModel();
              }
            }}
            placeholder="Type a model id, e.g. gpt-4o-mini"
            aria-label="Add model id"
            className="flex-1 h-9 px-3 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 font-mono text-[11px] focus:outline-none focus:border-accent-600"
          />
          <button
            type="button"
            onClick={addManualModel}
            disabled={!manualId.trim()}
            className="h-9 px-3 r-control border border-paper-300 dark:border-ink-700 hover:bg-paper-100 dark:hover:bg-ink-800 font-medium inline-flex items-center gap-1 disabled:opacity-50"
          >
            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Add model</span>
          </button>
        </div>
      )}

      {notice && (
        <p
          role={notice.ok ? 'status' : 'alert'}
          className={`text-[11px] ${
            notice.ok
              ? 'text-accent-700 dark:text-emerald-300'
              : 'text-amber-800 dark:text-amber-300'
          }`}
        >
          {notice.msg}
        </p>
      )}

      <div className="space-y-2">
        {models.length === 0 ? (
          <p className="text-[11px] text-ink-500 dark:text-ink-400">
            No models selected yet. Fetch models from the endpoint or type a model id to add one.
          </p>
        ) : (
          models.map((m, index) => {
            const isActive = m.id === activeModel;
            const isDragging = draggingId === m.id;
            const isDropTarget = draggingId !== null && !isDragging && dropIndex === index;
            return (
              <div
                key={m.id}
                ref={(el) => {
                  if (el) cardRefs.current.set(m.id, el);
                  else cardRefs.current.delete(m.id);
                }}
                data-model-card={m.id}
                className={`p-2.5 r-control border space-y-2 transition-shadow ${
                  isDragging
                    ? 'opacity-60 ring-2 ring-accent-600 border-accent-600'
                    : isDropTarget
                    ? 'ring-2 ring-accent-400 border-accent-500'
                    : isActive
                    ? 'border-accent-600 bg-accent-50/40 dark:bg-accent-900/20'
                    : 'border-paper-200 dark:border-ink-800 bg-paper-50/60 dark:bg-ink-950/60'
                }`}
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  <button
                    type="button"
                    onPointerDown={(e) => startDrag(e, m.id, index)}
                    disabled={models.length < 2}
                    aria-label={`Drag to reorder ${m.id}`}
                    title="Drag to reorder"
                    className="shrink-0 -ml-1 p-1 r-tag text-ink-400 hover:text-ink-700 dark:hover:text-paper-200 cursor-grab active:cursor-grabbing touch-none select-none disabled:opacity-30 disabled:cursor-default"
                  >
                    <GripVertical className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                  <input
                    type="radio"
                    name="admin-active-model"
                    checked={isActive}
                    disabled={Boolean(m.disabled)}
                    onChange={() => commit(models, m.id)}
                    aria-label={`Use ${m.id} as default model`}
                    title={
                      m.disabled
                        ? 'Re-enable this model before setting it as default'
                        : 'Default model used by workspace features'
                    }
                    className="accent-[#2F5D50] shrink-0 disabled:opacity-40"
                  />
                  <span
                    className={`font-mono text-[11px] truncate flex-1 min-w-0 ${
                      m.disabled ? 'line-through text-ink-400' : ''
                    }`}
                  >
                    {m.id}
                  </span>
                  {m.disabled && (
                    <span className="shrink-0 r-tag px-1.5 py-0.5 text-[10px] font-medium bg-paper-200 dark:bg-ink-800 text-ink-600 dark:text-ink-300">
                      Hidden
                    </span>
                  )}
                  {isActive && !m.disabled && (
                    <span className="shrink-0 r-tag px-1.5 py-0.5 text-[10px] font-medium bg-accent-600 text-white">
                      Default
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => toggleDisabled(m.id)}
                    aria-label={m.disabled ? `Show model ${m.id}` : `Disable and hide model ${m.id}`}
                    title={m.disabled ? 'Re-enable in selector' : 'Disable & hide from selector'}
                    className={`shrink-0 p-1 r-tag transition-colors ${
                      m.disabled
                        ? 'text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40'
                        : 'text-ink-500 dark:text-ink-400 hover:text-amber-700 dark:hover:text-amber-300'
                    }`}
                  >
                    {m.disabled ? (
                      <Eye className="w-3 h-3" aria-hidden="true" />
                    ) : (
                      <EyeOff className="w-3 h-3" aria-hidden="true" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => moveBy(index, -1)}
                    disabled={index === 0}
                    aria-label={`Move ${m.id} up`}
                    title="Move up"
                    className="shrink-0 p-1 r-tag text-ink-500 dark:text-ink-400 hover:text-ink-900 dark:hover:text-paper-100 disabled:opacity-30 disabled:pointer-events-none transition-colors"
                  >
                    <ArrowUp className="w-3 h-3" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => moveBy(index, 1)}
                    disabled={index === models.length - 1}
                    aria-label={`Move ${m.id} down`}
                    title="Move down"
                    className="shrink-0 p-1 r-tag text-ink-500 dark:text-ink-400 hover:text-ink-900 dark:hover:text-paper-100 disabled:opacity-30 disabled:pointer-events-none transition-colors"
                  >
                    <ArrowDown className="w-3 h-3" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => removeModel(m.id)}
                    aria-label={`Remove model ${m.id}`}
                    title="Remove model"
                    className="shrink-0 p-1 r-tag text-ink-500 dark:text-ink-400 hover:text-red-600 transition-colors"
                  >
                    <Trash2 className="w-3 h-3" aria-hidden="true" />
                  </button>
                </div>
                <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                  <input
                    type="text"
                    value={m.displayName || ''}
                    onChange={(e) => updateModel(m.id, { displayName: e.target.value })}
                    placeholder="Display name (optional)"
                    aria-label={`Display name for ${m.id}`}
                    maxLength={120}
                    className="flex-1 h-8 px-2.5 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 text-xs focus:outline-none focus:border-accent-600"
                  />
                  <div className="flex flex-wrap items-center justify-end gap-1.5 shrink-0">
                    {m.logo ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={m.logo}
                        alt={`Logo preview for ${m.id}`}
                        className="h-8 w-8 rounded object-contain border border-paper-200 dark:border-ink-800 bg-paper-50 dark:bg-ink-950"
                      />
                    ) : (
                      <span
                        className="h-8 w-8 rounded border border-dashed border-paper-300 dark:border-ink-700 flex items-center justify-center text-ink-400"
                        aria-hidden="true"
                      >
                        <ImageIcon className="w-3.5 h-3.5" />
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        setLibraryOpenFor((cur) => (cur === m.id ? null : m.id))
                      }
                      disabled={logoLibrary.length === 0}
                      aria-label={`Choose a saved logo for ${m.id}`}
                      aria-expanded={libraryOpenFor === m.id}
                      title={
                        logoLibrary.length === 0
                          ? 'Upload a logo first to build the shared library'
                          : 'Reuse a logo from the library'
                      }
                      className="h-8 px-2 r-control border border-paper-300 dark:border-ink-700 hover:bg-paper-100 dark:hover:bg-ink-800 font-medium inline-flex items-center gap-1 text-[11px] disabled:opacity-40 disabled:cursor-default"
                    >
                      <Images className="w-3 h-3" aria-hidden="true" />
                      <span>Library</span>
                    </button>
                    <label className="cursor-pointer h-8 px-2 r-control border border-paper-300 dark:border-ink-700 hover:bg-paper-100 dark:hover:bg-ink-800 font-medium inline-flex items-center gap-1 text-[11px]">
                      <Upload className="w-3 h-3" aria-hidden="true" />
                      <span>{m.logo ? 'Change' : 'Logo'}</span>
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/gif"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          e.target.value = '';
                          void handleLogoUpload(m, file);
                        }}
                      />
                    </label>
                    {m.logo && (
                      <button
                        type="button"
                        onClick={() => updateModel(m.id, { logo: '', logoId: '' })}
                        aria-label={`Remove logo for ${m.id}`}
                        title="Remove logo"
                        className="h-8 w-8 inline-flex items-center justify-center r-control border border-paper-300 dark:border-ink-700 hover:bg-paper-100 dark:hover:bg-ink-800 text-ink-500"
                      >
                        <Trash2 className="w-3 h-3" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>
                {libraryOpenFor === m.id && logoLibrary.length > 0 && (
                  <div
                    data-testid="logo-library-picker"
                    className="r-control border border-paper-200 dark:border-ink-800 bg-paper-50 dark:bg-ink-950 p-2 space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2 text-[10px] text-ink-500 dark:text-ink-400">
                      <span>Saved logos — click one to reuse it (no re-upload needed)</span>
                      <button
                        type="button"
                        onClick={() => setLibraryOpenFor(null)}
                        className="underline hover:text-ink-900 dark:hover:text-paper-100"
                      >
                        Close
                      </button>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 max-h-40 overflow-y-auto">
                      {logoLibrary.map((entry) => {
                        const selected = m.logoId === entry.id && m.logo === entry.logo;
                        return (
                          <button
                            key={entry.id}
                            type="button"
                            onClick={() => assignLibraryLogo(m.id, entry)}
                            aria-label={`Use saved logo ${entry.name} for ${m.id}`}
                            title={entry.name}
                            className={`flex items-center gap-2 p-1.5 r-tag border text-left min-w-0 ${
                              selected
                                ? 'border-accent-600 bg-accent-50/60 dark:bg-accent-900/30'
                                : 'border-paper-200 dark:border-ink-800 hover:bg-paper-100 dark:hover:bg-ink-900'
                            }`}
                          >
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={entry.logo}
                              alt=""
                              className="h-7 w-7 rounded object-contain shrink-0 bg-paper-50 dark:bg-ink-950"
                            />
                            <span className="text-[10px] truncate">{entry.name}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
      <p className="text-[11px] text-ink-500 dark:text-ink-400">
        Drag the grip handle or use the arrow buttons to reorder models — this order is used in the
        chat model selector. Logos: PNG, JPG, WebP, or GIF (max 512 KB each, resized to 128 px).
        Uploaded logos are saved once in the shared logo library so other models can reuse them
        without re-uploading. The selected model is shown with its logo in the chat input, where
        users can switch between all models above.
      </p>
    </div>
  );
}
