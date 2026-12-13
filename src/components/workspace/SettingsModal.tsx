'use client';

import { useEffect, useMemo, useState } from 'react';
import { Database, Loader2, RefreshCw, Settings, ShieldCheck, Trash2, X } from 'lucide-react';
import { useWorkspaceStore } from '@/store/useWorkspaceStore';
import { AiConfig } from '@/lib/types';
import { CustomSelect, SelectOption } from '@/components/ui/CustomSelect';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';

interface Props {
  open: boolean;
  initialTab?: 'ai' | 'recipes' | 'mcp' | 'privacy';
  onClose: () => void;
  onToast: (msg: string) => void;
}

const MODELS_CACHE_KEY = 'folio:fetched-models:v1';

function normalizeEndpointKey(url: string): string {
  return url.trim().replace(/\/+$/, '').toLowerCase();
}

function loadCachedModels(endpointUrl: string): string[] {
  if (typeof window === 'undefined') return [];
  const key = normalizeEndpointKey(endpointUrl);
  if (!key) return [];
  try {
    const raw = window.localStorage.getItem(MODELS_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Record<string, string[]>;
    const list = parsed?.[key];
    return Array.isArray(list) ? list.filter((m) => typeof m === 'string' && m.trim().length > 0) : [];
  } catch {
    return [];
  }
}

function saveCachedModels(endpointUrl: string, models: string[]): void {
  if (typeof window === 'undefined') return;
  const key = normalizeEndpointKey(endpointUrl);
  if (!key) return;
  try {
    const raw = window.localStorage.getItem(MODELS_CACHE_KEY);
    const parsed = raw ? (JSON.parse(raw) as Record<string, string[]>) : {};
    window.localStorage.setItem(MODELS_CACHE_KEY, JSON.stringify({ ...parsed, [key]: models }));
  } catch {
    // ignore storage quota or private mode errors
  }
}

export function SettingsModal({ open, initialTab = 'ai', onClose, onToast }: Props) {
  const {
    aiConfig,
    saveAiConfig,
    recipes,
    addRecipe,
    deleteRecipe,
    clearWorkspace,
    dbConnected,
    dbError,
  } = useWorkspaceStore();

  const [tab, setTab] = useState<'ai' | 'recipes' | 'mcp' | 'privacy'>(initialTab);
  const [draft, setDraft] = useState<AiConfig>(aiConfig);
  const [testState, setTestState] = useState<{ ok: boolean; msg: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [recipeName, setRecipeName] = useState('');
  const [recipePrompt, setRecipePrompt] = useState('');
  const [addingRecipe, setAddingRecipe] = useState(false);
  const [fetchedModels, setFetchedModels] = useState<string[]>([]);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [reindexing, setReindexing] = useState(false);
  const [reindexMsg, setReindexMsg] = useState<string | null>(null);
  const [modelsNotice, setModelsNotice] = useState<{ ok: boolean; msg: string } | null>(null);
  const [manualModelInput, setManualModelInput] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [pendingDeleteRecipe, setPendingDeleteRecipe] = useState<{ id: string; name: string } | null>(null);

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setDraft(aiConfig);
      setTestState(null);
      setConfirmClear(false);
      setPendingDeleteRecipe(null);
      setModelsNotice(null);
      const cached = loadCachedModels(aiConfig.endpointUrl);
      setFetchedModels(cached);
      setManualModelInput(false);
    }
  }, [open, aiConfig, initialTab]);

  useEffect(() => {
    if (!open) return;
    const cached = loadCachedModels(draft.endpointUrl);
    setFetchedModels(cached);
    if (cached.length === 0) {
      setManualModelInput(false);
    }
  }, [open, draft.endpointUrl]);

  const modelOptions = useMemo<SelectOption[]>(() => {
    const opts: SelectOption[] = fetchedModels.map((m) => ({ value: m, label: m }));
    if (draft.model && !fetchedModels.includes(draft.model)) {
      opts.unshift({ value: draft.model, label: draft.model, badge: 'Current' });
    }
    return opts;
  }, [fetchedModels, draft.model]);

  if (!open) return null;

  const applyPreset = (preset: 'openai' | 'openrouter' | 'ollama' | 'lmstudio') => {
    if (preset === 'openai') {
      setDraft({
        ...draft,
        provider: 'custom',
        endpointUrl: 'https://api.openai.com/v1/chat/completions',
        model: 'gpt-4o-mini',
      });
    } else if (preset === 'openrouter') {
      setDraft({
        ...draft,
        provider: 'custom',
        endpointUrl: 'https://openrouter.ai/api/v1/chat/completions',
        model: 'anthropic/claude-3.5-sonnet',
      });
    } else if (preset === 'ollama') {
      setDraft({
        ...draft,
        provider: 'local',
        endpointUrl: 'http://localhost:11434/v1/chat/completions',
        model: 'llama3.2',
        apiKey: '',
      });
    } else {
      setDraft({
        ...draft,
        provider: 'local',
        endpointUrl: 'http://localhost:1234/v1/chat/completions',
        model: 'local-model',
        apiKey: '',
      });
    }
  };

  const handleReindex = async () => {
    setReindexing(true);
    setReindexMsg(null);
    try {
      const res = await fetch('/api/ai/reindex', { method: 'POST' });
      const data = await res.json();
      if (res.ok && data.ok) {
        setReindexMsg(
          `Indexed ${data.notesIndexed} note(s) into ${data.chunksCreated} searchable chunks (${data.embeddingsCreated} vector embeddings).`
        );
      } else {
        setReindexMsg(data.error || 'Could not re-index search.');
      }
    } catch {
      setReindexMsg('Network error while re-indexing notes.');
    } finally {
      setReindexing(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    setTestState(null);
    try {
      const res = await fetch('/api/ai/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ aiConfig: draft }),
      });
      const data = (await res.json()) as { ok: boolean; message: string };
      setTestState({ ok: data.ok, msg: data.message });
    } catch {
      setTestState({ ok: false, msg: 'Failed to reach /api/ai/test.' });
    } finally {
      setTesting(false);
    }
  };

  const handleFetchModels = async () => {
    setFetchingModels(true);
    setModelsNotice(null);
    try {
      const res = await fetch('/api/ai/models', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ aiConfig: draft }),
      });
      const data = (await res.json()) as { ok: boolean; models: string[]; message: string };
      if (data.ok && data.models.length > 0) {
        saveCachedModels(draft.endpointUrl, data.models);
        setFetchedModels(data.models);
        setManualModelInput(false);
        if (!draft.model || !data.models.includes(draft.model)) {
          setDraft((prev) => ({ ...prev, model: data.models[0] }));
        }
        setModelsNotice({ ok: true, msg: data.message });
      } else {
        setModelsNotice({ ok: false, msg: data.message || 'No models found.' });
      }
    } catch {
      setModelsNotice({ ok: false, msg: 'Could not reach model list endpoint.' });
    } finally {
      setFetchingModels(false);
    }
  };

  const mcpJson = JSON.stringify(
    {
      mcpServers: {
        'folio-notes': {
          command: 'npx',
          args: ['-y', 'folio-mcp-server', '--db', 'postgresql://folio:folio_dev_password@localhost:5432/folio'],
        },
      },
    },
    null,
    2
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center px-4 bg-black/45 animate-backdrop-in">
      <div className="w-full max-w-2xl max-h-[86vh] flex flex-col r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 shadow-2xl overflow-hidden animate-dialog-in">
        <div className="h-12 px-5 flex items-center justify-between border-b border-paper-200 dark:border-ink-800 shrink-0">
          <div className="flex items-center gap-2">
            <Settings className="w-4 h-4 text-accent-600 dark:text-emerald-400" />
            <h3 className="text-sm font-semibold">Workspace &amp; AI Settings</h3>
          </div>
          <button
            onClick={onClose}
            className="p-1 r-control text-ink-500 hover:bg-paper-100 dark:hover:bg-ink-800"
            aria-label="Close settings"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex flex-1 min-h-0 flex-col sm:flex-row">
          <div className="sm:w-44 shrink-0 p-2.5 border-b sm:border-b-0 sm:border-r border-paper-200 dark:border-ink-800 bg-paper-50 dark:bg-ink-950/60 flex sm:flex-col gap-1 overflow-x-auto">
            {([
              ['ai', 'AI & Endpoints'],
              ['recipes', 'AI Recipes'],
              ['mcp', 'MCP & Integrations'],
              ['privacy', 'Privacy & Data'],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                onClick={() => setTab(key)}
                className={`px-2.5 py-1.5 r-control text-left text-xs font-medium whitespace-nowrap ${
                  tab === key
                    ? 'bg-paper-200 dark:bg-ink-800 text-ink-950 dark:text-paper-50'
                    : 'text-ink-600 dark:text-ink-400 hover:bg-paper-200/60 dark:hover:bg-ink-800/60'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex-1 overflow-y-auto p-5 text-xs space-y-4">
            {tab === 'ai' && (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  setSaving(true);
                  const ok = await saveAiConfig(draft);
                  setSaving(false);
                  if (ok) {
                    onClose();
                    onToast('AI settings saved');
                  } else {
                    onToast('Failed to save AI settings');
                  }
                }}
                className="space-y-4"
              >
                <div>
                  <label className="block font-semibold mb-1.5">AI Provider Mode</label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {([
                      ['local', 'Local Endpoint', 'Ollama, LM Studio, vLLM, or LocalAI'],
                      ['custom', 'Custom HTTPS', 'OpenAI, OpenRouter, or custom gateway'],
                    ] as const).map(([val, title, desc]) => (
                      <label
                        key={val}
                        className={`cursor-pointer r-control border p-2.5 flex items-start gap-2 ${
                          draft.provider === val
                            ? 'border-accent-600 bg-accent-50/60 dark:bg-accent-900/30'
                            : 'border-paper-200 dark:border-ink-800'
                        }`}
                      >
                        <input
                          type="radio"
                          checked={draft.provider === val}
                          onChange={() => setDraft({ ...draft, provider: val })}
                          className="mt-0.5 accent-[#2F5D50]"
                        />
                        <div>
                          <div className="font-medium">{title}</div>
                          <div className="text-[11px] text-ink-500 dark:text-ink-400">{desc}</div>
                        </div>
                      </label>
                    ))}
                  </div>
                </div>

                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="font-semibold">Chat Completions Endpoint URL</label>
                    <div className="flex items-center gap-1">
                      {(['ollama', 'lmstudio', 'openai', 'openrouter'] as const).map((p) => (
                        <button
                          key={p}
                          type="button"
                          onClick={() => applyPreset(p)}
                          className="r-tag px-2 py-0.5 text-[10px] bg-paper-100 dark:bg-ink-800 hover:bg-paper-200 dark:hover:bg-ink-700"
                        >
                          {p === 'lmstudio'
                            ? 'LM Studio'
                            : p === 'openrouter'
                            ? 'OpenRouter'
                            : p === 'openai'
                            ? 'OpenAI'
                            : 'Ollama'}
                        </button>
                      ))}
                    </div>
                  </div>
                  <input
                    type="text"
                    required
                    value={draft.endpointUrl}
                    onChange={(e) => setDraft({ ...draft, endpointUrl: e.target.value })}
                    placeholder="http://localhost:11434/v1/chat/completions"
                    className="w-full h-9 px-3 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 font-mono text-[11px] focus:outline-none"
                  />

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <label className="font-semibold">Model</label>
                        <div className="flex items-center gap-2">
                          {fetchedModels.length > 0 && (
                            <button
                              type="button"
                              onClick={() => setManualModelInput((v) => !v)}
                              className="text-[10px] text-ink-500 hover:text-ink-900 dark:hover:text-paper-100 underline"
                            >
                              {manualModelInput ? 'Pick from list' : 'Type manually'}
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={fetchingModels}
                            aria-busy={fetchingModels}
                            onClick={handleFetchModels}
                            className="inline-flex items-center gap-1 r-tag px-1.5 py-0.5 text-[10px] font-medium bg-paper-100 dark:bg-ink-800 hover:bg-paper-200 dark:hover:bg-ink-700 text-ink-700 dark:text-paper-200 disabled:opacity-50"
                          >
                            {fetchingModels ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <RefreshCw className="w-3 h-3" />
                            )}
                            <span>Fetch Models</span>
                          </button>
                        </div>
                      </div>
                      {fetchedModels.length > 0 && !manualModelInput ? (
                        <CustomSelect
                          value={draft.model}
                          onChange={(v) => setDraft((prev) => ({ ...prev, model: v }))}
                          size="md"
                          fullWidth
                          searchable={modelOptions.length > 8}
                          searchPlaceholder="Filter models..."
                          ariaLabel="Select AI model"
                          options={modelOptions}
                        />
                      ) : (
                        <input
                          type="text"
                          required
                          value={draft.model}
                          onChange={(e) => setDraft((prev) => ({ ...prev, model: e.target.value }))}
                          placeholder="llama3.2 or gpt-4o-mini"
                          className="w-full h-9 px-3 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 font-mono text-[11px] focus:outline-none"
                        />
                      )}
                      {modelsNotice && (
                        <p className={`mt-1 text-[10px] ${modelsNotice.ok ? 'text-accent-700 dark:text-emerald-300' : 'text-amber-700 dark:text-amber-300'}`}>
                          {modelsNotice.msg}
                        </p>
                      )}
                    </div>
                    <div>
                      <label className="block font-semibold mb-1">API Key (optional for local)</label>
                      <input
                        type="password"
                        value={draft.apiKey}
                        onChange={(e) => setDraft({ ...draft, apiKey: e.target.value })}
                        placeholder="sk-..."
                        className="w-full h-9 px-3 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 font-mono text-[11px] focus:outline-none"
                      />
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <div className="flex justify-between mb-1">
                      <label className="font-semibold">Temperature</label>
                      <span className="font-mono tabular-nums text-ink-500">{draft.temperature}</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.1}
                      value={draft.temperature}
                      onChange={(e) => setDraft({ ...draft, temperature: Number(e.target.value) })}
                      className="w-full accent-[#2F5D50]"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold mb-1">Response Style</label>
                    <CustomSelect
                      value={draft.tone}
                      onChange={(v) => setDraft({ ...draft, tone: v as AiConfig['tone'] })}
                      size="md"
                      fullWidth
                      ariaLabel="Response Style"
                      options={[
                        { value: 'concise', label: 'Concise & Editorial', description: 'Tight prose, minimal fluff' },
                        { value: 'executive', label: 'Executive Brief', description: 'Decisions & top-line takeaways' },
                        { value: 'detailed', label: 'Detailed Technical', description: 'Thorough steps & edge cases' },
                      ]}
                    />
                  </div>
                </div>

                <div>
                  <label className="block font-semibold mb-1">Custom System Prompt</label>
                  <textarea
                    rows={3}
                    value={draft.systemPrompt}
                    onChange={(e) => setDraft({ ...draft, systemPrompt: e.target.value })}
                    className="w-full p-2.5 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 leading-relaxed focus:outline-none"
                  />
                </div>

                {testState && (
                  <div
                    className={`p-2.5 r-control border text-[11px] ${
                      testState.ok
                        ? 'border-accent-600/30 bg-accent-50 dark:bg-accent-900/30 text-accent-700 dark:text-emerald-300'
                        : 'border-amber-300 bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-200'
                    }`}
                  >
                    {testState.msg}
                  </div>
                )}

                {reindexMsg && (
                  <div className="p-2.5 r-control border border-paper-200 dark:border-ink-700 bg-paper-50 dark:bg-ink-950 text-[11px] text-ink-600 dark:text-paper-300">
                    {reindexMsg}
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-paper-200 dark:border-ink-800">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleTest}
                      disabled={testing}
                      aria-busy={testing}
                      className="h-8 px-3 r-control border border-paper-300 dark:border-ink-700 hover:bg-paper-100 dark:hover:bg-ink-800 font-medium inline-flex items-center gap-1.5 disabled:opacity-60"
                    >
                      {testing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      <span>{testing ? 'Testing' : 'Test Connection'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleReindex}
                      disabled={reindexing}
                      aria-busy={reindexing}
                      className="h-8 px-3 r-control border border-paper-300 dark:border-ink-700 hover:bg-paper-100 dark:hover:bg-ink-800 font-medium inline-flex items-center gap-1.5 disabled:opacity-60"
                    >
                      {reindexing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      <span>{reindexing ? 'Indexing' : 'Re-index Search'}</span>
                    </button>
                  </div>
                  <button
                    type="submit"
                    disabled={saving}
                    aria-busy={saving}
                    className="h-8 px-4 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 font-medium inline-flex items-center gap-1.5 disabled:opacity-60"
                  >
                    {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>{saving ? 'Saving' : 'Save AI Settings'}</span>
                  </button>
                </div>
              </form>
            )}

            {tab === 'recipes' && (
              <div className="space-y-4">
                {recipes.length === 0 ? (
                  <div className="p-4 r-panel border border-dashed border-paper-300 dark:border-ink-700 text-center text-ink-500">
                    No AI recipes saved yet. Add your first reusable prompt below.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {recipes.map((r) => (
                      <div
                        key={r.id}
                        className="p-3 r-control border border-paper-200 dark:border-ink-800 flex items-start justify-between gap-2"
                      >
                        <div>
                          <div className="font-semibold">{r.name}</div>
                          <div className="text-[11px] text-ink-500 dark:text-ink-400 mt-0.5">{r.prompt}</div>
                        </div>
                        <button
                          onClick={() => setPendingDeleteRecipe({ id: r.id, name: r.name })}
                          className="p-1 r-control text-ink-400 hover:text-red-600"
                          aria-label="Delete recipe"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!recipeName.trim() || !recipePrompt.trim() || addingRecipe) return;
                    setAddingRecipe(true);
                    const ok = await addRecipe(recipeName.trim(), recipePrompt.trim());
                    setAddingRecipe(false);
                    if (ok) {
                      setRecipeName('');
                      setRecipePrompt('');
                      onToast('Recipe saved');
                    } else {
                      onToast('Failed to save recipe');
                    }
                  }}
                  className="p-3.5 r-panel bg-paper-50 dark:bg-ink-950 border border-paper-200 dark:border-ink-800 space-y-2.5"
                >
                  <div className="font-semibold">Add Custom Recipe</div>
                  <input
                    type="text"
                    required
                    value={recipeName}
                    onChange={(e) => setRecipeName(e.target.value)}
                    placeholder="Recipe name (e.g. Executive Summary, Sprint Retro)"
                    className="w-full h-8 px-2.5 r-control bg-white dark:bg-ink-900 border border-paper-300 dark:border-ink-700"
                  />
                  <textarea
                    rows={2}
                    required
                    value={recipePrompt}
                    onChange={(e) => setRecipePrompt(e.target.value)}
                    placeholder="Instruction prompt sent to your configured AI endpoint..."
                    className="w-full p-2.5 r-control bg-white dark:bg-ink-900 border border-paper-300 dark:border-ink-700"
                  />
                  <button
                    type="submit"
                    disabled={addingRecipe}
                    aria-busy={addingRecipe}
                    className="h-7 px-3 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 font-medium inline-flex items-center gap-1.5 disabled:opacity-60"
                  >
                    {addingRecipe && <Loader2 className="w-3 h-3 animate-spin" />}
                    <span>Add Recipe</span>
                  </button>
                </form>
              </div>
            )}

            {tab === 'mcp' && (
              <div className="r-panel border border-paper-200 dark:border-ink-800 p-3.5 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-semibold">MCP Server Configuration</span>
                  <button
                    onClick={() => {
                      navigator.clipboard?.writeText(mcpJson);
                      onToast('MCP JSON copied');
                    }}
                    className="text-[11px] font-medium text-accent-600 dark:text-emerald-400 hover:underline"
                  >
                    Copy JSON
                  </button>
                </div>
                <p className="text-[11px] text-ink-500 dark:text-ink-400">
                  Connect external AI tools like Claude Desktop or Cursor to your Folio notes.
                </p>
                <pre className="p-2.5 r-control bg-paper-50 dark:bg-ink-950 border border-paper-200 dark:border-ink-800 font-mono text-[11px] overflow-x-auto">
                  {mcpJson}
                </pre>
              </div>
            )}

            {tab === 'privacy' && (
              <div className="space-y-4">
                <div className="r-panel border border-paper-200 dark:border-ink-800 p-3.5 space-y-2">
                  <div className="font-semibold flex items-center gap-1.5">
                    <Database className="w-4 h-4 text-accent-600 dark:text-emerald-400" />
                    Storage Status
                  </div>
                  <p className="text-[11px] text-ink-600 dark:text-ink-400 leading-relaxed">
                    {dbConnected
                      ? 'Connected. Your notes, notebooks, transcripts, saved versions, and settings are synced automatically.'
                      : dbError || 'Not connected to storage.'}
                  </p>
                </div>

                <div className="r-panel border border-paper-200 dark:border-ink-800 p-3.5 space-y-2">
                  <div className="font-semibold flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4 text-accent-600 dark:text-emerald-400" />
                    Private AI Connections
                  </div>
                  <p className="text-[11px] text-ink-600 dark:text-ink-400 leading-relaxed">
                    Your AI requests go directly to the provider or local model you choose—never shared with third parties.
                  </p>
                </div>

                <div className="r-panel border border-paper-200 dark:border-ink-800 p-3.5 flex items-center justify-between gap-3">
                  <div>
                    <div className="font-semibold">Clear All Workspace Data</div>
                    <div className="text-[11px] text-ink-500 dark:text-ink-400">
                      Permanently delete all your notebooks, notes, transcripts, saved versions, and recipes.
                    </div>
                  </div>
                  <button
                    onClick={() => setConfirmClear(true)}
                    className="h-8 px-3 shrink-0 r-control border border-red-300 dark:border-red-900 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 font-medium"
                  >
                    Clear Data
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={confirmClear}
        title="Clear All Workspace Data?"
        description="This will permanently delete all your notebooks, notes, transcripts, saved versions, and recipes. This cannot be undone."
        confirmLabel="Clear Everything"
        danger
        onCancel={() => setConfirmClear(false)}
        onConfirm={async () => {
          setConfirmClear(false);
          const ok = await clearWorkspace();
          if (ok) {
            onClose();
            onToast('All workspace data cleared');
          } else {
            onToast('Failed to clear workspace data');
          }
        }}
      />

      <ConfirmDialog
        open={Boolean(pendingDeleteRecipe)}
        title="Delete AI Recipe?"
        description={`Remove "${pendingDeleteRecipe?.name ?? ''}" from your saved AI recipes?`}
        confirmLabel="Delete Recipe"
        danger
        onCancel={() => setPendingDeleteRecipe(null)}
        onConfirm={async () => {
          if (!pendingDeleteRecipe) return;
          const target = pendingDeleteRecipe;
          setPendingDeleteRecipe(null);
          await deleteRecipe(target.id);
          onToast(`Deleted recipe "${target.name}"`);
        }}
      />
    </div>
  );
}
