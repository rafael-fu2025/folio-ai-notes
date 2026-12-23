/**
 * End-to-end smoke test for chat attachments against a running Folio server.
 * Starts a mock OpenAI-compatible server, points Folio at it (saving the
 * original AI config first and restoring it afterwards), then verifies:
 *  - upload (text + image + wide-format binary) with no type/size rejection
 *  - chat request includes extracted text in the prompt + vision part for images
 *  - user chat message persists attachment metadata
 *  - attachment download headers are safe; delete works
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';

const BASE = process.env.FOLIO_BASE_URL || 'http://127.0.0.1:3000';
const COOKIE = process.env.FOLIO_COOKIE || '';

function readDatabaseUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  for (const file of ['.env.local', '.env']) {
    try {
      const raw = fs.readFileSync(path.resolve(process.cwd(), file), 'utf8');
      const m = raw.match(/^DATABASE_URL\s*=\s*"?([^"\n]+)"?\s*$/m);
      if (m) return m[1];
    } catch {
      // ignore missing env files
    }
  }
  return '';
}

/** Snapshot system_ai_settings row so the test can restore it exactly. */
async function snapshotAiSettings() {
  const url = readDatabaseUrl();
  if (!url) return null;
  const client = new pg.Client({ connectionString: url });
  try {
    await client.connect();
    const res = await client.query(
      `SELECT provider, base_url, model, model_display_name, api_key_enc, api_keys_enc,
              temperature, tone, system_prompt, active_profile_id
       FROM system_ai_settings WHERE id = 1`
    );
    return res.rows[0] || null;
  } catch {
    return null;
  } finally {
    await client.end().catch(() => undefined);
  }
}

