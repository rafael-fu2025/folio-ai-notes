/**
 * End-to-end smoke test for the assistant's web tools against a running Folio
 * server (local mode or admin cookie). The server under test must point
 * FOLIO_SERPER_ENDPOINT_URL at a mock Serper-compatible service (the test
 * runner provides one at FOLIO_SMOKE_PAGE_URL/../serper, see .zcode runner), so
 * run this against a throwaway database only.
 *
 * Covers: the Admin Console web-search key (encrypted, masked, never returned),
 * web_search -> tool result -> clickable web citations on the assistant message,
 * fetch_web_page reading a page, and clearing the key hiding the web tools.
 *
 * Usage:
 *   FOLIO_BASE_URL=http://127.0.0.1:3101 FOLIO_SMOKE_PAGE_URL=http://127.0.0.1:PORT/page \
 *     node tests/e2e/api-web-search.smoke.mjs
 */
import http from 'node:http';

const BASE = process.env.FOLIO_BASE_URL || 'http://127.0.0.1:3101';
const COOKIE = process.env.FOLIO_COOKIE || '';
const PAGE_URL = process.env.FOLIO_SMOKE_PAGE_URL || '';
const SERPER_KEY = process.env.FOLIO_SMOKE_SERPER_KEY || 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';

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
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ data: [{ embedding: Array.from({ length: 8 }, (_, i) => Math.sin(i)) }] }));
          return;
        }
        if (req.method === 'POST' && url.startsWith('/v1/chat/completions')) {
          const msgs = Array.isArray(body.messages) ? body.messages : [];
          const toolNames = Array.isArray(body.tools)
            ? body.tools.map((t) => t?.function?.name).filter(Boolean)
            : [];
          const hasTools = toolNames.length > 0;
          const hasToolMessage = msgs.some((m) => m.role === 'tool');
          const lastUser = [...msgs].reverse().find((m) => m.role === 'user');
          const userText = typeof lastUser?.content === 'string' ? lastUser.content : '';
          server.lastToolNames = toolNames;
          server.lastSystem = String(msgs.find((m) => m.role === 'system')?.content || '');

          const emitToolCall = (name, args) => {
            const json = JSON.stringify(args);
            if (body.stream) {
              res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
              res.write(
                `data: ${JSON.stringify({
                  choices: [{ delta: { tool_calls: [{ index: 0, id: `call_${name}`, type: 'function', function: { name, arguments: '' } }] } }],
                })}\n\n`
              );
              for (let i = 0; i < json.length; i += 10) {
                res.write(
                  `data: ${JSON.stringify({
                    choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: json.slice(i, i + 10) } }] } }],
                  })}\n\n`
                );
              }
              res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
              res.write('data: [DONE]\n\n');
              res.end();
            } else {
              res.writeHead(200, { 'content-type': 'application/json' });
              res.end(
                JSON.stringify({
                  choices: [
                    {
                      message: {
                        role: 'assistant',
                        content: null,
                        tool_calls: [{ id: `call_${name}`, type: 'function', function: { name, arguments: json } }],
                      },
                      finish_reason: 'tool_calls',
                    },
                  ],
                })
              );
            }
          };

          if (hasTools && !hasToolMessage && userText.includes('SEARCH_WEB')) {
            emitToolCall('web_search', { query: 'folio web smoke', limit: 3 });
            return;
          }
          if (hasTools && !hasToolMessage && userText.includes('READ_PAGE')) {
            emitToolCall('fetch_web_page', { url: PAGE_URL });
            return;
          }

          let reply = 'Plain mock reply.';
          if (hasToolMessage) {
            const toolMsg = msgs.find((m) => m.role === 'tool');
            const out = String(toolMsg?.content || '');
            // Cite the exact citation numbers the tool assigned (note sources,
            // if any, are numbered first, so web results may start at [2]).
            try {
              const parsed = JSON.parse(out);
              if (Array.isArray(parsed.results) && parsed.results.length > 0) {
                const nums = parsed.results.map((r) => r.citation).filter(Boolean);
                reply = `Web says: first ${nums[0] || '[1]'} and second ${nums[1] || nums[0] || '[2]'}.`;
              } else if (parsed.citation) {
                reply = `The page says: page detail ${parsed.citation}.`;
              } else {
                reply = 'Tool answered.';
              }
            } catch {
              reply = 'Tool answered.';
            }
          }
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
  if (!PAGE_URL) throw new Error('FOLIO_SMOKE_PAGE_URL is required (the runner provides the mock Serper/page service)');
  const mock = await startMockAi();
  let noteId = null;
  try {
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

    console.log('\n== Web search settings (Admin Console) ==');
    const initial = await api('/api/admin/web-search');
    check('GET /api/admin/web-search -> 200', initial.status === 200, `got ${initial.status}`);
    check('starts unconfigured', initial.data?.webSearch?.configured === false, JSON.stringify(initial.data?.webSearch));

    const saved = await api('/api/admin/web-search', { method: 'PUT', json: { serperApiKey: SERPER_KEY } });
    check('PUT saves the Serper key -> 200', saved.status === 200, `got ${saved.status}`);
    check(
      'key is masked in the response',
      saved.data?.webSearch?.configured === true &&
        saved.data?.webSearch?.hasSerperApiKey === true &&
        typeof saved.data?.webSearch?.serperApiKeyHint === 'string',
      JSON.stringify(saved.data?.webSearch)
    );
    check('the raw key is never returned', !JSON.stringify(saved.data).includes(SERPER_KEY));
    check('a valid-format key raises no warning', saved.data?.webSearch?.keyWarning == null, JSON.stringify(saved.data?.webSearch?.keyWarning));
    const overview = await api('/api/admin/overview');
    check(
      'admin overview reports web search configured without the key',
      overview.data?.webSearch?.configured === true && !JSON.stringify(overview.data).includes(SERPER_KEY),
      JSON.stringify(overview.data?.webSearch)
    );

    console.log('\n== A wrong-provider key is rejected on save and by Test Key ==');
    const groqKey = 'gsk_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789AbCdEfGhIjKl';
    const wrongSave = await api('/api/admin/web-search', { method: 'PUT', json: { serperApiKey: groqKey } });
    check('PUT rejects a Groq key with a specific message -> 400', wrongSave.status === 400 && /Groq/.test(String(wrongSave.data?.error)), `${wrongSave.status} ${JSON.stringify(wrongSave.data)}`);
    const stillGood = await api('/api/admin/web-search');
    check('the previously saved key is kept after the rejected save', stillGood.data?.webSearch?.configured === true && stillGood.data?.webSearch?.keyWarning == null);
    const testWrong = await api('/api/admin/web-search', { method: 'POST', json: { serperApiKey: groqKey } });
    check('Test Key rejects a Groq key without calling Serper', testWrong.status === 400 && /Groq/.test(String(testWrong.data?.message)), `${testWrong.status} ${JSON.stringify(testWrong.data)}`);
    const testStored = await api('/api/admin/web-search', { method: 'POST', json: {} });
    check('Test Key succeeds for the stored good key', testStored.status === 200 && testStored.data?.ok === true, `${testStored.status} ${JSON.stringify(testStored.data)}`);

    console.log('\n== Multiple Serper keys (rotation) ==');
    const backupKey = 'b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3';
    const withBackup = await api('/api/admin/web-search', {
      method: 'PUT',
      json: { serperApiKey: SERPER_KEY, serperApiKeys: [backupKey] },
    });
    check('PUT saves primary + backup key -> 200', withBackup.status === 200, `got ${withBackup.status} ${JSON.stringify(withBackup.data)}`);
    check(
      'backup key is counted and masked',
      withBackup.data?.webSearch?.backupKeyCount === 1 &&
        withBackup.data?.webSearch?.keyCount === 2 &&
        !JSON.stringify(withBackup.data).includes(backupKey),
      JSON.stringify(withBackup.data?.webSearch)
    );
    const wrongBackup = await api('/api/admin/web-search', {
      method: 'PUT',
      json: { serperApiKeys: [groqKey] },
    });
    check('PUT rejects a wrong-provider backup key', wrongBackup.status === 400 && /Groq/.test(String(wrongBackup.data?.error)), `${wrongBackup.status} ${JSON.stringify(wrongBackup.data)}`);
    const testMulti = await api('/api/admin/web-search', { method: 'POST', json: {} });
    check('Test Key reports the key count', testMulti.status === 200 && testMulti.data?.ok === true && /2/.test(String(testMulti.data?.message)), JSON.stringify(testMulti.data));
    const clearBackups = await api('/api/admin/web-search', { method: 'PUT', json: { clearSerperApiKeys: true } });
    check('clear backups -> 200, primary kept', clearBackups.status === 200 && clearBackups.data?.webSearch?.backupKeyCount === 0 && clearBackups.data?.webSearch?.keyCount === 1, JSON.stringify(clearBackups.data?.webSearch));
    // Restore primary only for the chat part of the smoke.
    await api('/api/admin/web-search', { method: 'PUT', json: { serperApiKey: SERPER_KEY } });

    console.log('\n== Chat: web tools are offered and web_search becomes citations ==');
    const note = await api('/api/notes', {
      method: 'POST',
      json: { title: 'Web Smoke Note', type: 'Note', content: 'A note for the web search smoke test.', folder: 'Unfiled' },
    });
    check('create note -> 201', note.status === 201, `got ${note.status}`);
    noteId = note.data?.id;

    const chatRes = await fetch(`${BASE}/api/ai/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(COOKIE ? { cookie: COOKIE } : {}) },
      body: JSON.stringify({ question: 'SEARCH_WEB what is new?', scope: 'all', stream: true, agentic: true }),
    });
    check(
      'streaming chat -> 200 SSE',
      chatRes.status === 200 && (chatRes.headers.get('content-type') || '').includes('text/event-stream'),
      `got ${chatRes.status}`
    );
    const events = parseSse(await chatRes.text());
    check(
      'web_search tool_call was emitted',
      events.some((e) => e.type === 'tool_call' && e.name === 'web_search'),
      JSON.stringify(events.filter((e) => e.type === 'tool_call'))
    );
    const toolResult = events.find((e) => e.type === 'tool_result' && e.name === 'web_search');
    check(
      'web_search succeeded with numbered results',
      Boolean(toolResult) &&
        toolResult.error === false &&
        toolResult.output.includes('Result One') &&
        /"citation":"\[\d+\]"/.test(toolResult.output),
      String(toolResult?.output).slice(0, 300)
    );
    check(
      'model received the web tools',
      Array.isArray(mock.server.lastToolNames) &&
        mock.server.lastToolNames.includes('web_search') &&
        mock.server.lastToolNames.includes('fetch_web_page'),
      JSON.stringify(mock.server.lastToolNames)
    );
    check(
      'system prompt mentions the web tools and citations',
      String(mock.server.lastSystem).includes('web_search') && String(mock.server.lastSystem).includes('cite the results')
    );

    const done = events.find((e) => e.type === 'done');
    const citations = done?.citations || [];
    const webCitations = citations.filter((c) => c.url);
    check(
      'done carries the cited web sources with their URLs',
      webCitations.length === 2 &&
        webCitations.some((c) => c.url === 'https://example.com/one') &&
        webCitations.some((c) => c.url === 'https://example.com/two'),
      JSON.stringify(citations)
    );
    check(
      'web citations have an empty noteId (they are not notes)',
      webCitations.every((c) => c.noteId === ''),
      JSON.stringify(webCitations)
    );

    const ws = await api('/api/workspace');
    const thread = (ws.data?.aiThreads || []).find((t) => t.kind === 'workspace');
    const loaded = thread ? await api(`/api/ai/chat/threads/${thread.id}`) : { data: null };
    const assistant = (loaded.data?.messages || []).filter((m) => m.role === 'assistant').pop();
    check(
      'web citations persist with the assistant message',
      (assistant?.citations || []).some((c) => c.url === 'https://example.com/one'),
      JSON.stringify(assistant?.citations)
    );
    check(
      'the web_search tool call persists with the message',
      (assistant?.toolCalls || []).some((c) => c.name === 'web_search' && c.status === 'complete'),
      JSON.stringify(assistant?.toolCalls?.map((c) => c.name))
    );

    console.log('\n== Chat: fetch_web_page reads a page and cites it ==');
    const pageRes = await fetch(`${BASE}/api/ai/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(COOKIE ? { cookie: COOKIE } : {}) },
      body: JSON.stringify({ question: 'READ_PAGE please', scope: 'all', stream: true, agentic: true }),
    });
    const pageEvents = parseSse(await pageRes.text());
    const pageResult = pageEvents.find((e) => e.type === 'tool_result' && e.name === 'fetch_web_page');
    check(
      'fetch_web_page succeeded with readable text',
      Boolean(pageResult) && pageResult.error === false && pageResult.output.includes('Readable Page Body'),
      String(pageResult?.output).slice(0, 300)
    );
    const pageDone = pageEvents.find((e) => e.type === 'done');
    check(
      'page citation links to the fetched URL',
      (pageDone?.citations || []).some((c) => c.url === PAGE_URL),
      JSON.stringify(pageDone?.citations)
    );

    console.log('\n== Removing the key hides the web tools ==');
    const cleared = await api('/api/admin/web-search', { method: 'PUT', json: { clearSerperApiKey: true } });
    check(
      'clear key -> 200 and unconfigured',
      cleared.status === 200 && cleared.data?.webSearch?.configured === false,
      JSON.stringify(cleared.data?.webSearch)
    );
    const afterClear = await fetch(`${BASE}/api/ai/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(COOKIE ? { cookie: COOKIE } : {}) },
      body: JSON.stringify({ question: 'SEARCH_WEB again', scope: 'all', stream: false, agentic: true }),
    });
    check('chat still answers after clearing', afterClear.status === 200, `got ${afterClear.status}`);
    check(
      'web tools are no longer offered to the model',
      !Array.isArray(mock.server.lastToolNames) || !mock.server.lastToolNames.includes('web_search'),
      JSON.stringify(mock.server.lastToolNames)
    );

    console.log(`\n${passed} passed, ${failed} failed`);
    if (failures.length) {
      console.log('Failures:');
      for (const f of failures) console.log(` - ${f}`);
      process.exitCode = 1;
    }
  } finally {
    if (noteId) await api(`/api/notes/${noteId}`, { method: 'DELETE' });
    mock.server.close();
  }
}

main().catch((e) => {
  console.error('smoke aborted:', e);
  process.exit(2);
});
