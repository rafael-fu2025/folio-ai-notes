/**
 * End-to-end AI smoke test against a running Folio server (local mode or admin cookie).
 * Starts an in-process mock OpenAI-compatible server, configures Folio to use it,
 * then exercises chat (streaming), brief, enhance, transform, study, proposals, and reindex.
 *
 * Usage:
 *   FOLIO_BASE_URL=http://127.0.0.1:3101 node tests/e2e/api-ai.smoke.mjs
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
          // Record the model each request asked for (used to verify model overrides).
          server.lastModel = typeof body.model === 'string' ? body.model : '';
          const msgs = Array.isArray(body.messages) ? body.messages : [];
          const sys = msgs.filter((m) => m.role === 'system').map((m) => String(m.content)).join('\n');
          const lastUser = [...msgs].reverse().find((m) => m.role === 'user');
          const userText = typeof lastUser?.content === 'string' ? lastUser.content : '';
          let reply = 'Mock reply';
          if (sys.includes('transcript proofreader')) {
            // Context-aware correction suggestion: fix segment 0 only.
            const m0 = userText.match(/\[0\] \[[^\]]+\] [^:]+: (.+)/);
            const first = m0 ? m0[1].trim() : 'coober net ease';
            const fixed = first.replace(/coober net ease/i, 'Kubernetes').replace(/big query/i, 'BigQuery');
            reply = JSON.stringify({
              corrections:
                fixed !== first
                  ? [{ index: 0, corrected: fixed, reason: 'Product name recognized from note context' }]
                  : [],
            });
          } else if (sys.includes('Action Planner') || userText.includes('action proposals')) {
            reply = JSON.stringify([
              { target: 'Email', title: 'Follow up with Alice', payload: 'Hi Alice, thanks for the meeting.' },
              { target: 'Slack', title: 'Post summary', payload: 'Summary: discussed roadmap.' },
            ]);
          } else if (userText.includes('study flashcards')) {
            reply = JSON.stringify([
              { front: 'What is Folio?', back: 'An AI note-taking workspace.' },
              { front: 'What is pgvector?', back: 'A Postgres vector extension.' },
            ]);
          } else if (userText.includes('multiple-choice') || sys.includes('multiple-choice')) {
            reply = JSON.stringify([
              { question: 'What does Folio use for search?', options: ['MySQL', 'PostgreSQL + pgvector', 'Redis', 'MongoDB'], answerIndex: 1, explanation: 'It uses Postgres with pgvector.' },
            ]);
          } else if (sys.includes('Socratic') || sys.includes('study tutor')) {
            reply = 'Great question! What do you think the main idea is?';
          } else if (sys.includes('audio study narrator') || userText.includes('spoken overview')) {
            reply = 'Welcome to this overview. Folio helps you take notes with AI.';
          } else if (sys.includes('Enhance') || userText.includes('Enhance this note')) {
            reply = '## Key Decisions\n- Ship the feature\n\n## Action Items\n- [ ] Follow up @alice due:2026-12-31';
          } else if (userText.includes('---BEGIN TEXT---')) {
            reply = 'Tightened version of the selected text.';
          } else if (sys.includes('grounded') || userText.includes('---BEGIN NOTE CONTEXT---')) {
            reply = 'Based on your notes [1], Folio supports AI chat.';
          } else if (userText.includes('summary') || userText.includes('takeaways')) {
            reply = '- Point one\n- Point two\n- Point three';
          } else {
            reply = 'Mock AI reply';
          }

          if (body.stream) {
            res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
            const parts = reply.match(/.{1,20}/g) || [reply];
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
        modelDisplayName: 'Mock Friendly Model',
        temperature: 0.3,
        tone: 'concise',
        systemPrompt: 'You are Folio, a grounded personal knowledge assistant.',
      },
    });
    check('PUT /api/admin/ai -> 200', cfg.status === 200, `got ${cfg.status} ${JSON.stringify(cfg.data)}`);
    check('response does not contain plaintext key', !JSON.stringify(cfg.data).includes('"apiKey":"sk-'));
    check('PUT /api/admin/ai saves model display name', cfg.data?.aiConfig?.modelDisplayName === 'Mock Friendly Model', JSON.stringify(cfg.data?.aiConfig));

    const test = await api('/api/ai/test', {
      method: 'POST',
      json: { provider: 'local', endpointUrl: `${mock.baseUrl}/v1/chat/completions`, model: 'mock-model' },
    });
    check('POST /api/ai/test -> ok', test.status === 200 && test.data?.ok === true, JSON.stringify(test.data));

    const models = await api('/api/ai/models', {
      method: 'POST',
      json: { provider: 'local', endpointUrl: `${mock.baseUrl}/v1/chat/completions`, model: 'mock-model' },
    });
    check('POST /api/ai/models finds mock-model', models.status === 200 && (models.data?.models || []).includes('mock-model'), JSON.stringify(models.data));

    console.log('\n== Create note and exercise AI features ==');
    const created = await api('/api/notes', {
      method: 'POST',
      json: {
        title: 'AI Smoke Note',
        type: 'Meeting',
        content: '# AI Smoke Note\n\nFolio supports AI chat and summaries. Decision: ship it. Action: follow up with Alice.',
      },
    });
    check('create note -> 201', created.status === 201, `got ${created.status}`);
    const noteId = created.data?.id;

    // Chat streaming
    const chatRes = await fetch(`${BASE}/api/ai/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(COOKIE ? { cookie: COOKIE } : {}) },
      body: JSON.stringify({ question: 'What does Folio support?', scope: 'note', noteId, stream: true }),
    });
    check('chat stream -> 200 SSE', chatRes.status === 200 && (chatRes.headers.get('content-type') || '').includes('text/event-stream'), `got ${chatRes.status}`);
    const chatText = await chatRes.text();
    check('chat stream contains delta events', chatText.includes('"type":"delta"'));
    check('chat stream contains done with citations', chatText.includes('"type":"done"') && chatText.includes('"citations"'));
    check('chat stream citations resolve to note', chatText.includes(noteId || 'missing-id'));

    // Non-stream chat
    const chat2 = await api('/api/ai/chat', { method: 'POST', json: { question: 'Summarize', scope: 'note', noteId } });
    check('chat non-stream -> 200 with text', chat2.status === 200 && typeof chat2.data?.text === 'string', JSON.stringify(chat2.data).slice(0, 200));

    // Brief with layout
    const brief = await api('/api/ai/brief', { method: 'POST', json: { noteId, layout: 'checkin' } });
    check('brief -> 200 bullets + layout', brief.status === 200 && Array.isArray(brief.data?.bullets) && brief.data?.layout === 'checkin', JSON.stringify(brief.data).slice(0, 200));

    // Enhance
    const enhance = await api('/api/ai/enhance', { method: 'POST', json: { noteId } });
    check('enhance -> 200 blocks', enhance.status === 200 && Array.isArray(enhance.data?.blocks) && enhance.data.blocks.some((b) => b.kind === 'ai'), JSON.stringify(enhance.data).slice(0, 200));

    // Model override from the chat selector: note-screen routes use the requested model.
    console.log('\n== Note-screen AI routes honor the model chosen in chat ==');
    const twoModels = await api('/api/admin/ai', {
      method: 'PUT',
      json: {
        provider: 'local',
        endpointUrl: `${mock.baseUrl}/v1/chat/completions`,
        model: 'mock-model',
        models: [
          { id: 'mock-model', displayName: 'Mock Friendly Model', logo: '' },
          { id: 'mock-alt', displayName: 'Mock Alt Model', logo: '' },
        ],
      },
    });
    check('configure two models -> 200', twoModels.status === 200, `got ${twoModels.status}`);
    await api('/api/ai/enhance', { method: 'POST', json: { noteId } });
    check('enhance without model uses the default model', mock.server.lastModel === 'mock-model', `got ${mock.server.lastModel}`);
    const enhanceAlt = await api('/api/ai/enhance', { method: 'POST', json: { noteId, model: 'mock-alt' } });
    check('enhance with model=mock-alt -> 200', enhanceAlt.status === 200, `got ${enhanceAlt.status}`);
    check('enhance used the requested model', mock.server.lastModel === 'mock-alt', `got ${mock.server.lastModel}`);
    const briefAlt = await api('/api/ai/brief', { method: 'POST', json: { noteId, layout: 'checkin', model: 'mock-alt' } });
    check('brief used the requested model', briefAlt.status === 200 && mock.server.lastModel === 'mock-alt', `got ${mock.server.lastModel}`);
    const transformAlt = await api('/api/ai/transform', { method: 'POST', json: { noteId, mode: 'tighten', selectedText: 'Some text', model: 'mock-alt' } });
    check('transform used the requested model', transformAlt.status === 200 && mock.server.lastModel === 'mock-alt', `got ${mock.server.lastModel}`);
    const metaAlt = await api('/api/ai/note-meta', { method: 'POST', json: { noteId, content: 'Some note content about Alpha', model: 'mock-alt' } });
    check('note-meta used the requested model', metaAlt.status === 200 && mock.server.lastModel === 'mock-alt', `got ${mock.server.lastModel}`);
    const unknownModel = await api('/api/ai/enhance', { method: 'POST', json: { noteId, model: 'not-a-configured-model' } });
    check('an unknown model falls back to the default (no error)', unknownModel.status === 200 && mock.server.lastModel === 'mock-model', `${unknownModel.status} ${mock.server.lastModel}`);
    // Restore the single-model config for the rest of the smoke.
    await api('/api/admin/ai', {
      method: 'PUT',
      json: { provider: 'local', endpointUrl: `${mock.baseUrl}/v1/chat/completions`, model: 'mock-model', modelDisplayName: 'Mock Friendly Model', models: [] },
    });

    // Transform
    const transform = await api('/api/ai/transform', { method: 'POST', json: { noteId, mode: 'tighten', selectedText: 'Folio supports AI chat and summaries.' } });
    check('transform -> 200 with replaceSelection', transform.status === 200 && typeof transform.data?.text === 'string' && transform.data?.replaceSelection === true, JSON.stringify(transform.data).slice(0, 200));

    const badLang = await api('/api/ai/transform', { method: 'POST', json: { noteId, mode: 'translate', targetLanguage: 'klingon; drop table' } });
    check('transform unsupported language -> 400', badLang.status === 400, `got ${badLang.status}`);

    // Study
    const fc = await api('/api/ai/study', { method: 'POST', json: { noteId, action: 'flashcards' } });
    check('study flashcards -> cards', fc.status === 200 && Array.isArray(fc.data?.cards) && fc.data.cards.length > 0, JSON.stringify(fc.data).slice(0, 200));
    const quiz = await api('/api/ai/study', { method: 'POST', json: { noteId, action: 'quiz' } });
    check('study quiz -> questions', quiz.status === 200 && Array.isArray(quiz.data?.questions) && quiz.data.questions.length > 0, JSON.stringify(quiz.data).slice(0, 200));
    const tutor = await api('/api/ai/study', { method: 'POST', json: { noteId, action: 'tutor', question: 'Explain this', history: [{ role: 'user', text: 'hi' }, { role: 'tutor', text: 'hello' }] } });
    check('study tutor -> reply', tutor.status === 200 && typeof tutor.data?.reply === 'string', JSON.stringify(tutor.data).slice(0, 200));
    const audio = await api('/api/ai/study', { method: 'POST', json: { noteId, action: 'audio_overview' } });
    check('study audio_overview -> script', audio.status === 200 && typeof audio.data?.script === 'string', JSON.stringify(audio.data).slice(0, 200));

    // Proposals
    const proposals = await api('/api/ai/proposals', { method: 'POST', json: { noteId } });
    check('proposals -> 201 array', proposals.status === 201 && Array.isArray(proposals.data?.proposals) && proposals.data.proposals.length > 0, JSON.stringify(proposals.data).slice(0, 200));
    const propId = proposals.data?.proposals?.[0]?.id;
    if (propId) {
      const patched = await api(`/api/proposals/${propId}`, { method: 'PATCH', json: { status: 'approved' } });
      check('proposal approve -> 200', patched.status === 200, `got ${patched.status}`);
      const bad = await api(`/api/proposals/${propId}`, { method: 'PATCH', json: { status: 'bogus' } });
      check('proposal invalid status -> 400', bad.status === 400, `got ${bad.status}`);
    }

    // Transcript correction suggestions + approval-gated apply
    console.log('\n== Transcript correction suggestions (review before apply) ==');
    const segCreate = await api(`/api/notes/${noteId}/transcript`, {
      method: 'POST',
      json: {
        segments: [
          { speaker: 'Alice', startMs: 0, text: 'We shipped coober net ease today' },
          { speaker: 'You', startMs: 4000, text: 'Perfect, the rollout is complete.' },
        ],
      },
    });
    check('transcript segments created -> 201', segCreate.status === 201 && segCreate.data?.segments?.length === 2, JSON.stringify(segCreate.data).slice(0, 200));
    const segId = segCreate.data?.segments?.[0]?.id;
    const segId2 = segCreate.data?.segments?.[1]?.id;

    const sug = await api('/api/ai/transcript-correct', { method: 'POST', json: { noteId } });
    check('transcript-correct -> 200 suggestions', sug.status === 200 && Array.isArray(sug.data?.corrections), JSON.stringify(sug.data).slice(0, 300));
    const c0 = sug.data?.corrections?.[0];
    check('suggestion targets first segment with original + corrected', c0?.segmentId === segId && c0?.original === 'We shipped coober net ease today' && c0?.corrected === 'We shipped Kubernetes today', JSON.stringify(sug.data?.corrections));
    check('suggestion includes reason', typeof c0?.reason === 'string' && c0.reason.length > 0, JSON.stringify(c0));

    // Nothing may change before approval.
    const noteBefore = await api(`/api/notes/${noteId}`);
    const segBefore = noteBefore.data?.transcript || [];
    check('suggestions do not modify transcript', segBefore.length === 2 && segBefore[0]?.text === 'We shipped coober net ease today', JSON.stringify(segBefore));

    // Stale original (text changed since review) must be skipped, not overwrite.
    const stale = await api(`/api/notes/${noteId}/transcript`, {
      method: 'PATCH',
      json: { corrections: [{ segmentId: segId, original: 'something else', corrected: 'Overwrite' }] },
    });
    check('apply with stale original -> 200 skipped text_changed', stale.status === 200 && stale.data?.updatedCount === 0 && stale.data?.skipped?.[0]?.reason === 'text_changed', JSON.stringify(stale.data));

    const afterStale = await api(`/api/notes/${noteId}`);
    check('stale apply left transcript unchanged', afterStale.data?.transcript?.[0]?.text === 'We shipped coober net ease today', JSON.stringify(afterStale.data?.transcript));

    // Batch apply: approve only the first correction.
    const apply = await api(`/api/notes/${noteId}/transcript`, {
      method: 'PATCH',
      json: { corrections: [{ segmentId: segId, original: c0?.original, corrected: c0?.corrected }] },
    });
    check('apply approved correction -> 200 updatedCount 1', apply.status === 200 && apply.data?.updatedCount === 1 && apply.data?.updated?.[0]?.id === segId, JSON.stringify(apply.data));

    const afterApply = await api(`/api/notes/${noteId}`);
    const updatedSeg = afterApply.data?.transcript?.find((s) => s.id === segId);
    const untouchedSeg = afterApply.data?.transcript?.find((s) => s.id === segId2);
    check('approved correction replaced the original text', updatedSeg?.text === 'We shipped Kubernetes today', JSON.stringify(updatedSeg));
    check('unapproved segment was left untouched', untouchedSeg?.text === 'Perfect, the rollout is complete.', JSON.stringify(untouchedSeg));

    const badApply = await api(`/api/notes/${noteId}/transcript`, { method: 'PATCH', json: { corrections: [] } });
    check('empty correction batch -> 400', badApply.status === 400, `got ${badApply.status}`);
    const foreignApply = await api(`/api/notes/${noteId}/transcript`, {
      method: 'PATCH',
      json: { corrections: [{ segmentId: '00000000-0000-0000-0000-000000000099', original: 'a', corrected: 'b' }] },
    });
    check('missing segment in batch is skipped', foreignApply.status === 200 && foreignApply.data?.updatedCount === 0 && foreignApply.data?.skipped?.[0]?.reason === 'not_found', JSON.stringify(foreignApply.data));

    // Reindex (embeddings via mock)
    const reindex = await api('/api/ai/reindex', { method: 'POST' });
    check('reindex -> 200 with embeddings', reindex.status === 200 && reindex.data?.ok === true && reindex.data?.embeddingsCreated >= 1, JSON.stringify(reindex.data).slice(0, 200));

    // Edit note: embeddings should be preserved via content-hash reuse (not wiped)
    const edited = await api(`/api/notes/${noteId}`, {
      method: 'PATCH',
      json: { content: '# AI Smoke Note\n\nFolio supports AI chat and summaries. Decision: ship it. Action: follow up with Alice.\n\nAppended line.' },
    });
    check('edit note after reindex -> 200', edited.status === 200, `got ${edited.status}`);
    // Query chunks via chat RAG scope (mock embed returns same vector; should find via FTS anyway)
    const ragChat = await api('/api/ai/chat', { method: 'POST', json: { question: 'What does Folio support?', scope: 'all' } });
    check('chat scope all -> 200', ragChat.status === 200 && typeof ragChat.data?.text === 'string', JSON.stringify(ragChat.data).slice(0, 200));

    // Workspace payload must not leak endpoint/keys
    const ws = await api('/api/workspace');
    check('workspace payload hides endpoint', ws.status === 200 && ws.data?.aiConfig?.endpointUrl === '' && ws.data?.aiConfig?.apiKey === '', JSON.stringify(ws.data?.aiConfig));
    check('workspace payload reports endpointConfigured', ws.data?.aiConfig?.endpointConfigured === true);
    check('workspace payload exposes model display name', ws.data?.aiConfig?.modelDisplayName === 'Mock Friendly Model', JSON.stringify(ws.data?.aiConfig));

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
  console.error('AI smoke test crashed:', err);
  process.exitCode = 1;
});
