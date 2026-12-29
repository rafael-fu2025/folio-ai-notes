import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWorkspaceStore } from '@/store/useWorkspaceStore';
import type { AiChatMessage, AiThreadMeta, Notebook } from '@/lib/types';

const NB_A: Notebook = { id: 'nb-a', name: 'Alpha', createdAt: 1 };
const NB_B: Notebook = { id: 'nb-b', name: 'Beta', createdAt: 2 };
const NB_C: Notebook = { id: 'nb-c', name: 'Gamma', createdAt: 3 };

const meta = (over: Partial<AiThreadMeta>): AiThreadMeta => ({
  id: 't',
  kind: 'workspace',
  notebookId: null,
  title: 'All notebooks',
  createdAt: 1,
  updatedAt: 1,
  messageCount: 0,
  ...over,
});
const WS = meta({ id: 't-ws' });
const A = meta({ id: 't-a', kind: 'notebook', notebookId: NB_A.id, title: 'Alpha', messageCount: 2 });
const B = meta({ id: 't-b', kind: 'notebook', notebookId: NB_B.id, title: 'Beta' });
const unloaded = { loaded: false, messages: [] as AiChatMessage[], summary: '', compactedCount: 0 };
const loaded = (messages: AiChatMessage[]) => ({ loaded: true, messages, summary: '', compactedCount: 0 });

const threadResponse = (thread: AiThreadMeta, messages: AiChatMessage[] = []) => ({
  thread,
  messages,
  summary: '',
  compactedCount: 0,
});

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
}

/** Records every request and routes the chat-thread endpoints; anything else is an error. */
function installFetch(overrides: Record<string, (init?: RequestInit) => Response | Promise<Response>> = {}) {
  const calls: Array<{ method: string; url: string; body: unknown }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method || 'GET';
      const raw = init?.body ? String(init.body) : '';
      calls.push({ method, url, body: raw ? JSON.parse(raw) : null });
      const exact = overrides[`${method} ${url}`];
      if (exact) return exact(init);
      if (method === 'POST' && url === '/api/ai/chat/threads') {
        const body = JSON.parse(raw) as { kind: string; notebookId?: string };
        if (body.kind === 'notebook' && body.notebookId === NB_C.id) {
          return jsonResponse(
            threadResponse(meta({ id: 't-c', kind: 'notebook', notebookId: NB_C.id, title: 'Gamma', messageCount: 1 }), [
              { role: 'user', text: 'hello gamma' },
            ])
          );
        }
        if (body.kind === 'workspace') return jsonResponse(threadResponse(WS));
        return jsonResponse({ error: 'unexpected thread' }, 400);
      }
      if (method === 'GET' && url === '/api/ai/chat/threads/t-a') {
        return jsonResponse(
          threadResponse(A, [
            { role: 'user', text: 'q1' },
            { role: 'assistant', text: 'a1' },
          ])
        );
      }
      if (method === 'GET' && url === '/api/ai/chat/threads/t-ws') return jsonResponse(threadResponse(WS));
      if (method === 'DELETE' && url.startsWith('/api/ai/chat?threadId=')) return jsonResponse({ ok: true });
      if (method === 'DELETE' && url.startsWith('/api/ai/chat/threads/')) return jsonResponse({ ok: true });
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    })
  );
  return calls;
}

