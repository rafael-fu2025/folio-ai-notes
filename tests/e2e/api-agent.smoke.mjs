/**
 * End-to-end agentic chat smoke test against a running Folio server (local mode or admin cookie).
 * Starts an in-process mock OpenAI-compatible server that emits a tool call for
 * search_notes on the first round, then a final answer once the tool result arrives.
 *
 * Usage:
 *   FOLIO_BASE_URL=http://127.0.0.1:3101 node tests/e2e/api-agent.smoke.mjs
 * (server must run with FOLIO_LOCAL_MODE=true on loopback, or pass FOLIO_COOKIE)
 */
import http from 'node:http';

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
          const toolNames = Array.isArray(body.tools)
            ? body.tools.map((t) => t?.function?.name).filter(Boolean)
            : [];
          const hasTools = toolNames.length > 0;
          const canSearch = toolNames.includes('search_notes');
          const hasToolMessage = msgs.some((m) => m.role === 'tool');
          const lastUser = [...msgs].reverse().find((m) => m.role === 'user');
          const userText = typeof lastUser?.content === 'string' ? lastUser.content : '';

          // Agentic flow: first round calls search_notes, second round answers.
          if (hasTools && canSearch && !hasToolMessage && userText.includes('AGENTIC_SMOKE')) {
            const toolCall = {
              id: 'call_smoke_search',
              type: 'function',
              function: {
                name: 'search_notes',
                arguments: JSON.stringify({ query: 'Folio smoke', limit: 3 }),
              },
            };
            if (body.stream) {
              res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
              const args = toolCall.function.arguments;
              res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: toolCall.id, type: 'function', function: { name: toolCall.function.name, arguments: '' } }] } }] })}\n\n`);
              for (let i = 0; i < args.length; i += 10) {
                res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: args.slice(i, i + 10) } }] } }] })}\n\n`);
              }
              res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
              res.write('data: [DONE]\n\n');
              res.end();
            } else {
              res.writeHead(200, { 'content-type': 'application/json' });
              res.end(
                JSON.stringify({
                  choices: [{ message: { role: 'assistant', content: null, tool_calls: [toolCall] }, finish_reason: 'tool_calls' }],
                })
              );
            }
            return;
          }

          let reply = 'Agentic smoke reply.';
          if (hasToolMessage) reply = 'Agentic final answer [1].';
          else if (userText.includes('AGENTIC_SMOKE')) reply = 'Agentic plain reply.';

          if (body.stream) {
            res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
            const parts = reply.match(/.{1,16}/g) || [reply];
            for (const p of parts) {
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
      const port = server.address().port;
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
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
  return { status: res.status, data, headers: res.headers, text };
}

/** Parse SSE body into a list of JSON event objects. */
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
    console.log('\n== Configure mock AI provider (local mode admin) ==');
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
    check('PUT /api/admin/ai -> 200', cfg.status === 200, `got ${cfg.status} ${JSON.stringify(cfg.data)}`);

    console.log('\n== Create note for agentic chat ==');
    const created = await api('/api/notes', {
      method: 'POST',
      json: {
        title: 'Agent Smoke Note',
        type: 'Meeting',
        content: '# Agent Smoke Note\n\nFolio smoke test content about agentic tools and search.',
      },
    });
    check('create note -> 201', created.status === 201, `got ${created.status}`);
    const noteId = created.data?.id;

    console.log('\n== Agentic streaming chat (tool call -> tool result -> done) ==');
    const chatRes = await fetch(`${BASE}/api/ai/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(COOKIE ? { cookie: COOKIE } : {}) },
      body: JSON.stringify({
        question: 'AGENTIC_SMOKE what is in my notes?',
        scope: 'note',
        noteId,
        stream: true,
        agentic: true,
      }),
    });
    check(
      'agentic chat stream -> 200 SSE',
      chatRes.status === 200 && (chatRes.headers.get('content-type') || '').includes('text/event-stream'),
      `got ${chatRes.status}`
    );
    const chatText = await chatRes.text();
    const events = parseSse(chatText);
    const types = events.map((e) => e.type);
    check('emits status event first', types[0] === 'status', `types=${types.join(',')}`);
    check('emits tool_call event', events.some((e) => e.type === 'tool_call' && e.name === 'search_notes'), `types=${types.join(',')}`);
    check(
      'tool_call event carries parsed arguments',
      events.some((e) => e.type === 'tool_call' && e.id === 'call_smoke_search' && e.arguments && e.arguments.query === 'Folio smoke'),
      JSON.stringify(events.find((e) => e.type === 'tool_call'))
    );
    check('emits tool_result event', events.some((e) => e.type === 'tool_result' && e.error === false && typeof e.durationMs === 'number'), `types=${types.join(',')}`);
    check('emits delta events', types.includes('delta'));
    const done = events.find((e) => e.type === 'done');
    check('emits done event', Boolean(done), `types=${types.join(',')}`);
    check('done text is final answer', typeof done?.text === 'string' && done.text.includes('Agentic final answer'), JSON.stringify(done?.text));
    check('done includes citations', Array.isArray(done?.citations), JSON.stringify(done?.citations));
    check(
      'done includes toolCalls with complete status',
      Array.isArray(done?.toolCalls) &&
        done.toolCalls.length === 1 &&
        done.toolCalls[0].id === 'call_smoke_search' &&
        done.toolCalls[0].name === 'search_notes' &&
        done.toolCalls[0].status === 'complete' &&
        typeof done.toolCalls[0].output === 'string',
      JSON.stringify(done?.toolCalls)
    );

    console.log('\n== Agentic non-streaming chat ==');
    const nonStream = await api('/api/ai/chat', {
      method: 'POST',
      json: {
        question: 'AGENTIC_SMOKE search again',
        scope: 'note',
        noteId,
        agentic: true,
      },
    });
    check('agentic non-stream -> 200', nonStream.status === 200, `got ${nonStream.status} ${JSON.stringify(nonStream.data).slice(0, 200)}`);
    check('non-stream text present', typeof nonStream.data?.text === 'string' && nonStream.data.text.includes('Agentic final answer'), JSON.stringify(nonStream.data?.text));
    check(
      'non-stream toolCalls present',
      Array.isArray(nonStream.data?.toolCalls) && nonStream.data.toolCalls.some((c) => c.name === 'search_notes' && c.status === 'complete'),
      JSON.stringify(nonStream.data?.toolCalls)
    );

    console.log('\n== disabledTools removes tool definitions ==');
    const disabled = await api('/api/ai/chat', {
      method: 'POST',
      json: {
        question: 'AGENTIC_SMOKE answer without tools',
        scope: 'note',
        noteId,
        agentic: true,
        disabledTools: ['search_notes', 'get_note'],
      },
    });
    check('disabledTools chat -> 200', disabled.status === 200, `got ${disabled.status}`);
    check('no tool calls when disabled', Array.isArray(disabled.data?.toolCalls) && disabled.data.toolCalls.length === 0, JSON.stringify(disabled.data?.toolCalls));

    console.log('\n== Agentic metadata persists to the workspace chat thread ==');
    const ws = await api('/api/workspace');
    check('workspace -> 200', ws.status === 200, `got ${ws.status}`);
    // Chat is split into threads now: the workspace payload lists threads, and
    // each thread's messages are fetched on demand.
    check(
      'workspace lists chat threads and no inline messages',
      Array.isArray(ws.data?.aiThreads) && ws.data.aiThreads.some((t) => t.kind === 'workspace') && ws.data.aiMessages === undefined,
      JSON.stringify(ws.data?.aiThreads)
    );
    const workspaceThread = (ws.data?.aiThreads || []).find((t) => t.kind === 'workspace');
    // Requests without a threadId (as in this smoke) must land in the workspace chat.
    const thread = workspaceThread ? await api(`/api/ai/chat/threads/${workspaceThread.id}`) : { status: 0, data: null };
    check('thread messages -> 200', thread.status === 200, `got ${thread.status}`);
    const assistantMsgs = (thread.data?.messages || []).filter((m) => m.role === 'assistant');
    // Pick the message that owns this smoke's search_notes call (other smokes
    // may have written different tool calls into the same workspace chat).
    const withTools = assistantMsgs.find(
      (m) => Array.isArray(m.toolCalls) && m.toolCalls.some((c) => c.name === 'search_notes')
    );
    check('persisted assistant message includes toolCalls', Boolean(withTools), JSON.stringify(assistantMsgs.slice(-2)));
    check(
      'persisted toolCall has name + complete status',
      withTools?.toolCalls?.some((c) => c.name === 'search_notes' && c.status === 'complete'),
      JSON.stringify(withTools?.toolCalls)
    );

    console.log('\n== Plain (non-agentic) fallback still works ==');
    const plain = await api('/api/ai/chat', {
      method: 'POST',
      json: { question: 'AGENTIC_SMOKE plain mode', scope: 'note', noteId, agentic: false },
    });
    check('non-agentic chat -> 200', plain.status === 200 && typeof plain.data?.text === 'string', `got ${plain.status} ${JSON.stringify(plain.data).slice(0, 200)}`);
    check('non-agentic response has no toolCalls', plain.data?.toolCalls === undefined, JSON.stringify(plain.data?.toolCalls));

    console.log(`\n${passed} passed, ${failed} failed`);
    if (failures.length) {
      console.log('Failures:');
      for (const f of failures) console.log(' - ' + f);
      process.exitCode = 1;
    }
  } finally {
    await new Promise((r) => mock.server.close(r));
  }
}

main().catch((err) => {
  console.error('Agent smoke test crashed:', err);
  process.exitCode = 1;
});
