'use client';

import { useMemo, useState } from 'react';
import {
  Image as ImageIcon,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import type { AiModelOption } from '@/lib/types';
import {
  MODEL_LOGO_MAX_BYTES,
  MODEL_LOGO_MIME_TYPES,
  isValidModelLogoDataUrl,
} from '@/lib/modelLogo';

interface Props {
  models: AiModelOption[];
  activeModel: string;
  fetchedModels: string[];
  manualInput: boolean;
  fetchingModels: boolean;
  notice: { ok: boolean; msg: string } | null;
  onChange: (models: AiModelOption[], activeModel: string) => void;
  onFetchModels: () => void;
  onManualInputChange: (manual: boolean) => void;
  onToast: (msg: string) => void;
}

export function ModelOptionsEditor({
  models,
  activeModel,
  fetchedModels,
  manualInput,
  fetchingModels,
  notice,
  onChange,
  onFetchModels,
  onManualInputChange,
  onToast,
}: Props) {
  const [search, setSearch] = useState('');
  const [manualId, setManualId] = useState('');

  const selectedIds = useMemo(() => new Set(models.map((m) => m.id)), [models]);
  const modelUsesSelect = fetchedModels.length > 0 && !manualInput;
  const filteredModels = useMemo(() => {
    const q = search.trim().toLowerCase();
    return fetchedModels.filter((m) => !q || m.toLowerCase().includes(q));
  }, [fetchedModels, search]);

  const commit = (nextModels: AiModelOption[], preferredActive?: string) => {
    const preferred =
      preferredActive && nextModels.some((m) => m.id === preferredActive)
        ? preferredActive
        : nextModels.some((m) => m.id === activeModel)
        ? activeModel
        : nextModels[0]?.id || '';
    onChange(nextModels, preferred);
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

  const handleLogoUpload = (modelId: string, file: File | null | undefined) => {
    if (!file) return;
    if (!(MODEL_LOGO_MIME_TYPES as readonly string[]).includes(file.type)) {
      onToast('Model logo must be a PNG, JPG, WebP, or GIF image.');
      return;
    }
    if (file.size > MODEL_LOGO_MAX_BYTES) {
      onToast('Model logo must be 512 KB or smaller.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      if (!isValidModelLogoDataUrl(result)) {
        onToast('Could not read that logo image.');
        return;
      }
      updateModel(modelId, { logo: result });
      onToast('Model logo ready — save to apply.');
    };
    reader.onerror = () => onToast('Could not read that logo image.');
    reader.readAsDataURL(file);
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
          models.map((m) => {
            const isActive = m.id === activeModel;
            return (
              <div
                key={m.id}
                className={`p-2.5 r-control border space-y-2 ${
                  isActive
                    ? 'border-accent-600 bg-accent-50/40 dark:bg-accent-900/20'
                    : 'border-paper-200 dark:border-ink-800 bg-paper-50/60 dark:bg-ink-950/60'
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <input
                    type="radio"
                    name="admin-active-model"
                    checked={isActive}
                    onChange={() => commit(models, m.id)}
                    aria-label={`Use ${m.id} as default model`}
                    title="Default model used by workspace features"
                    className="accent-[#2F5D50] shrink-0"
                  />
                  <span className="font-mono text-[11px] truncate flex-1 min-w-0">{m.id}</span>
                  {isActive && (
                    <span className="shrink-0 r-tag px-1.5 py-0.5 text-[10px] font-medium bg-accent-600 text-white">
                      Default
                    </span>
                  )}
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
                  <div className="flex items-center gap-1.5 shrink-0">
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
                    <label className="cursor-pointer h-8 px-2 r-control border border-paper-300 dark:border-ink-700 hover:bg-paper-100 dark:hover:bg-ink-800 font-medium inline-flex items-center gap-1 text-[11px]">
                      <Upload className="w-3 h-3" aria-hidden="true" />
                      <span>{m.logo ? 'Change' : 'Logo'}</span>
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/gif"
                        className="hidden"
                        onChange={(e) => {
                          handleLogoUpload(m.id, e.target.files?.[0]);
                          e.target.value = '';
                        }}
                      />
                    </label>
                    {m.logo && (
                      <button
                        type="button"
                        onClick={() => updateModel(m.id, { logo: '' })}
                        aria-label={`Remove logo for ${m.id}`}
                        title="Remove logo"
                        className="h-8 w-8 inline-flex items-center justify-center r-control border border-paper-300 dark:border-ink-700 hover:bg-paper-100 dark:hover:bg-ink-800 text-ink-500"
                      >
                        <Trash2 className="w-3 h-3" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
      <p className="text-[11px] text-ink-500 dark:text-ink-400">
        Logos: PNG, JPG, WebP, or GIF (max 512 KB each). The selected model is shown with its logo in the chat input, where users can switch between all models above.
      </p>
    </div>
  );
}
