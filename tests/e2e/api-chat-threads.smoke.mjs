/**
 * End-to-end smoke test for notebook-scoped AI chats against a running Folio
 * server (local mode or admin cookie). Uses an in-process mock AI provider, so
 * run it against a throwaway database: it reconfigures the AI provider and
 * creates notes, notebooks and chats.
 *
 * Covers: thread get-or-create + listing, message isolation per thread,
 * "This notebook" retrieval scoping, the agent's default notebook for new
 * notes, per-thread clearing, archived chats of deleted notebooks, and the
 * legacy request shape (no threadId) landing in the workspace chat.
 *
 * Usage:
 *   FOLIO_BASE_URL=http://127.0.0.1:3101 node tests/e2e/api-chat-threads.smoke.mjs
 */
import http from 'node:http';
import { randomUUID } from 'node:crypto';

const BASE = process.env.FOLIO_BASE_URL || 'http://127.0.0.1:3101';
const COOKIE = process.env.FOLIO_COOKIE || '';

let passed = 0;
let failed = 0;
const failures = [];
function check(name, cond, detail = '') {
  if (cond) {
    passed += 1;
    console.log(`  ok  ${name}`);
  } else {
    failed += 1;
    failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function startMockAi() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let body = {};
        try {
          body = raw ? JSON.parse(raw) : {};
        } catch {
          body = {};
        }
        const url = req.url || '/';
        if (req.method === 'GET' && url.startsWith('/v1/models')) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ data: [{ id: 'mock-model' }] }));
          return;
        }
        if (req.method === 'POST' && url.startsWith('/v1/embeddings')) {
          const input = String(body.input || '');
          const seed = input.split('').reduce((a, c) => a + c.charCodeAt(0), 0);
          const embedding = Array.from({ length: 8 }, (_, i) => Math.sin(seed + i));
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ data: [{ embedding }] }));
          return;
        }
        if (req.method === 'POST' && url.startsWith('/v1/chat/completions')) {
          const msgs = Array.isArray(body.messages) ? body.messages : [];
          const hasTools = Array.isArray(body.tools) && body.tools.length > 0;
          const hasToolMessage = msgs.some((m) => m.role === 'tool');
          const lastUser = [...msgs].reverse().find((m) => m.role === 'user');
          const userText = typeof lastUser?.content === 'string' ? lastUser.content : '';
          // Record the system prompt so the test can see whether the notebook
          // instruction was included.
          const system = msgs.find((m) => m.role === 'system');
          server.lastSystemPrompt = typeof system?.content === 'string' ? system.content : '';

          // Agentic flow: the first round creates a note WITHOUT naming a folder,
          // to prove that it lands in the chat's notebook. Then it answers.
          if (hasTools && !hasToolMessage && userText.includes('CREATE_NOTE')) {
            const args = JSON.stringify({ title: 'Agent note', content: 'made by the agent' });
            if (body.stream) {
              res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
              res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_create', type: 'function', function: { name: 'create_note', arguments: '' } }] } }] })}\n\n`);
              for (let i = 0; i < args.length; i += 8) {
                res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: args.slice(i, i + 8) } }] } }] })}\n\n`);
              }
              res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
              res.write('data: [DONE]\n\n');
              res.end();
            } else {
              res.writeHead(200, { 'content-type': 'application/json' });
              res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'call_create', type: 'function', function: { name: 'create_note', arguments: args } }] }, finish_reason: 'tool_calls' }] }));
            }
            return;
          }

          // Cite up to four retrieved sources so the response's citations reveal
          // exactly which notes the search covered.
          let reply = 'Mock answer [1] [2] [3] [4].';
          if (hasToolMessage) reply = 'Created the note for you.';
          if (body.stream) {
            res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
            for (const p of reply.match(/.{1,16}/g) || [reply]) {
              res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: p } }] })}\n\n`);
            }
            res.write('data: [DONE]\n\n');
            res.end();
          } else {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: reply } }] }));
          }
          return;
        }
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'not found' } }));
      });
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

