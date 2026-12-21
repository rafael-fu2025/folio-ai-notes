'use client';

import { useEffect, useState } from 'react';
import { Database, Loader2, Lock, MicOff, Settings, ShieldCheck, Trash2, X } from 'lucide-react';
import { WORKSPACE_TIERS, normalizeTier } from '@/lib/tiers';
import { useWorkspaceStore } from '@/store/useWorkspaceStore';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';

interface Props {
  open: boolean;
  initialTab?: 'recipes' | 'mcp' | 'privacy';
  onClose: () => void;
  onToast: (msg: string) => void;
}

export function SettingsModal({ open, initialTab = 'recipes', onClose, onToast }: Props) {
  const {
    recipes,
    addRecipe,
    deleteRecipe,
    clearWorkspace,
    user,
    dbConnected,
    dbError,
  } = useWorkspaceStore();

  const [tab, setTab] = useState<'recipes' | 'mcp' | 'privacy'>(initialTab);
  const [recipeName, setRecipeName] = useState('');
  const [recipePrompt, setRecipePrompt] = useState('');
  const [addingRecipe, setAddingRecipe] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [pendingDeleteRecipe, setPendingDeleteRecipe] = useState<{ id: string; name: string } | null>(null);
  const [autoDeleteAudio, setAutoDeleteAudio] = useState<boolean>(true);

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setConfirmClear(false);
      setPendingDeleteRecipe(null);
      if (typeof window !== 'undefined') {
        const raw = window.localStorage.getItem('folio:auto-delete-audio');
        setAutoDeleteAudio(raw === null ? true : raw === 'true');
      }
    }
  }, [open, initialTab]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const mcpJson = JSON.stringify(
    {
      mcpServers: {
        'folio-notes': {
          command: 'npx',
          args: ['-y', 'folio-mcp-server', '--db', 'postgresql://<user>:<password>@<host>:5432/<db>'],
        },
      },
    },
    null,
    2
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center px-4 bg-black/45 animate-backdrop-in"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-modal-title"
        className="w-full max-w-2xl max-h-[86vh] flex flex-col r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 shadow-2xl overflow-hidden animate-dialog-in"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="h-12 px-5 flex items-center justify-between border-b border-paper-200 dark:border-ink-800 shrink-0">
          <div className="flex items-center gap-2">
            <Settings className="w-4 h-4 text-accent-600 dark:text-emerald-400" />
            <h3 id="settings-modal-title" className="text-sm font-semibold">Workspace Settings</h3>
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
                    placeholder="Instruction prompt for your notes..."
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
                  Connect external AI tools like Claude Desktop or Cursor to your Folio notes. Replace the placeholders with your own{' '}
                  <code className="font-mono">DATABASE_URL</code> connection details — never commit real credentials.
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
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-semibold flex items-center gap-1.5">
                      <ShieldCheck className="w-4 h-4 text-accent-600 dark:text-emerald-400" />
                      Managed AI &amp; Workspace Tier
                    </div>
                    <span className="r-tag px-2 py-0.5 text-[10px] font-semibold bg-accent-50 dark:bg-accent-900/40 text-accent-700 dark:text-emerald-300">
                      {WORKSPACE_TIERS[normalizeTier(user?.tier)].label} Plan
                    </span>
                  </div>
                  <p className="text-[11px] text-ink-600 dark:text-ink-400 leading-relaxed">
                    AI providers and models are configured centrally by your workspace administrator. {WORKSPACE_TIERS[normalizeTier(user?.tier)].description}
                  </p>
                </div>

                <div className="r-panel border border-paper-200 dark:border-ink-800 p-3.5 flex items-center justify-between gap-3">
                  <div>
                    <div className="font-semibold flex items-center gap-1.5">
                      <MicOff className="w-4 h-4 text-accent-600 dark:text-emerald-400" />
                      Auto-Delete Raw Meeting Audio
                    </div>
                    <div className="text-[11px] text-ink-500 dark:text-ink-400 mt-0.5">
                      Automatically discard raw audio recordings after live transcription is saved to your note.
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={autoDeleteAudio}
                    onClick={() => {
                      const next = !autoDeleteAudio;
                      setAutoDeleteAudio(next);
                      if (typeof window !== 'undefined') {
                        window.localStorage.setItem('folio:auto-delete-audio', String(next));
                      }
                      onToast(next ? 'Raw meeting audio will auto-delete after transcription' : 'Raw meeting audio will be kept for playback');
                    }}
                    className={`w-10 h-5 rounded-full shrink-0 transition-colors p-0.5 ${
                      autoDeleteAudio ? 'bg-accent-600' : 'bg-paper-300 dark:bg-ink-700'
                    }`}
                  >
                    <span
                      className={`block w-4 h-4 rounded-full bg-white shadow transition-transform ${
                        autoDeleteAudio ? 'translate-x-5' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>

                <div className="r-panel border border-paper-200 dark:border-ink-800 p-3.5 space-y-1.5">
                  <div className="font-semibold flex items-center gap-1.5">
                    <Lock className="w-4 h-4 text-accent-600 dark:text-emerald-400" />
                    Per-Note Privacy Locks
                  </div>
                  <p className="text-[11px] text-ink-600 dark:text-ink-400 leading-relaxed">
                    Click the lock icon in any note header to exclude that note from AI chat, summaries, and semantic search indexing.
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
