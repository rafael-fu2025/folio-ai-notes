'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  Archive,
  ArrowUp,
  AudioLines,
  CalendarDays,
  CheckSquare,
  Download,
  Feather,
  FileText,
  Folder,
  GitFork,
  History,
  Menu,
  Mic,
  Moon,
  Pin,
  Plus,
  Search,
  Settings,
  Sparkles,
  Sun,
  Trash2,
  Upload,
  Wand2,
  X,
} from 'lucide-react';
import { useWorkspaceStore } from '@/store/useWorkspaceStore';
import {
  extractHeadings,
  extractTasks,
  extractWikiLinks,
  formatRelativeTime,
  getWordCount,
} from '@/lib/parsers/noteParser';
import {
  buildActionProposals,
  buildEnhanceBlocks,
  generateNoteSummary,
} from '@/lib/ai/engine';
import { AiCitation, NoteType } from '@/lib/types';
import { KnowledgeGraph } from '@/components/workspace/KnowledgeGraph';
import { SettingsModal } from '@/components/workspace/SettingsModal';

export function FolioWorkspace() {
  const store = useWorkspaceStore();
  const [mounted, setMounted] = useState(false);
  const [aiTab, setAiTab] = useState<'ask' | 'brief' | 'actions' | 'outline'>('ask');
  const [aiInput, setAiInput] = useState('');
  const [aiLoading, setAiLoading] = useState(false);
  const [activeCitation, setActiveCitation] = useState<AiCitation | null>(null);
  const [recipeOutput, setRecipeOutput] = useState<{ title: string; text: string } | null>(null);
  const [transcriptOpen, setTranscriptOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteQuery, setPaletteQuery] = useState('');
  const [leftDrawer, setLeftDrawer] = useState(false);
  const [aiDrawer, setAiDrawer] = useState(false);
  const [newTag, setNewTag] = useState('');
  const [taskFilter, setTaskFilter] = useState<'open' | 'completed' | 'all'>('open');
  const [taskOwner, setTaskOwner] = useState('all');
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', store.darkMode);
  }, [store.darkMode]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      } else if (e.key === 'Escape') {
        setPaletteOpen(false);
        setSettingsOpen(false);
        setHistoryOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 2200);
  };

  const activeNotes = useMemo(() => store.notes.filter((n) => !n.archived), [store.notes]);
  const activeNote = useMemo(
    () => store.notes.find((n) => n.id === store.activeNoteId) ?? null,
    [store.notes, store.activeNoteId]
  );

  const filteredNotes = useMemo(() => {
    let list = store.notes.filter((n) => {
      if (store.view === 'archive') return n.archived;
      if (n.archived) return false;
      if (store.view === 'pinned') return n.pinned;
      if (store.view === 'transcripts') return n.hasTranscript || n.transcript.length > 0;
      if (store.view === 'daily') return n.type === 'Daily';
      if (store.view.startsWith('folder:')) return n.folder === store.view.slice(7);
      return true;
    });
    if (store.activeTag) list = list.filter((n) => n.tags.includes(store.activeTag!));
    const q = store.searchQuery.trim().toLowerCase();
    if (q) {
      list = list.filter(
        (n) =>
          n.title.toLowerCase().includes(q) ||
          n.content.toLowerCase().includes(q) ||
          n.tags.some((t) => t.toLowerCase().includes(q))
      );
    }
    return [...list].sort((a, b) => {
      if (a.pinned !== b.pinned && store.view !== 'archive') return a.pinned ? -1 : 1;
      if (store.sortBy === 'title') return a.title.localeCompare(b.title);
      if (store.sortBy === 'created') return b.createdAt - a.createdAt;
      return b.updatedAt - a.updatedAt;
    });
  }, [store.notes, store.view, store.activeTag, store.searchQuery, store.sortBy]);

  const allTags = useMemo(() => {
    const set = new Set<string>();
    activeNotes.forEach((n) => n.tags.forEach((t) => set.add(t)));
    return Array.from(set).sort();
  }, [activeNotes]);

  const openTasksTotal = useMemo(
    () => activeNotes.reduce((acc, n) => acc + extractTasks(n.content).filter((t) => !t.done).length, 0),
    [activeNotes]
  );

  const totalLinks = useMemo(
    () => activeNotes.reduce((acc, n) => acc + extractWikiLinks(n.content).length, 0),
    [activeNotes]
  );

  const allOwners = useMemo(() => {
    const set = new Set<string>();
    activeNotes.forEach((n) => extractTasks(n.content).forEach((t) => t.owner && set.add(t.owner)));
    return Array.from(set).sort();
  }, [activeNotes]);

  const incomingBacklinks = useMemo(() => {
    if (!activeNote) return [];
    return activeNotes.filter(
      (n) =>
        n.id !== activeNote.id &&
        extractWikiLinks(n.content).some((l) => l.toLowerCase() === activeNote.title.toLowerCase())
    );
  }, [activeNotes, activeNote]);

  const submitAiQuestion = async (promptText: string) => {
    const q = promptText.trim();
    if (!q || aiLoading) return;
    store.pushAiMessage({ role: 'user', text: q });
    setAiLoading(true);
    try {
      const scopeNotes = store.aiScope === 'note' ? (activeNote ? [activeNote] : []) : activeNotes;
      const res = await fetch('/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          question: q,
          scope: store.aiScope,
          activeNote,
          scopeNotes,
          aiConfig: store.aiConfig,
        }),
      });
      const data = await res.json();
      store.pushAiMessage({
        role: 'assistant',
        text: data.text || 'No response.',
        citations: data.citations || [],
        insertable: data.insertable || null,
        notice: data.notice || null,
      });
    } catch {
      store.pushAiMessage({ role: 'assistant', text: 'Failed to reach /api/ai/chat.' });
    } finally {
      setAiLoading(false);
    }
  };

  const runRecipe = async (recipeId: string) => {
    const recipe = store.recipes.find((r) => r.id === recipeId);
    if (!recipe || !activeNote) return;
    try {
      const res = await fetch('/api/ai/recipe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ recipe, note: activeNote, aiConfig: store.aiConfig }),
      });
      const data = await res.json();
      setRecipeOutput({ title: recipe.name, text: data.text || '' });
    } catch {
      showToast('Failed to run recipe');
    }
  };

  if (!mounted) {
    return <div className="h-full w-full bg-paper-50 dark:bg-ink-950" />;
  }

  return (
    <div className="flex h-full w-full overflow-hidden relative">
      {(leftDrawer || aiDrawer) && (
        <div
          onClick={() => {
            setLeftDrawer(false);
            setAiDrawer(false);
          }}
          className="fixed inset-0 bg-black/40 z-30 xl:hidden"
        />
      )}

      {/* LEFT SIDEBAR */}
      <aside
        className={`fixed lg:static inset-y-0 left-0 z-40 w-56 shrink-0 flex flex-col bg-paper-100 dark:bg-ink-900 border-r border-paper-200 dark:border-ink-800 transition-transform duration-200 ${
          leftDrawer ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
        }`}
      >
        <div className="h-12 px-3 flex items-center justify-between border-b border-paper-200 dark:border-ink-800 shrink-0">
          <div className="flex items-center gap-2">
            <div className="w-6 h-6 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 flex items-center justify-center">
              <Feather className="w-3.5 h-3.5" />
            </div>
            <span className="font-semibold text-sm tracking-tight">Folio</span>
            <span className="r-tag text-[10px] font-medium px-1.5 py-0.5 bg-paper-200 dark:bg-ink-800 text-ink-600 dark:text-ink-400">
              Notes
            </span>
          </div>
          <button onClick={() => setLeftDrawer(false)} className="lg:hidden p-1 r-control text-ink-500">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-2.5 space-y-1.5 shrink-0">
          <button
            onClick={() => {
              store.createNote();
              setLeftDrawer(false);
              showToast('New note created');
            }}
            className="w-full flex items-center justify-center gap-1.5 h-8 px-2.5 r-control bg-ink-900 hover:bg-ink-800 dark:bg-paper-100 dark:hover:bg-paper-200 text-paper-50 dark:text-ink-950 text-xs font-medium"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New Note</span>
          </button>
          <button
            onClick={() => setPaletteOpen(true)}
            className="w-full flex items-center justify-between h-8 px-2.5 r-control bg-paper-50 dark:bg-ink-950 border border-paper-200 dark:border-ink-800 text-xs text-ink-500"
          >
            <span className="flex items-center gap-2">
              <Search className="w-3.5 h-3.5" />
              <span>Quick search...</span>
            </span>
            <kbd className="r-tag px-1.5 py-0.5 text-[10px] font-mono bg-paper-100 dark:bg-ink-800">⌘K</kbd>
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto px-2.5 py-1 space-y-4">
          <div className="space-y-0.5">
            {([
              ['daily', 'Daily Note', CalendarDays, 'Today'],
              ['all', 'All Notes', FileText, activeNotes.length],
              ['pinned', 'Pinned', Pin, activeNotes.filter((n) => n.pinned).length],
              ['tasks', 'Action Items', CheckSquare, openTasksTotal],
              ['transcripts', 'Transcripts', Mic, activeNotes.filter((n) => n.hasTranscript || n.transcript.length > 0).length],
              ['graph', 'Knowledge Graph', GitFork, totalLinks],
              ['archive', 'Archive', Archive, store.notes.filter((n) => n.archived).length],
            ] as const).map(([v, label, Icon, count]) => {
              const active = store.view === v && !store.activeTag;
              return (
                <button
                  key={v}
                  onClick={() => {
                    if (v === 'daily') store.openOrCreateDailyNote();
                    else store.setView(v);
                    setLeftDrawer(false);
                  }}
                  className={`w-full flex items-center justify-between px-2.5 py-1.5 r-control text-xs font-medium ${
                    active
                      ? 'bg-paper-200 dark:bg-ink-800 text-ink-950 dark:text-paper-50'
                      : 'text-ink-600 dark:text-ink-400 hover:bg-paper-200/60 dark:hover:bg-ink-800/60'
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <Icon className="w-3.5 h-3.5" />
                    <span>{label}</span>
                  </span>
                  <span className="tabular-nums text-[11px] opacity-70">{count}</span>
                </button>
              );
            })}
          </div>

          <div>
            <div className="px-2.5 mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-ink-500">Notebooks</div>
            <div className="space-y-0.5">
              {store.folders.map((folder) => {
                const v = `folder:${folder}` as const;
                const active = store.view === v;
                return (
                  <button
                    key={folder}
                    onClick={() => {
                      store.setView(v);
                      setLeftDrawer(false);
                    }}
                    className={`w-full flex items-center justify-between px-2.5 py-1.5 r-control text-xs font-medium ${
                      active
                        ? 'bg-paper-200 dark:bg-ink-800 text-ink-950 dark:text-paper-50'
                        : 'text-ink-600 dark:text-ink-400 hover:bg-paper-200/60 dark:hover:bg-ink-800/60'
                    }`}
                  >
                    <span className="flex items-center gap-2 truncate">
                      <Folder className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">{folder}</span>
                    </span>
                    <span className="tabular-nums text-[11px] opacity-70">
                      {activeNotes.filter((n) => n.folder === folder).length}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between px-2.5 mb-1.5">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-ink-500">Tags</span>
              {store.activeTag && (
                <button onClick={() => store.setActiveTag(null)} className="text-[11px] text-accent-600 dark:text-emerald-400 hover:underline">
                  Clear
                </button>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5 px-2">
              {allTags.map((tag) => (
                <button
                  key={tag}
                  onClick={() => store.setActiveTag(store.activeTag === tag ? null : tag)}
                  className={`r-tag px-2 py-0.5 text-[11px] font-medium border ${
                    store.activeTag === tag
                      ? 'bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 border-transparent'
                      : 'bg-paper-50 dark:bg-ink-950 text-ink-600 dark:text-ink-400 border-paper-200 dark:border-ink-800'
                  }`}
                >
                  #{tag}
                </button>
              ))}
            </div>
          </div>
        </nav>

        <div className="p-2.5 border-t border-paper-200 dark:border-ink-800 flex items-center justify-between shrink-0">
          <button
            onClick={() => setSettingsOpen(true)}
            className="flex items-center gap-1.5 px-2 py-1.5 r-control text-xs font-medium text-ink-700 dark:text-paper-200 hover:bg-paper-200 dark:hover:bg-ink-800"
          >
            <Settings className="w-3.5 h-3.5" />
            <span>Settings</span>
          </button>
          <div className="flex items-center gap-0.5">
            <button onClick={store.toggleDarkMode} className="p-1.5 r-control text-ink-600 dark:text-ink-400 hover:bg-paper-200 dark:hover:bg-ink-800" aria-label="Toggle theme">
              {store.darkMode ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            </button>
            <button
              onClick={() => {
                const blob = new Blob([JSON.stringify({ folders: store.folders, notes: store.notes, recipes: store.recipes }, null, 2)], { type: 'application/json' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = 'folio-workspace.json';
                a.click();
                URL.revokeObjectURL(url);
                showToast('Exported workspace JSON');
              }}
              className="p-1.5 r-control text-ink-600 dark:text-ink-400 hover:bg-paper-200 dark:hover:bg-ink-800"
              aria-label="Export workspace"
            >
              <Download className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </aside>

      {/* MIDDLE NOTE LIST */}
      <section className="w-64 shrink-0 hidden md:flex flex-col bg-paper-50 dark:bg-ink-950 border-r border-paper-200 dark:border-ink-800">
        <div className="h-12 px-3.5 flex items-center justify-between border-b border-paper-200 dark:border-ink-800 shrink-0">
          <h2 className="text-sm font-semibold tracking-tight truncate">
            {store.view.startsWith('folder:') ? store.view.slice(7) : store.view === 'all' ? 'All Notes' : store.view}
          </h2>
          <select
            value={store.sortBy}
            onChange={(e) => store.setSortBy(e.target.value as 'updated' | 'created' | 'title')}
            className="text-[11px] font-medium bg-transparent text-ink-500 focus:outline-none"
          >
            <option value="updated">Recent</option>
            <option value="created">Created</option>
            <option value="title">Title A–Z</option>
          </select>
        </div>

        <div className="p-2.5 border-b border-paper-200 dark:border-ink-800 shrink-0">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-ink-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={store.searchQuery}
              onChange={(e) => store.setSearchQuery(e.target.value)}
              placeholder="Filter notes..."
              className="w-full h-8 pl-8 pr-3 r-control text-xs bg-paper-100 dark:bg-ink-900 focus:outline-none"
            />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {filteredNotes.map((note) => {
            const selected = note.id === store.activeNoteId && store.view !== 'tasks' && store.view !== 'graph';
            const openCount = extractTasks(note.content).filter((t) => !t.done).length;
            return (
              <button
                key={note.id}
                onClick={() => {
                  if (store.view === 'tasks' || store.view === 'graph') store.setView('all');
                  store.setActiveNoteId(note.id);
                }}
                className={`w-full text-left p-2.5 r-control border transition-colors ${
                  selected
                    ? 'bg-white dark:bg-ink-900 border-paper-300 dark:border-ink-700 shadow-sm'
                    : 'border-transparent hover:bg-paper-100/80 dark:hover:bg-ink-900/60'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="text-xs font-semibold line-clamp-1">{note.title || 'Untitled note'}</div>
                  {note.pinned && <Pin className="w-3 h-3 text-ink-500 shrink-0" />}
                </div>
                <p className="mt-1 text-[11px] text-ink-500 dark:text-ink-400 line-clamp-2">
                  {note.content.replace(/^#{1,3}\s+/gm, '').replace(/[`*>[\]]/g, '').trim() || 'Empty note...'}
                </p>
                <div className="mt-2 flex items-center justify-between text-[10px] text-ink-400">
                  <span className="tabular-nums">{formatRelativeTime(note.updatedAt)} · {note.type}</span>
                  {openCount > 0 && (
                    <span className="r-tag px-1.5 py-0.5 bg-paper-100 dark:bg-ink-800 text-ink-600 dark:text-ink-300">
                      {openCount} tasks
                    </span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* MAIN CANVAS */}
      <main className="flex-1 min-w-0 flex flex-col bg-white dark:bg-ink-950">
        <header className="h-12 px-3 sm:px-4 flex items-center justify-between gap-2 border-b border-paper-200 dark:border-ink-800 shrink-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <button onClick={() => setLeftDrawer(true)} className="lg:hidden p-1.5 r-control text-ink-600">
              <Menu className="w-4 h-4" />
            </button>
            {activeNote && (
              <select
                value={activeNote.folder}
                onChange={(e) => store.updateNote(activeNote.id, { folder: e.target.value })}
                className="text-xs font-medium bg-transparent text-ink-700 dark:text-paper-200 focus:outline-none"
              >
                {store.folders.map((f) => (
                  <option key={f} value={f}>{f}</option>
                ))}
              </select>
            )}
          </div>

          <div className="flex items-center gap-1">
            <div className="hidden sm:flex items-center p-0.5 r-control bg-paper-100 dark:bg-ink-900 border border-paper-200 dark:border-ink-800">
              {(['write', 'split', 'read'] as const).map((m) => (
                <button
                  key={m}
                  onClick={() => store.setEditorMode(m)}
                  className={`px-2 py-1 r-tag text-[11px] font-medium capitalize ${
                    store.editorMode === m ? 'bg-white dark:bg-ink-800 shadow-sm' : 'text-ink-500'
                  }`}
                >
                  {m}
                </button>
              ))}
            </div>
            <button
              onClick={() => {
                if (!activeNote) return;
                store.setEnhanceDraft(buildEnhanceBlocks(activeNote));
              }}
              className="h-7 px-2 r-control bg-accent-50 dark:bg-accent-900/50 text-accent-700 dark:text-emerald-300 border border-accent-600/25 text-xs font-medium flex items-center gap-1"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Enhance</span>
            </button>
            <button
              onClick={() => setTranscriptOpen((v) => !v)}
              className="p-1.5 r-control text-ink-500 hover:bg-paper-100 dark:hover:bg-ink-800"
              title="Speaker transcript"
            >
              <AudioLines className="w-4 h-4" />
            </button>
            <button
              onClick={() => setHistoryOpen(true)}
              className="p-1.5 r-control text-ink-500 hover:bg-paper-100 dark:hover:bg-ink-800"
              title="Version history"
            >
              <History className="w-4 h-4" />
            </button>
            {activeNote && (
              <button
                onClick={() => store.updateNote(activeNote.id, { pinned: !activeNote.pinned })}
                className={`p-1.5 r-control ${activeNote.pinned ? 'text-accent-600 bg-accent-50 dark:bg-accent-900/40' : 'text-ink-500 hover:bg-paper-100 dark:hover:bg-ink-800'}`}
                title="Pin note"
              >
                <Pin className="w-4 h-4" />
              </button>
            )}
            <button
              onClick={() => setAiDrawer(true)}
              className="xl:hidden p-1.5 r-control bg-accent-50 dark:bg-accent-900/50 text-accent-700 dark:text-emerald-300"
              title="Open AI Assistant"
            >
              <Wand2 className="w-4 h-4" />
            </button>
          </div>
        </header>

        {store.view === 'graph' ? (
          <KnowledgeGraph
            notes={store.notes}
            activeNoteId={store.activeNoteId}
            darkMode={store.darkMode}
            onSelectNote={(id) => {
              store.setView('all');
              store.setActiveNoteId(id);
            }}
          />
        ) : store.view === 'tasks' ? (
          <div className="flex-1 overflow-y-auto px-6 py-6">
            <div className="max-w-3xl mx-auto space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h1 className="text-xl font-semibold tracking-tight">Action Items</h1>
                <div className="flex items-center gap-2">
                  <select
                    value={taskOwner}
                    onChange={(e) => setTaskOwner(e.target.value)}
                    className="h-7 px-2 r-control text-xs bg-paper-100 dark:bg-ink-900 border border-paper-200 dark:border-ink-800"
                  >
                    <option value="all">All owners</option>
                    {allOwners.map((o) => (
                      <option key={o} value={o}>@{o}</option>
                    ))}
                  </select>
                  <div className="flex p-0.5 r-control bg-paper-100 dark:bg-ink-900 border border-paper-200 dark:border-ink-800 text-xs">
                    {(['open', 'completed', 'all'] as const).map((f) => (
                      <button
                        key={f}
                        onClick={() => setTaskFilter(f)}
                        className={`px-2.5 py-1 r-tag capitalize ${taskFilter === f ? 'bg-white dark:bg-ink-800 shadow-sm font-medium' : 'text-ink-500'}`}
                      >
                        {f}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              {activeNotes.map((note) => {
                const tasks = extractTasks(note.content).filter((t) => {
                  if (taskFilter === 'open' && t.done) return false;
                  if (taskFilter === 'completed' && !t.done) return false;
                  if (taskOwner !== 'all' && t.owner !== taskOwner) return false;
                  return true;
                });
                if (!tasks.length) return null;
                return (
                  <div key={note.id} className="r-panel border border-paper-200 dark:border-ink-800 overflow-hidden">
                    <div className="px-4 py-2 bg-paper-100/70 dark:bg-ink-900 border-b border-paper-200 dark:border-ink-800 flex justify-between text-xs font-semibold">
                      <button onClick={() => { store.setView('all'); store.setActiveNoteId(note.id); }} className="hover:underline">
                        {note.title}
                      </button>
                      <span className="r-tag px-1.5 py-0.5 text-[10px] bg-paper-200 dark:bg-ink-800 text-ink-600 dark:text-ink-400">
                        {note.folder}
                      </span>
                    </div>
                    <div className="divide-y divide-paper-200/70 dark:divide-ink-800/70">
                      {tasks.map((t) => (
                        <label key={t.lineIndex} className="flex items-center gap-3 px-4 py-2.5 text-xs cursor-pointer">
                          <input
                            type="checkbox"
                            checked={t.done}
                            onChange={() => store.toggleTaskInNote(note.id, t.lineIndex)}
                            className="accent-[#2F5D50]"
                          />
                          <span className={`flex-1 ${t.done ? 'line-through text-ink-400' : ''}`}>{t.text}</span>
                          {t.owner && <span className="r-tag px-1.5 py-0.5 text-[10px] bg-paper-100 dark:bg-ink-800">@{t.owner}</span>}
                          {t.due && <span className="r-tag px-1.5 py-0.5 text-[10px] font-mono bg-paper-100 dark:bg-ink-800 text-ink-500">{t.due}</span>}
                        </label>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ) : activeNote ? (
          <div className="flex-1 flex flex-col min-h-0">
            <div className="px-6 pt-5 pb-3 max-w-4xl w-full mx-auto shrink-0">
              <input
                type="text"
                value={activeNote.title}
                onChange={(e) => store.updateNote(activeNote.id, { title: e.target.value })}
                placeholder="Untitled note"
                className="w-full text-2xl font-semibold tracking-tight bg-transparent focus:outline-none"
              />
              <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-ink-500">
                <span>Updated {formatRelativeTime(activeNote.updatedAt)}</span>
                <span className="tabular-nums">{getWordCount(activeNote.content)} words</span>
                <select
                  value={activeNote.type}
                  onChange={(e) => store.updateNote(activeNote.id, { type: e.target.value as NoteType })}
                  className="r-tag px-1.5 py-0.5 text-[11px] bg-paper-100 dark:bg-ink-900 border border-paper-200 dark:border-ink-800"
                >
                  {(['Note', 'Meeting', 'Spec', 'Research', 'Daily', 'Web Clip'] as const).map((t) => (
                    <option key={t} value={t}>{t}</option>
                  ))}
                </select>
                <button
                  onClick={() => {
                    store.deleteNote(activeNote.id);
                    showToast('Note deleted');
                  }}
                  className="ml-auto text-ink-400 hover:text-red-600 flex items-center gap-1 text-[11px]"
                >
                  <Trash2 className="w-3.5 h-3.5" /> Delete
                </button>
              </div>
              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                {activeNote.tags.map((t) => (
                  <span key={t} className="inline-flex items-center gap-1 r-tag px-2 py-0.5 text-[11px] bg-paper-100 dark:bg-ink-900 border border-paper-200 dark:border-ink-800">
                    #{t}
                    <button onClick={() => store.updateNote(activeNote.id, { tags: activeNote.tags.filter((x) => x !== t) })}>
                      <X className="w-2.5 h-2.5" />
                    </button>
                  </span>
                ))}
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const clean = newTag.trim().toLowerCase().replace(/[^a-z0-9-]/g, '');
                    if (clean && !activeNote.tags.includes(clean)) {
                      store.updateNote(activeNote.id, { tags: [...activeNote.tags, clean] });
                    }
                    setNewTag('');
                  }}
                >
                  <input
                    value={newTag}
                    onChange={(e) => setNewTag(e.target.value)}
                    placeholder="+ Add tag"
                    className="w-20 h-6 px-1.5 text-[11px] bg-transparent focus:outline-none"
                  />
                </form>
              </div>
            </div>

            {/* Granola-Style Enhance Diff Panel */}
            {store.enhanceDraft && (
              <div className="mx-6 mb-3 max-w-4xl lg:mx-auto w-[calc(100%-3rem)] r-panel border border-accent-600/30 bg-paper-50 dark:bg-ink-900 overflow-hidden shrink-0">
                <div className="px-3.5 py-2 bg-accent-50/80 dark:bg-accent-900/40 border-b border-accent-600/20 flex items-center justify-between text-xs">
                  <span className="font-medium text-accent-700 dark:text-emerald-300">Enhanced Notes Diff</span>
                  <div className="flex gap-1.5">
                    <button
                      onClick={() => {
                        store.saveSnapshot(activeNote.id, 'Before accepting AI enhancement');
                        const add = store.enhanceDraft!.filter((b) => b.kind === 'ai' && !b.dismissed).map((b) => b.text).join('\n');
                        store.updateNote(activeNote.id, { content: `${activeNote.content.trimEnd()}\n\n${add}` });
                        store.setEnhanceDraft(null);
                        showToast('AI enhancements merged');
                      }}
                      className="h-6 px-2.5 r-control bg-accent-600 text-white text-[11px] font-medium"
                    >
                      Accept All
                    </button>
                    <button onClick={() => store.setEnhanceDraft(null)} className="h-6 px-2 r-control border border-paper-300 dark:border-ink-700 text-[11px]">
                      Close
                    </button>
                  </div>
                </div>
                <div className="p-3 max-h-44 overflow-y-auto space-y-2 text-xs">
                  {store.enhanceDraft.filter((b) => !b.dismissed).map((b) => (
                    <div
                      key={b.id}
                      className={
                        b.kind === 'user'
                          ? 'font-medium text-ink-950 dark:text-paper-50'
                          : 'p-2 r-control bg-white dark:bg-ink-950 border border-paper-200 dark:border-ink-800 text-ink-500 whitespace-pre-wrap'
                      }
                    >
                      {b.text}
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="flex-1 min-h-0 flex px-6 pb-5 max-w-4xl w-full mx-auto gap-6 overflow-hidden">
              {store.editorMode !== 'read' && (
                <textarea
                  value={activeNote.content}
                  onChange={(e) => store.updateNote(activeNote.id, { content: e.target.value })}
                  placeholder="Write in Markdown... Use [[Note Title]] for wiki-links and - [ ] Task @Owner due:YYYY-MM-DD for tracked action items."
                  className="flex-1 w-full resize-none bg-transparent text-sm leading-7 focus:outline-none"
                />
              )}
              {store.editorMode !== 'write' && (
                <div className={`flex-1 overflow-y-auto text-sm leading-7 space-y-2 ${store.editorMode === 'split' ? 'border-l border-paper-200 dark:border-ink-800 pl-6' : ''}`}>
                  {activeNote.content.split('\n').map((line, i) => {
                    const taskM = line.match(/^\s*[-*]\s+\[([ xX])\]\s+(.+)$/);
                    if (taskM) {
                      const done = taskM[1].toLowerCase() === 'x';
                      return (
                        <label key={i} className="flex items-start gap-2 cursor-pointer">
                          <input type="checkbox" checked={done} onChange={() => store.toggleTaskInNote(activeNote.id, i)} className="mt-1.5 accent-[#2F5D50]" />
                          <span className={done ? 'line-through text-ink-400' : ''}>{taskM[2]}</span>
                        </label>
                      );
                    }
                    if (line.startsWith('## ')) return <h2 key={i} className="text-lg font-semibold pt-2">{line.slice(3)}</h2>;
                    if (line.startsWith('# ')) return <h1 key={i} className="text-xl font-semibold pt-2">{line.slice(2)}</h1>;
                    if (!line.trim()) return <div key={i} className="h-2" />;
                    return <p key={i}>{line}</p>;
                  })}
                </div>
              )}
            </div>

            {transcriptOpen && (
              <div className="border-t border-paper-200 dark:border-ink-800 bg-paper-50 dark:bg-ink-900 max-h-56 flex flex-col shrink-0">
                <div className="px-4 py-2 border-b border-paper-200 dark:border-ink-800 flex items-center justify-between text-xs">
                  <span className="font-semibold">Speaker Transcript ({activeNote.transcript.length} turns)</span>
                  <div className="flex items-center gap-2">
                    <label className="cursor-pointer h-6 px-2 r-control border border-paper-300 dark:border-ink-700 flex items-center gap-1 text-[11px]">
                      <Upload className="w-3 h-3" /> Upload Audio
                      <input
                        type="file"
                        accept="audio/*"
                        className="hidden"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (!f) return;
                          store.appendTranscript(activeNote.id, [
                            { speaker: 'Speaker 1', time: '00:04', text: `Uploaded "${f.name}" — ready for Deepgram/AssemblyAI/Whisper pipeline.` },
                          ]);
                          showToast(`Attached transcript for ${f.name}`);
                        }}
                      />
                    </label>
                    <button onClick={() => setTranscriptOpen(false)}><X className="w-3.5 h-3.5" /></button>
                  </div>
                </div>
                <div className="flex-1 overflow-y-auto p-3 space-y-2 text-xs">
                  {activeNote.transcript.length === 0 ? (
                    <div className="text-ink-400">No transcript attached yet.</div>
                  ) : (
                    activeNote.transcript.map((seg, i) => (
                      <div key={i} className="p-2 r-control bg-white dark:bg-ink-950 border border-paper-200 dark:border-ink-800">
                        <div className="font-semibold">{seg.speaker} <span className="font-mono text-[10px] text-ink-400">{seg.time}</span></div>
                        <p className="text-ink-600 dark:text-ink-300 mt-0.5">{seg.text}</p>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>
        ) : null}
      </main>

      {/* RIGHT AI ASSISTANT PANEL */}
      <aside
        className={`fixed xl:static inset-y-0 right-0 z-40 w-80 xl:w-[304px] shrink-0 flex flex-col bg-paper-50 dark:bg-ink-900 border-l border-paper-200 dark:border-ink-800 transition-transform duration-200 ${
          aiDrawer ? 'translate-x-0' : 'translate-x-full xl:translate-x-0'
        }`}
      >
        <div className="h-12 px-3.5 flex items-center justify-between border-b border-paper-200 dark:border-ink-800 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <Wand2 className="w-4 h-4 text-accent-600 dark:text-emerald-400 shrink-0" />
            <span className="text-sm font-semibold truncate">AI Assistant</span>
            <button
              onClick={() => setSettingsOpen(true)}
              className="r-tag px-1.5 py-0.5 text-[10px] font-mono bg-paper-200 dark:bg-ink-800 text-ink-600 dark:text-ink-300 truncate max-w-[92px]"
            >
              {store.aiConfig.provider === 'builtin' ? 'Built-in' : store.aiConfig.model}
            </button>
          </div>
          <button onClick={() => setAiDrawer(false)} className="xl:hidden p-1 text-ink-500">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-2 border-b border-paper-200 dark:border-ink-800">
          <div className="grid grid-cols-4 gap-1 p-0.5 r-control bg-paper-200/70 dark:bg-ink-950 text-[11px] font-medium">
            {(['ask', 'brief', 'actions', 'outline'] as const).map((t) => (
              <button
                key={t}
                onClick={() => setAiTab(t)}
                className={`py-1.5 r-tag capitalize ${aiTab === t ? 'bg-white dark:bg-ink-800 shadow-sm' : 'text-ink-500'}`}
              >
                {t}
              </button>
            ))}
          </div>
        </div>

        {aiTab === 'ask' && (
          <div className="flex-1 flex flex-col min-h-0">
            <div className="px-3.5 py-2 border-b border-paper-200 dark:border-ink-800 flex items-center justify-between text-[11px]">
              <span className="text-ink-500">Context scope</span>
              <div className="flex gap-1">
                {(['note', 'all'] as const).map((sc) => (
                  <button
                    key={sc}
                    onClick={() => store.setAiScope(sc)}
                    className={`px-2 py-0.5 r-tag font-medium ${store.aiScope === sc ? 'bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950' : 'text-ink-500'}`}
                  >
                    {sc === 'note' ? 'This Note' : 'All Notes'}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-3.5 space-y-3 text-xs">
              {store.aiMessages.length === 0 ? (
                <div className="r-panel bg-white dark:bg-ink-950 border border-paper-200 dark:border-ink-800 p-3.5 text-ink-500">
                  Ask questions grounded in your notes. Configure custom HTTPS or local Ollama/LM Studio endpoints in Settings.
                </div>
              ) : (
                store.aiMessages.map((msg, idx) => (
                  <div key={idx} className={msg.role === 'user' ? 'ml-6' : 'mr-2'}>
                    <div
                      className={`r-panel px-3 py-2.5 whitespace-pre-wrap leading-relaxed ${
                        msg.role === 'user'
                          ? 'bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950'
                          : 'bg-white dark:bg-ink-950 border border-paper-200 dark:border-ink-800'
                      }`}
                    >
                      {msg.text}
                      {msg.citations && msg.citations.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-1">
                          {msg.citations.map((c) => (
                            <button
                              key={c.num}
                              onClick={() => setActiveCitation(c)}
                              className="r-tag px-1.5 py-0.5 text-[10px] font-mono bg-accent-50 dark:bg-accent-900/50 text-accent-700 dark:text-emerald-300 border border-accent-600/25"
                            >
                              [{c.num}] {c.title.slice(0, 18)}
                            </button>
                          ))}
                        </div>
                      )}
                      {msg.notice && <div className="mt-2 pt-1.5 border-t border-paper-200 dark:border-ink-800 text-[10px] text-ink-400">{msg.notice}</div>}
                    </div>
                  </div>
                ))
              )}
            </div>

            {activeCitation && (
              <div className="mx-3 mb-2 p-2.5 r-panel bg-white dark:bg-ink-950 border border-accent-600/30 text-[11px]">
                <div className="flex justify-between font-semibold">
                  <span className="truncate">[{activeCitation.num}] {activeCitation.title}</span>
                  <button onClick={() => setActiveCitation(null)}><X className="w-3 h-3" /></button>
                </div>
                <p className="text-ink-500 mt-1 line-clamp-3">{activeCitation.snippet}</p>
                <button
                  onClick={() => {
                    store.setView('all');
                    store.setActiveNoteId(activeCitation.noteId);
                    setActiveCitation(null);
                  }}
                  className="mt-1 text-accent-600 dark:text-emerald-400 font-medium hover:underline"
                >
                  Open source note
                </button>
              </div>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                submitAiQuestion(aiInput);
                setAiInput('');
              }}
              className="p-3 border-t border-paper-200 dark:border-ink-800 flex gap-1.5"
            >
              <input
                value={aiInput}
                onChange={(e) => setAiInput(e.target.value)}
                placeholder="Ask about your notes..."
                className="flex-1 h-8 px-2.5 r-control text-xs bg-white dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none"
              />
              <button
                type="submit"
                disabled={aiLoading}
                className="h-8 w-8 flex items-center justify-center r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950"
              >
                <ArrowUp className="w-3.5 h-3.5" />
              </button>
            </form>
          </div>
        )}

        {aiTab === 'brief' && (
          <div className="flex-1 overflow-y-auto p-3.5 space-y-3 text-xs">
            <div className="r-panel bg-white dark:bg-ink-950 border border-paper-200 dark:border-ink-800 p-3 space-y-1.5">
              <div className="font-semibold">Key Takeaways</div>
              {generateNoteSummary(activeNote).map((pt, i) => (
                <p key={i} className="text-ink-600 dark:text-ink-300">• {pt}</p>
              ))}
            </div>
            <div className="r-panel bg-white dark:bg-ink-950 border border-paper-200 dark:border-ink-800 p-3 space-y-2">
              <div className="flex justify-between">
                <span className="font-semibold">AI Recipes</span>
                <button onClick={() => setSettingsOpen(true)} className="text-[11px] text-accent-600 dark:text-emerald-400 hover:underline">
                  Customize
                </button>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {store.recipes.map((r) => (
                  <button
                    key={r.id}
                    onClick={() => runRecipe(r.id)}
                    className="px-2 py-2 r-control border border-paper-200 dark:border-ink-800 hover:bg-paper-100 dark:hover:bg-ink-800 text-left text-[11px] font-medium truncate"
                  >
                    {r.name}
                  </button>
                ))}
              </div>
              {recipeOutput && (
                <div className="pt-2 border-t border-paper-200 dark:border-ink-800 space-y-1.5">
                  <div className="flex justify-between font-semibold text-[11px]">
                    <span>{recipeOutput.title}</span>
                    {activeNote && (
                      <button
                        onClick={() => {
                          store.saveSnapshot(activeNote.id, `Before appending ${recipeOutput.title}`);
                          store.updateNote(activeNote.id, { content: `${activeNote.content.trimEnd()}\n\n---\n\n${recipeOutput.text}` });
                          showToast('Appended to note');
                        }}
                        className="text-accent-600 dark:text-emerald-400 hover:underline"
                      >
                        Append
                      </button>
                    )}
                  </div>
                  <pre className="p-2 r-control bg-paper-50 dark:bg-ink-900 border border-paper-200 dark:border-ink-800 whitespace-pre-wrap font-sans text-[11px] max-h-44 overflow-y-auto">
                    {recipeOutput.text}
                  </pre>
                </div>
              )}
            </div>
          </div>
        )}

        {aiTab === 'actions' && (
          <div className="flex-1 overflow-y-auto p-3.5 space-y-3 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-semibold">Action Proposals</span>
              <button
                onClick={() => activeNote && store.setProposals(buildActionProposals(activeNote))}
                className="h-6 px-2 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 text-[11px] font-medium"
              >
                Draft from Note
              </button>
            </div>
            {store.proposals.map((p) => (
              <div key={p.id} className="r-panel bg-white dark:bg-ink-950 border border-paper-200 dark:border-ink-800 p-3 space-y-2">
                <div className="flex justify-between">
                  <span className="r-tag px-1.5 py-0.5 text-[10px] font-semibold bg-paper-100 dark:bg-ink-800">{p.target}</span>
                  <span className="text-[10px] text-ink-400 capitalize">{p.status}</span>
                </div>
                <div className="font-semibold">{p.title}</div>
                <pre className="p-2 r-control bg-paper-50 dark:bg-ink-900 text-[11px] whitespace-pre-wrap font-sans">{p.payload}</pre>
                {p.status === 'pending' && (
                  <div className="flex justify-end gap-1.5">
                    <button onClick={() => store.dismissProposal(p.id)} className="h-6 px-2 r-control text-[11px] text-ink-500">Dismiss</button>
                    <button
                      onClick={() => {
                        store.approveProposal(p.id);
                        navigator.clipboard?.writeText(`${p.title}\n${p.payload}`);
                        showToast(`Approved ${p.target} proposal`);
                      }}
                      className="h-6 px-2.5 r-control bg-accent-600 text-white text-[11px] font-medium"
                    >
                      Approve &amp; Copy
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {aiTab === 'outline' && (
          <div className="flex-1 overflow-y-auto p-3.5 space-y-4 text-xs">
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-500 mb-2">Outline</div>
              {activeNote ? (
                extractHeadings(activeNote.content).map((h, i) => (
                  <div key={i} className="py-1 truncate" style={{ paddingLeft: `${(h.level - 1) * 10}px` }}>
                    {h.text}
                  </div>
                ))
              ) : null}
            </div>
            <div className="border-t border-paper-200 dark:border-ink-800 pt-3">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-500 mb-2">Incoming Backlinks</div>
              {incomingBacklinks.length === 0 ? (
                <div className="text-ink-400">No incoming [[links]] yet.</div>
              ) : (
                incomingBacklinks.map((n) => (
                  <button
                    key={n.id}
                    onClick={() => store.setActiveNoteId(n.id)}
                    className="w-full text-left p-2 mb-1 r-control bg-white dark:bg-ink-950 border border-paper-200 dark:border-ink-800 hover:border-accent-600/40"
                  >
                    <div className="font-medium truncate">{n.title}</div>
                  </button>
                ))
              )}
            </div>
          </div>
        )}
      </aside>

      <SettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} onToast={showToast} />

      {/* Version History Modal */}
      {historyOpen && activeNote && (
        <div className="fixed inset-0 z-50 flex items-center justify-center px-4 bg-black/45">
          <div className="w-full max-w-md r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 p-4 space-y-3 text-xs">
            <div className="flex justify-between items-center">
              <span className="font-semibold text-sm">Version History</span>
              <button onClick={() => setHistoryOpen(false)}><X className="w-4 h-4" /></button>
            </div>
            <button
              onClick={() => {
                store.saveSnapshot(activeNote.id, 'Manual snapshot');
                showToast('Snapshot saved');
              }}
              className="h-7 px-3 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 font-medium"
            >
              Save Current Snapshot
            </button>
            <div className="space-y-2 max-h-60 overflow-y-auto">
              {activeNote.snapshots.length === 0 ? (
                <div className="text-ink-400 py-4 text-center">No snapshots saved yet.</div>
              ) : (
                activeNote.snapshots.map((snap) => (
                  <div key={snap.id} className="p-2.5 r-control border border-paper-200 dark:border-ink-800 flex justify-between items-center">
                    <div>
                      <div className="font-semibold">{snap.reason}</div>
                      <div className="text-[11px] text-ink-400">{formatRelativeTime(snap.savedAt)}</div>
                    </div>
                    <button
                      onClick={() => {
                        store.restoreSnapshot(activeNote.id, snap.id);
                        setHistoryOpen(false);
                        showToast('Restored snapshot');
                      }}
                      className="h-7 px-2.5 r-control border border-paper-300 dark:border-ink-700 font-medium"
                    >
                      Restore
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Command Palette */}
      {paletteOpen && (
        <div onClick={() => setPaletteOpen(false)} className="fixed inset-0 z-50 flex items-start justify-center pt-[12vh] px-4 bg-black/45">
          <div onClick={(e) => e.stopPropagation()} className="w-full max-w-lg r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 shadow-2xl overflow-hidden">
            <div className="flex items-center gap-2 px-3.5 h-11 border-b border-paper-200 dark:border-ink-800">
              <Search className="w-4 h-4 text-ink-400" />
              <input
                autoFocus
                value={paletteQuery}
                onChange={(e) => setPaletteQuery(e.target.value)}
                placeholder="Jump to a note..."
                className="flex-1 bg-transparent text-sm focus:outline-none"
              />
            </div>
            <div className="max-h-64 overflow-y-auto p-2 space-y-0.5 text-xs">
              {activeNotes
                .filter((n) => n.title.toLowerCase().includes(paletteQuery.toLowerCase()))
                .map((n) => (
                  <button
                    key={n.id}
                    onClick={() => {
                      store.setView('all');
                      store.setActiveNoteId(n.id);
                      setPaletteOpen(false);
                      setPaletteQuery('');
                    }}
                    className="w-full text-left px-2.5 py-2 r-control hover:bg-paper-100 dark:hover:bg-ink-800 flex justify-between"
                  >
                    <span className="font-medium truncate">{n.title || 'Untitled'}</span>
                    <span className="text-ink-400">{n.folder}</span>
                  </button>
                ))}
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 px-3.5 py-2 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 text-xs font-medium shadow-lg">
          {toast}
        </div>
      )}
    </div>
  );
}