describe('notebook-scoped AI chat threads (store)', () => {
  beforeEach(() => {
    vi.stubGlobal('navigator', { onLine: true });
    useWorkspaceStore.setState({
      loading: false,
      dbConnected: true,
      authRequired: false,
      notebooks: [NB_A, NB_B, NB_C],
      notes: [],
      view: 'all',
      activeNoteId: null,
      activeTag: null,
      searchQuery: '',
      sortBy: 'updated',
      aiThreads: [WS, A, B],
      aiThreadsById: {
        't-ws': loaded([]),
        't-a': { ...unloaded },
        't-b': { ...unloaded },
      },
      aiActiveThreadId: 't-ws',
      aiPinnedThreadId: null,
      aiScope: 'all',
      saving: false,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('switches to a notebook\'s chat when opened, returns to workspace chat on All Notes, and leaves non-notebook views alone', () => {
    const s = useWorkspaceStore.getState();
    s.setView('folder:Alpha');
    const st = useWorkspaceStore.getState();
    expect(st.aiActiveThreadId).toBe('t-a');

    st.setView('daily');
    expect(useWorkspaceStore.getState().aiActiveThreadId).toBe('t-a'); // non-notebook view stays on current chat

    useWorkspaceStore.getState().setView('all');
    expect(useWorkspaceStore.getState().aiActiveThreadId).toBe('t-ws'); // All Notes uses unified All notebooks chat

    useWorkspaceStore.getState().setView('folder:Beta');
    expect(useWorkspaceStore.getState().aiActiveThreadId).toBe('t-b');
  });

  it('keeps a hand-picked chat until a different notebook or All Notes is opened', async () => {
    installFetch();
    useWorkspaceStore.getState().setView('folder:Alpha');
    await useWorkspaceStore.getState().pinAiThread('t-ws');
    let st = useWorkspaceStore.getState();
    expect(st.aiPinnedThreadId).toBe('t-ws');
    expect(st.aiActiveThreadId).toBe('t-ws');
    expect(st.aiScope).toBe('all'); // switches to the picked chat's default scope

    // Re-entering the same notebook, or opening a non-notebook view, keeps the pick…
    st.setView('folder:Alpha');
    st.setView('daily');
    expect(useWorkspaceStore.getState().aiPinnedThreadId).toBe('t-ws');
    expect(useWorkspaceStore.getState().aiActiveThreadId).toBe('t-ws');

    // …opening another notebook follows it instead.
    useWorkspaceStore.getState().setView('folder:Beta');
    st = useWorkspaceStore.getState();
    expect(st.aiPinnedThreadId).toBeNull();
    expect(st.aiActiveThreadId).toBe('t-b');
  });

  it('creates a notebook\'s chat on first use and loads it, defaulting to notebook scope', async () => {
    const calls = installFetch();
    useWorkspaceStore.getState().setView('folder:Gamma');
    await useWorkspaceStore.getState().ensureAiThread();

    const st = useWorkspaceStore.getState();
    expect(st.aiActiveThreadId).toBe('t-c');
    expect(st.aiScope).toBe('notebook');
    expect(st.aiThreads.find((t) => t.id === 't-c')?.title).toBe('Gamma');
    expect(st.aiThreadsById['t-c'].messages.map((m) => m.text)).toEqual(['hello gamma']);
    expect(calls).toEqual([
      { method: 'POST', url: '/api/ai/chat/threads', body: { kind: 'notebook', notebookId: NB_C.id } },
    ]);
  });

  it('loads a known thread that has not been fetched yet', async () => {
    const calls = installFetch();
    useWorkspaceStore.getState().setView('folder:Alpha');
    await useWorkspaceStore.getState().ensureAiThread();

    const st = useWorkspaceStore.getState();
    expect(st.aiActiveThreadId).toBe('t-a');
    expect(st.aiScope).toBe('notebook');
    expect(st.aiThreadsById['t-a'].messages).toHaveLength(2);
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['GET /api/ai/chat/threads/t-a']);
  });

  it('does not fetch again for a thread that is already loaded and active', async () => {
    const calls = installFetch();
    await useWorkspaceStore.getState().ensureAiThread(); // workspace thread, already loaded
    expect(useWorkspaceStore.getState().aiActiveThreadId).toBe('t-ws');
    expect(calls).toHaveLength(0);
  });

  it('keeps a streaming answer in its own thread when another chat is active', () => {
    useWorkspaceStore.setState({
      aiThreadsById: {
        't-ws': loaded([]),
        't-a': loaded([{ role: 'user', text: 'in A' }]),
        't-b': loaded([{ role: 'user', text: 'in B' }]),
      },
      aiActiveThreadId: 't-b',
    });
    const st = useWorkspaceStore.getState();
    st.pushAiMessage('t-a', { role: 'assistant', text: '', streaming: true });
    st.updateLastAiMessage('t-a', (prev) => ({ ...prev, text: 'streaming into A' }));
    st.setAiThreadCompactedCount('t-a', 4);

    const after = useWorkspaceStore.getState();
    expect(after.aiActiveThreadId).toBe('t-b'); // switching target is explicit only
    expect(after.aiThreadsById['t-a'].messages.map((m) => m.text)).toEqual(['in A', 'streaming into A']);
    expect(after.aiThreadsById['t-a'].compactedCount).toBe(4);
    expect(after.aiThreadsById['t-b'].messages.map((m) => m.text)).toEqual(['in B']);
    expect(after.aiThreadsById['t-ws'].messages).toEqual([]);
  });

  it('updates a specific message (tool approvals) without touching other threads', () => {
    useWorkspaceStore.setState({
      aiThreadsById: {
        't-a': loaded([{ role: 'assistant', text: '', toolCalls: [{ id: 'c1', name: 'update_note', arguments: {} }] }]),
        't-b': loaded([{ role: 'assistant', text: '', toolCalls: [{ id: 'c1', name: 'update_note', arguments: {} }] }]),
      },
    });
    useWorkspaceStore.getState().updateAiMessage('t-a', 0, (msg) => ({
      ...msg,
      toolCalls: (msg.toolCalls || []).map((c) => ({ ...c, status: 'complete' as const })),
    }));
    expect(useWorkspaceStore.getState().aiThreadsById['t-a'].messages[0].toolCalls?.[0].status).toBe('complete');
    expect(useWorkspaceStore.getState().aiThreadsById['t-b'].messages[0].toolCalls?.[0].status).toBeUndefined();
  });

  it('clears only the requested thread', async () => {
    const calls = installFetch();
    useWorkspaceStore.setState({
      aiThreadsById: { 't-ws': loaded([]), 't-a': loaded([{ role: 'user', text: 'x' }]), 't-b': loaded([{ role: 'user', text: 'y' }]) },
    });
    await useWorkspaceStore.getState().clearAiMessages('t-a');
    const st = useWorkspaceStore.getState();
    expect(st.aiThreadsById['t-a'].messages).toEqual([]);
    expect(st.aiThreadsById['t-b'].messages).toHaveLength(1);
    expect(st.aiThreadsById['t-ws'].messages).toEqual([]);
    expect(calls).toEqual([{ method: 'DELETE', url: '/api/ai/chat?threadId=t-a', body: null }]);
  });

  it('pins a notebook chat by scope, creating it when the notebook was never opened', async () => {
    const calls = installFetch();
    useWorkspaceStore.getState().setView('folder:Alpha');
    await useWorkspaceStore.getState().pinAiThreadByKey({ kind: 'notebook', notebookId: NB_C.id });
    const st = useWorkspaceStore.getState();
    expect(st.aiPinnedThreadId).toBe('t-c');
    expect(st.aiActiveThreadId).toBe('t-c');
    expect(st.aiScope).toBe('notebook');
    expect(st.view).toBe('folder:Alpha'); // picking a chat does not navigate
    expect(calls.map((c) => c.url)).toEqual(['/api/ai/chat/threads']);
  });

  it('deletes a previous chat, unpins it, and falls back to the workspace chat', async () => {
    const calls = installFetch();
    useWorkspaceStore.setState({
      aiThreads: [WS, A, meta({ id: 't-old', kind: 'notebook', notebookId: null, title: 'Gone', messageCount: 3 })],
      aiThreadsById: { 't-ws': loaded([]), 't-a': { ...unloaded }, 't-old': loaded([{ role: 'user', text: 'old' }]) },
      aiActiveThreadId: 't-old',
      aiPinnedThreadId: 't-old',
      aiScope: 'notebook',
    });
    await useWorkspaceStore.getState().deleteAiThread('t-old');
    const st = useWorkspaceStore.getState();
    expect(st.aiThreads.map((t) => t.id)).toEqual(['t-ws', 't-a']);
    expect(st.aiThreadsById['t-old']).toBeUndefined();
    expect(st.aiPinnedThreadId).toBeNull();
    expect(st.aiActiveThreadId).toBe('t-ws');
    expect(st.aiScope).toBe('all');
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['DELETE /api/ai/chat/threads/t-old']);
  });

  it('adopts the server thread list (e.g. a notebook deleted elsewhere) and drops gone threads', async () => {
    installFetch({
      'GET /api/ai/chat/threads': () =>
        jsonResponse({
          threads: [WS, meta({ id: 't-a', kind: 'notebook', notebookId: null, title: 'Alpha', messageCount: 2 })],
        }),
    });
    useWorkspaceStore.setState({
      aiThreadsById: { 't-ws': loaded([]), 't-a': { ...unloaded }, 't-b': { ...unloaded } },
    });
    await useWorkspaceStore.getState().refreshAiThreads();
    const st = useWorkspaceStore.getState();
    expect(st.aiThreads.map((t) => t.id)).toEqual(['t-ws', 't-a']);
    expect(st.aiThreads[1].notebookId).toBeNull(); // archived: its notebook is gone
    expect(st.aiThreadsById['t-b']).toBeUndefined();
    expect(st.aiThreadsById['t-ws'].loaded).toBe(true); // loaded state survives
  });

  it('takes the thread list from the workspace payload on hydrate', async () => {
    installFetch({
      'GET /api/workspace': () =>
        jsonResponse({
          dbConnected: true,
          user: null,
          notebooks: [NB_A],
          notes: [],
          aiConfig: {},
          recipes: [],
          proposals: [],
          calendarEvents: [],
          aiThreads: [WS, A],
          transcription: { geminiConfigured: false, geminiModel: '', vocabulary: '' },
        }),
    });
    await useWorkspaceStore.getState().hydrate({ silent: true });
    expect(useWorkspaceStore.getState().aiThreads.map((t) => t.id)).toEqual(['t-ws', 't-a']);
  });

  it('reloads the active thread after a sync only when the server has different messages', async () => {
    const workspace = (count: number) =>
      jsonResponse({
        dbConnected: true,
        user: null,
        notebooks: [NB_A],
        notes: [],
        aiConfig: {},
        recipes: [],
        proposals: [],
        calendarEvents: [],
        aiThreads: [WS, { ...A, messageCount: count }],
        transcription: { geminiConfigured: false, geminiModel: '', vocabulary: '' },
      });

    // Same count as locally: no extra request.
    let calls = installFetch({ 'GET /api/workspace': () => workspace(1) });
    useWorkspaceStore.setState({
      aiActiveThreadId: 't-a',
      aiThreadsById: { 't-ws': loaded([]), 't-a': loaded([{ role: 'user', text: 'q1' }]) },
    });
    await useWorkspaceStore.getState().syncFromServer();
    expect(calls.map((c) => c.url)).toEqual(['/api/workspace']);

    // Server has more messages now (another device): fetch them.
    calls = installFetch({
      'GET /api/workspace': () => workspace(2),
      'GET /api/ai/chat/threads/t-a': () =>
        jsonResponse(threadResponse(A, [{ role: 'user', text: 'q1' }, { role: 'assistant', text: 'a1' }])),
    });
    await useWorkspaceStore.getState().syncFromServer();
    expect(calls.map((c) => c.url)).toEqual(['/api/workspace', '/api/ai/chat/threads/t-a']);
    expect(useWorkspaceStore.getState().aiThreadsById['t-a'].messages).toHaveLength(2);

    // While the thread is streaming locally, a sync never overwrites it.
    calls = installFetch({ 'GET /api/workspace': () => workspace(9) });
    useWorkspaceStore.setState({
      aiThreadsById: { 't-ws': loaded([]), 't-a': loaded([{ role: 'assistant', text: 'partial', streaming: true }]) },
    });
    await useWorkspaceStore.getState().syncFromServer();
    expect(calls.map((c) => c.url)).toEqual(['/api/workspace']);
    expect(useWorkspaceStore.getState().aiThreadsById['t-a'].messages[0].text).toBe('partial');
  });
});