async function restoreAiSettings(row) {
  const url = readDatabaseUrl();
  if (!row || !url) return false;
  const client = new pg.Client({ connectionString: url });
  try {
    await client.connect();
    await client.query(
      `UPDATE system_ai_settings
       SET provider = $1, base_url = $2, model = $3, model_display_name = $4,
           api_key_enc = $5, api_keys_enc = $6, temperature = $7, tone = $8,
           system_prompt = $9, active_profile_id = $10, updated_at = now()
       WHERE id = 1`,
      [
        row.provider,
        row.base_url,
        row.model,
        row.model_display_name,
        row.api_key_enc,
        row.api_keys_enc,
        row.temperature,
        row.tone,
        row.system_prompt,
        row.active_profile_id,
      ]
    );
    return true;
  } catch {
    return false;
  } finally {
    await client.end().catch(() => undefined);
  }
}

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
    const requests = [];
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
        requests.push({ url: req.url || '/', body });
        if (req.method === 'GET' && (req.url || '').startsWith('/v1/models')) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ data: [{ id: 'mock-model' }] }));
          return;
        }
        if (req.method === 'POST' && (req.url || '').startsWith('/v1/embeddings')) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ data: [{ embedding: Array.from({ length: 8 }, (_, i) => Math.sin(i)) }] }));
          return;
        }
        if (req.method === 'POST' && (req.url || '').startsWith('/v1/chat/completions')) {
          const reply = 'Attachment smoke reply.';
          if (body.stream) {
            res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
            for (const part of reply.match(/.{1,12}/g) || [reply]) {
              res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: part } }] })}\n\n`);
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
      const addr = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        requests,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

async function api(p, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  if (COOKIE) headers.cookie = COOKIE;
  let body;
  if (opts.json !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(opts.json);
  } else if (opts.form) {
    body = opts.form;
  }
  const res = await fetch(`${BASE}${p}`, { method: opts.method || 'GET', headers, body });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, data, headers: res.headers, text };
}

async function upload(name, bytes, mime) {
  const form = new FormData();
  form.append('file', new Blob([bytes], { type: mime }), name);
  return api('/api/chat/attachments', { method: 'POST', form });
}

async function main() {
  const mock = await startMockAi();
  const originalSettings = await snapshotAiSettings();
  try {
    console.log('\n== Save current AI config ==');
    const wsBefore = await api('/api/workspace');
    check('workspace loads', wsBefore.status === 200, `got ${wsBefore.status}`);

    const cfg = await api('/api/admin/ai', {
      method: 'PUT',
      json: {
        provider: 'local',
        endpointUrl: `${mock.baseUrl}/v1/chat/completions`,
        model: 'mock-model',
        temperature: 0.3,
        tone: 'concise',
        systemPrompt: 'You are Folio.',
      },
    });
    check('configure mock AI -> 200', cfg.status === 200, `got ${cfg.status} ${JSON.stringify(cfg.data)}`);

    console.log('\n== Upload attachments (wide format support) ==');
    const textUp = await upload('quarterly-report.txt', Buffer.from('Quarterly revenue grew 20%.'), 'text/plain');
    check('text upload -> 201', textUp.status === 201, `got ${textUp.status} ${JSON.stringify(textUp.data)}`);
    check('text extracted', textUp.data?.hasText === true && textUp.data?.textChars > 0);

    const unknownExt = await upload('weird.customfmt', Buffer.from('custom format body text'), 'application/x-weird');
    check('unknown format accepted (no allowlist)', unknownExt.status === 201, `got ${unknownExt.status}`);

    const bigText = 'A'.repeat(2 * 1024 * 1024);
    const bigUp = await upload('large-2mb.log', Buffer.from(bigText), 'text/plain');
    check('large file accepted (no size cap)', bigUp.status === 201 && bigUp.data?.sizeBytes === 2 * 1024 * 1024, `got ${bigUp.status} ${bigUp.data?.sizeBytes}`);

    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64'
    );
    const imgUp = await upload('pixel.png', png, 'image/png');
    check('image upload -> 201', imgUp.status === 201, `got ${imgUp.status}`);
    check('image marked for vision', imgUp.data?.image === true && imgUp.data?.kind === 'image');

    const imgId = imgUp.data?.id;
    const getImg = await fetch(`${BASE}/api/chat/attachments/${imgId}`, {
      headers: COOKIE ? { cookie: COOKIE } : {},
    });
    check('image GET -> 200 inline png', getImg.status === 200 && getImg.headers.get('content-type') === 'image/png', `got ${getImg.status} ${getImg.headers.get('content-type')}`);
    check('image GET has nosniff + CSP', getImg.headers.get('x-content-type-options') === 'nosniff' && (getImg.headers.get('content-security-policy') || '').includes('sandbox'));

    console.log('\n== Chat with attachments ==');
    const noteRes = await api('/api/notes', {
      method: 'POST',
      json: { title: 'Attachment chat note', type: 'Note', content: '# Attachment chat note\n\nContext.' },
    });
    check('note created', noteRes.status === 201, `got ${noteRes.status}`);
    const noteId = noteRes.data?.id;

    mock.requests.length = 0;
    const chatRes = await fetch(`${BASE}/api/ai/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(COOKIE ? { cookie: COOKIE } : {}) },
      body: JSON.stringify({
        question: 'What does the report say?',
        scope: 'note',
        noteId,
        stream: true,
        agentic: false,
        attachmentIds: [textUp.data.id, imgUp.data.id],
      }),
    });
    const chatText = await chatRes.text();
    check('chat stream -> 200 SSE', chatRes.status === 200 && chatText.includes('"type":"done"'), `got ${chatRes.status}`);

    const chatReq = [...mock.requests].reverse().find((r) => r.url.startsWith('/v1/chat/completions'));
    const messages = chatReq?.body?.messages || [];
    const lastUser = [...messages].reverse().find((m) => m.role === 'user');
    const parts = Array.isArray(lastUser?.content) ? lastUser.content : [{ type: 'text', text: lastUser?.content || '' }];
    const combinedText = parts.map((p) => (p.type === 'text' ? p.text : '')).join('\n');
    check('prompt includes extracted file text', combinedText.includes('Quarterly revenue grew 20%'), combinedText.slice(0, 200));
    check('prompt includes attachment header', combinedText.includes('quarterly-report.txt'));
    check('vision image part sent', parts.some((p) => p.type === 'image_url' && String(p.image_url?.url || '').startsWith('data:image/png;base64,')));

    console.log('\n== Attachment-only chat (empty question) ==');
    mock.requests.length = 0;
    const onlyAttRes = await fetch(`${BASE}/api/ai/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(COOKIE ? { cookie: COOKIE } : {}) },
      body: JSON.stringify({
        question: '',
        scope: 'note',
        noteId,
        stream: false,
        agentic: false,
        attachmentIds: [textUp.data.id],
      }),
    });
    const onlyAttJson = await onlyAttRes.json().catch(() => ({}));
    check('attachment-only chat -> 200', onlyAttRes.status === 200 && Boolean(onlyAttJson.text), `got ${onlyAttRes.status} ${JSON.stringify(onlyAttJson).slice(0, 200)}`);

    console.log('\n== Persistence of attachment metadata ==');
    const wsAfter = await api('/api/workspace');
    const msgs = wsAfter.data?.aiMessages || [];
    const userMsgs = msgs.filter((m) => m.role === 'user');
    const withAtt = userMsgs.find((m) => Array.isArray(m.attachments) && m.attachments.length > 0);
    check('user chat message persists attachments', Boolean(withAtt), JSON.stringify(userMsgs.slice(-4)));

    console.log('\n== Security / ownership ==');
    const badUpload = await api('/api/chat/attachments', {
      method: 'POST',
      form: new FormData(),
    });
    check('upload without file -> 400', badUpload.status === 400, `got ${badUpload.status}`);

    // Delete attachments
    for (const id of [textUp.data.id, imgUp.data.id, unknownExt.data?.id, bigUp.data?.id]) {
      if (!id) continue;
      const del = await api(`/api/chat/attachments/${id}`, { method: 'DELETE' });
      check(`delete ${id.slice(0, 8)} -> 200`, del.status === 200, `got ${del.status}`);
    }
  } finally {
    // Restore the exact AI settings row captured before the test (includes secrets).
    const restored = await restoreAiSettings(originalSettings);
    console.log('  (restored original AI config:', restored ? 'ok' : 'skipped — snapshot unavailable', ')');
    await mock.close();
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) {
    console.log('Failures:', failures);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