async function api(path, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  if (COOKIE) headers.cookie = COOKIE;
  if (opts.json !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${BASE}${path}`, {
    method: opts.method || 'GET',
    headers,
    body: opts.json !== undefined ? JSON.stringify(opts.json) : undefined,
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, data, text };
}

function parseSse(text) {
  const events = [];
  for (const block of String(text || '').split('\n\n')) {
    const line = block.trim();
    if (!line.startsWith('data:')) continue;
    const raw = line.slice(5).trim();
    if (!raw || raw === '[DONE]') continue;
    try {
      events.push(JSON.parse(raw));
    } catch {
      // ignore malformed frame
    }
  }
  return events;
}

async function main() {
  const mock = await startMockAi();
  try {
    const suffix = Date.now().toString(36).slice(-5);
    const NAME_A = `Smoke Alpha ${suffix}`;
    const NAME_B = `Smoke Beta ${suffix}`;

    console.log('\n== Configure mock AI provider ==');
    const cfg = await api('/api/admin/ai', {
      method: 'PUT',
      json: {
        provider: 'local',
        endpointUrl: `${mock.baseUrl}/v1/chat/completions`,
        model: 'mock-model',
        temperature: 0.3,
        tone: 'concise',
        systemPrompt: 'You are Folio, a grounded personal knowledge assistant.',
      },
    });
    check('PUT /api/admin/ai -> 200', cfg.status === 200, `got ${cfg.status}`);

    console.log('\n== Notebooks and notes ==');
    const nbA = await api('/api/notebooks', { method: 'POST', json: { name: NAME_A } });
    const nbB = await api('/api/notebooks', { method: 'POST', json: { name: NAME_B } });
    check('create notebooks -> 201', nbA.status === 201 && nbB.status === 201, `${nbA.status}/${nbB.status}`);
    const A = nbA.data?.id;
    const B = nbB.data?.id;
    const noteA = await api('/api/notes', {
      method: 'POST',
      json: { title: 'Alpha zebra note', folder: NAME_A, type: 'Note', content: 'alpha secret keyword zebra', tags: [], properties: {} },
    });
    const noteB = await api('/api/notes', {
      method: 'POST',
      json: { title: 'Beta lion note', folder: NAME_B, type: 'Note', content: 'beta secret keyword lion', tags: [], properties: {} },
    });
    check('create notes in both notebooks -> 201', noteA.status === 201 && noteB.status === 201, `${noteA.status}/${noteB.status}`);
    const noteAId = noteA.data?.id;
    const noteBId = noteB.data?.id;

    console.log('\n== Thread get-or-create ==');
    const wsThread1 = await api('/api/ai/chat/threads', { method: 'POST', json: { kind: 'workspace' } });
    const wsThread2 = await api('/api/ai/chat/threads', { method: 'POST', json: { kind: 'workspace' } });
    check('workspace thread -> 200 with messages array', wsThread1.status === 200 && Array.isArray(wsThread1.data?.messages), JSON.stringify(wsThread1.data).slice(0, 200));
    check('workspace thread is idempotent', wsThread1.data?.thread?.id && wsThread1.data.thread.id === wsThread2.data?.thread?.id);
    check('workspace thread kind/title', wsThread1.data?.thread?.kind === 'workspace' && wsThread1.data?.thread?.title === 'All notebooks', JSON.stringify(wsThread1.data?.thread));

    const aThread1 = await api('/api/ai/chat/threads', { method: 'POST', json: { kind: 'notebook', notebookId: A } });
    const aThread2 = await api('/api/ai/chat/threads', { method: 'POST', json: { kind: 'notebook', notebookId: A } });
    check('notebook thread -> 200', aThread1.status === 200, `got ${aThread1.status} ${JSON.stringify(aThread1.data).slice(0, 200)}`);
    check('notebook thread carries the notebook and its name', aThread1.data?.thread?.kind === 'notebook' && aThread1.data?.thread?.notebookId === A && aThread1.data?.thread?.title === NAME_A, JSON.stringify(aThread1.data?.thread));
    check('notebook thread is idempotent', aThread1.data?.thread?.id === aThread2.data?.thread?.id);
    const threadA = aThread1.data?.thread?.id;
    const bThread = await api('/api/ai/chat/threads', { method: 'POST', json: { kind: 'notebook', notebookId: B } });
    const threadB = bThread.data?.thread?.id;
    check('second notebook gets its own thread', bThread.status === 200 && threadB && threadB !== threadA);
    const unfiled = await api('/api/ai/chat/threads', { method: 'POST', json: { kind: 'unfiled' } });
    check('unfiled thread -> 200', unfiled.status === 200 && unfiled.data?.thread?.kind === 'unfiled', `got ${unfiled.status}`);
    const threadU = unfiled.data?.thread?.id;

    const foreign = await api('/api/ai/chat/threads', { method: 'POST', json: { kind: 'notebook', notebookId: randomUUID() } });
    check('notebook thread for an unknown notebook -> 404', foreign.status === 404, `got ${foreign.status}`);
    const missing = await api('/api/ai/chat/threads', { method: 'POST', json: { kind: 'notebook' } });
    check('notebook thread without notebookId -> 400', missing.status === 400, `got ${missing.status}`);

    const list = await api('/api/ai/chat/threads');
    const listed = list.data?.threads || [];
    check(
      'GET threads lists all four threads',
      list.status === 200 && [threadA, threadB, threadU, wsThread1.data.thread.id].every((id) => listed.some((t) => t.id === id)),
      JSON.stringify(listed.map((t) => t.kind))
    );
    const wsPayload = await api('/api/workspace');
    check(
      'workspace payload lists threads but no inline messages',
      wsPayload.status === 200 && Array.isArray(wsPayload.data?.aiThreads) && wsPayload.data.aiMessages === undefined
    );

    console.log('\n== Messages stay in their thread ==');
    const ask = (threadId, question, extra = {}) =>
      api('/api/ai/chat', { method: 'POST', json: { question, threadId, scope: 'all', agentic: false, stream: false, ...extra } });
    const inA = await ask(threadA, 'question for alpha');
    const inB = await ask(threadB, 'question for beta');
    check('chat in each notebook thread -> 200', inA.status === 200 && inB.status === 200, `${inA.status}/${inB.status}`);
    const textsOf = async (id) => ((await api(`/api/ai/chat/threads/${id}`)).data?.messages || []).map((m) => m.text);
    const aTexts = await textsOf(threadA);
    const bTexts = await textsOf(threadB);
    check('thread A holds only its question', aTexts.includes('question for alpha') && !aTexts.includes('question for beta'), JSON.stringify(aTexts));
    check('thread B holds only its question', bTexts.includes('question for beta') && !bTexts.includes('question for alpha'), JSON.stringify(bTexts));
    const wsTexts = await textsOf(wsThread1.data.thread.id);
    check('workspace thread untouched by notebook chats', !wsTexts.some((t) => t.includes('question for')), JSON.stringify(wsTexts));

    const foreignThread = await ask(randomUUID(), 'sneaky');
    check('chat into an unknown thread -> 404', foreignThread.status === 404, `got ${foreignThread.status}`);

    const legacy = await api('/api/ai/chat', { method: 'POST', json: { question: 'legacy client question', scope: 'all', agentic: false, stream: false } });
    check('request without threadId -> 200 (older clients)', legacy.status === 200, `got ${legacy.status}`);
    const wsAfter = await textsOf(wsThread1.data.thread.id);
    check('request without threadId lands in the workspace chat', wsAfter.includes('legacy client question'), JSON.stringify(wsAfter));

    console.log('\n== "This notebook" search scope ==');
    const zebra = await ask(threadA, 'zebra', { scope: 'notebook' });
    const zebraCites = (zebra.data?.citations || []).map((c) => c.noteId);
    check('notebook scope finds the note in the notebook', zebra.status === 200 && zebraCites.includes(noteAId), JSON.stringify(zebra.data?.citations));
    const lion = await ask(threadA, 'lion', { scope: 'notebook' });
    // Mock embeddings are not content-aware, so the notebook's own note may still
    // rank; what must hold is that another notebook's note is never reached.
    const lionCites = (lion.data?.citations || []).map((c) => c.noteId);
    check(
      'notebook scope never reaches another notebook',
      lion.status === 200 && !lionCites.includes(noteBId) && lionCites.every((id) => id === noteAId),
      JSON.stringify(lion.data?.citations)
    );
    const lionAll = await ask(threadA, 'lion', { scope: 'all' });
    check('switching the scope to all notebooks finds it', lionAll.status === 200 && (lionAll.data?.citations || []).map((c) => c.noteId).includes(noteBId), JSON.stringify(lionAll.data?.citations));
    const wrongScope = await ask(wsThread1.data.thread.id, 'zebra', { scope: 'notebook' });
    check('notebook scope in the workspace chat -> 400', wrongScope.status === 400, `got ${wrongScope.status}`);

    console.log('\n== Agent creates notes in the chat\'s notebook by default ==');
    const agentic = await fetch(`${BASE}/api/ai/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(COOKIE ? { cookie: COOKIE } : {}) },
      body: JSON.stringify({ question: 'CREATE_NOTE please', threadId: threadA, scope: 'notebook', stream: true, agentic: true }),
    });
    const agenticEvents = parseSse(await agentic.text());
    const createResult = agenticEvents.find((e) => e.type === 'tool_result' && e.name === 'create_note');
    check('agent ran create_note inside the notebook thread', agentic.status === 200 && Boolean(createResult) && createResult.error === false, JSON.stringify(createResult).slice(0, 300));
    let createdFolder = null;
    try {
      createdFolder = JSON.parse(createResult?.output || '{}')?.folder;
    } catch {
      createdFolder = null;
    }
    check('created note went to the notebook, not Unfiled', createdFolder === NAME_A, `folder=${createdFolder}`);
    check('system prompt names the current notebook', String(mock.server.lastSystemPrompt).includes(`notebook "${NAME_A}"`), String(mock.server.lastSystemPrompt).slice(-400));
    const notesA = await api(`/api/notes?folder=${encodeURIComponent(NAME_A)}`);
    check('notebook now contains the agent note', (notesA.data?.notes || notesA.data || []).some?.((n) => n.title === 'Agent note'), JSON.stringify(notesA.data).slice(0, 200));

    const agenticWs = await fetch(`${BASE}/api/ai/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(COOKIE ? { cookie: COOKIE } : {}) },
      body: JSON.stringify({ question: 'CREATE_NOTE please', threadId: wsThread1.data.thread.id, scope: 'all', stream: true, agentic: true }),
    });
    const wsEvents = parseSse(await agenticWs.text());
    const wsCreate = wsEvents.find((e) => e.type === 'tool_result' && e.name === 'create_note');
    let wsFolder = null;
    try {
      wsFolder = JSON.parse(wsCreate?.output || '{}')?.folder;
    } catch {
      wsFolder = null;
    }
    check('in the workspace chat the agent note goes to Unfiled', wsFolder === 'Unfiled', `folder=${wsFolder}`);

    console.log('\n== Clearing and deleting ==');
    const beforeClearB = (await textsOf(threadB)).length;
    const cleared = await fetch(`${BASE}/api/ai/chat?threadId=${threadA}`, { method: 'DELETE', headers: COOKIE ? { cookie: COOKIE } : {} });
    check('DELETE /api/ai/chat?threadId= -> 200', cleared.status === 200, `got ${cleared.status}`);
    check('only that thread is cleared', (await textsOf(threadA)).length === 0 && (await textsOf(threadB)).length === beforeClearB);

    const archived = await api(`/api/notebooks/${A}`, { method: 'DELETE' });
    check('delete notebook -> 200', archived.status === 200, `got ${archived.status}`);
    const afterDelete = (await api('/api/ai/chat/threads')).data?.threads || [];
    const aMeta = afterDelete.find((t) => t.id === threadA);
    check('its chat is kept as a previous chat (notebook cleared)', Boolean(aMeta) && aMeta.notebookId === null && aMeta.kind === 'notebook', JSON.stringify(aMeta));
    check('previous chat keeps its title', aMeta?.title === NAME_A, JSON.stringify(aMeta?.title));

    const gone = await api(`/api/ai/chat/threads/${threadA}`, { method: 'DELETE' });
    const goneGet = await api(`/api/ai/chat/threads/${threadA}`);
    check('delete previous chat -> 200 then 404', gone.status === 200 && goneGet.status === 404, `${gone.status}/${goneGet.status}`);
    check('other threads unaffected', (await textsOf(threadB)).length === beforeClearB);
    const unknown = await api(`/api/ai/chat/threads/${randomUUID()}`);
    check('unknown thread -> 404', unknown.status === 404, `got ${unknown.status}`);

    console.log(`\n${passed} passed, ${failed} failed`);
    if (failures.length) {
      console.log('Failures:');
      for (const f of failures) console.log(` - ${f}`);
      process.exitCode = 1;
    }
  } finally {
    mock.server.close();
  }
}

main().catch((e) => {
  console.error('smoke aborted:', e);
  process.exit(2);
});
