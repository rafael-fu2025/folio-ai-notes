/**
 * API security smoke checks against a running Folio server.
 *
 * Usage:
 *   FOLIO_BASE_URL=http://127.0.0.1:3100 node tests/e2e/api-security.smoke.mjs
 *
 * The server must be started with FOLIO_LOCAL_MODE=false and a clean-ish test DB.
 */
const BASE = process.env.FOLIO_BASE_URL || 'http://127.0.0.1:3000';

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

class Session {
  constructor() {
    this.cookie = '';
  }
  async req(path, opts = {}) {
    const headers = { ...(opts.headers || {}) };
    if (this.cookie) headers.cookie = this.cookie;
    if (opts.json !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(`${BASE}${path}`, {
      method: opts.method || 'GET',
      headers,
      body: opts.json !== undefined ? JSON.stringify(opts.json) : opts.body,
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) {
      const m = setCookie.match(/folio_session=([^;]+)/);
      if (m) this.cookie = `folio_session=${m[1]}`;
      if (m && m[1] === '') this.cookie = '';
    }
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    return { status: res.status, data, headers: res.headers, res };
  }
}

async function main() {
  const suffix = Date.now().toString(36);
  const owner = new Session();
  const member = new Session();
  const anon = new Session();

  console.log('\n== Anonymous access is rejected ==');
  {
    const r1 = await anon.req('/api/workspace');
    check('GET /api/workspace -> 401', r1.status === 401, `got ${r1.status}`);
    const r2 = await anon.req('/api/admin/overview');
    check('GET /api/admin/overview -> 401', r2.status === 401, `got ${r2.status}`);
    const r3 = await anon.req('/api/notes');
    check('GET /api/notes -> 401', r3.status === 401, `got ${r3.status}`);
    const r4 = await anon.req('/api/auth/me');
    check('GET /api/auth/me -> 401', r4.status === 401, `got ${r4.status}`);
    const r5 = await fetch(`${BASE}/admin`, { redirect: 'manual' });
    check('GET /admin redirects', r5.status >= 300 && r5.status < 400, `got ${r5.status}`);
  }

  console.log('\n== Registration / login ==');
  {
    const r1 = await owner.req('/api/auth/register', {
      method: 'POST',
      json: { email: `owner+${suffix}@test.local`, password: 'secret123', name: 'Owner' },
    });
    check('first register -> 200/201', r1.status === 200 || r1.status === 201, `got ${r1.status} ${JSON.stringify(r1.data)}`);
    check('register response includes tier', Boolean(r1.data?.user?.tier), JSON.stringify(r1.data?.user));
    check('owner is admin', r1.data?.user?.isAdmin === true);
    check('owner has session cookie', owner.cookie.length > 0);

    const r2 = await member.req('/api/auth/register', {
      method: 'POST',
      json: { email: `member+${suffix}@test.local`, password: 'secret123', name: 'Member' },
    });
    check('second register -> 200/201', r2.status === 200 || r2.status === 201, `got ${r2.status}`);
    check('member is not admin', r2.data?.user?.isAdmin === false);
    check('member role is member', r2.data?.user?.role === 'member', JSON.stringify(r2.data?.user));
  }

  console.log('\n== Admin authorization ==');
  {
    const r1 = await member.req('/api/admin/overview');
    check('member admin overview -> 403', r1.status === 403, `got ${r1.status}`);
    const r2 = await member.req('/api/admin/users', { method: 'POST', json: { email: 'x@y.z', password: 'secret123' } });
    check('member admin create user -> 403', r2.status === 403, `got ${r2.status}`);
    const r3 = await owner.req('/api/admin/overview');
    check('owner admin overview -> 200', r3.status === 200, `got ${r3.status}`);
    const json = JSON.stringify(r3.data);
    check('admin overview masks apiKey (no plaintext)', !json.includes('apiKey":"sk-'), 'suspicious key present');
    check('admin overview has masked config flags', r3.data?.aiConfig && 'hasApiKey' in r3.data.aiConfig);
  }

  console.log('\n== CSRF same-origin ==');
  {
    const r = await owner.req('/api/notes', {
      method: 'POST',
      headers: { origin: 'https://evil.example' },
      json: { title: 'csrf attempt' },
    });
    check('cross-origin POST -> 403', r.status === 403, `got ${r.status}`);
  }

  console.log('\n== Cross-tenant ownership ==');
  let ownerNoteId = '';
  let memberNoteId = '';
  {
    const r1 = await owner.req('/api/notes', { method: 'POST', json: { title: 'Owner secret note', content: 'top secret' } });
    check('owner create note -> 201', r1.status === 201, `got ${r1.status} ${JSON.stringify(r1.data)}`);
    ownerNoteId = r1.data?.id;
    const r2 = await member.req('/api/notes', { method: 'POST', json: { title: 'Member note', content: 'hello' } });
    check('member create note -> 201', r2.status === 201, `got ${r2.status}`);
    memberNoteId = r2.data?.id;

    const g1 = await member.req(`/api/notes/${ownerNoteId}`);
    check('member GET owner note -> 404', g1.status === 404, `got ${g1.status}`);
    const p1 = await member.req(`/api/notes/${ownerNoteId}`, { method: 'PATCH', json: { title: 'hacked' } });
    check('member PATCH owner note -> 404', p1.status === 404, `got ${p1.status}`);
    const d1 = await member.req(`/api/notes/${ownerNoteId}`, { method: 'DELETE' });
    check('member DELETE owner note -> 404', d1.status === 404, `got ${d1.status}`);
    const t1 = await member.req(`/api/notes/${ownerNoteId}/transcript`, {
      method: 'POST',
      json: { text: 'injected transcript' },
    });
    check('member POST transcript on owner note -> 404', t1.status === 404, `got ${t1.status}`);
    const a1 = await member.req(`/api/notes/${ownerNoteId}/audio`, {
      method: 'POST',
      body: (() => {
        const fd = new FormData();
        fd.append('audio', new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/webm' }), 'a.webm');
        return fd;
      })(),
    });
    check('member POST audio on owner note -> 404', a1.status === 404, `got ${a1.status}`);
    const att = await member.req('/api/attachments', {
      method: 'POST',
      body: (() => {
        const fd = new FormData();
        fd.append('file', new Blob(['hello'], { type: 'text/plain' }), 'a.txt');
        fd.append('noteId', ownerNoteId);
        return fd;
      })(),
    });
    check('member attach to owner note -> 404', att.status === 404, `got ${att.status}`);
    const cal = await member.req('/api/calendar', { method: 'POST', json: { title: 'Meet', startTime: new Date().toISOString() } });
    check('member create calendar event -> 201', cal.status === 201, `got ${cal.status}`);
    const calId = cal.data?.event?.id;
    const link = await member.req(`/api/calendar/${calId}`, { method: 'PATCH', json: { linkedNoteId: ownerNoteId } });
    check('member link calendar to owner note -> 404', link.status === 404, `got ${link.status}`);
    const fc = await member.req('/api/flashcards', { method: 'POST', json: { noteId: ownerNoteId, front: 'q', back: 'a' } });
    check('member create flashcard for owner note -> 404', fc.status === 404, `got ${fc.status}`);
    const prop = await member.req('/api/ai/proposals', { method: 'POST', json: { noteId: ownerNoteId } });
    check('member AI proposals for owner note -> 404 (or 403/502)', [403, 404, 502].includes(prop.status), `got ${prop.status}`);
    const corrSug = await member.req('/api/ai/transcript-correct', { method: 'POST', json: { noteId: ownerNoteId } });
    check('member AI transcript corrections for owner note -> 404', corrSug.status === 404, `got ${corrSug.status}`);
    const corrApply = await member.req(`/api/notes/${ownerNoteId}/transcript`, {
      method: 'PATCH',
      json: { corrections: [{ segmentId: '00000000-0000-0000-0000-000000000002', original: 'a', corrected: 'b' }] },
    });
    check('member apply transcript corrections to owner note -> 404', corrApply.status === 404, `got ${corrApply.status}`);
  }

  console.log('\n== Privacy lock enforced server-side for AI ==');
  {
    const r = await owner.req(`/api/notes/${ownerNoteId}`, { method: 'PATCH', json: { isPrivate: true } });
    check('owner lock note -> 200', r.status === 200, `got ${r.status}`);
    const chat = await owner.req('/api/ai/chat', {
      method: 'POST',
      json: { question: 'what is in my note?', scope: 'note', noteId: ownerNoteId },
    });
    check('AI chat on private note -> 403', chat.status === 403, `got ${chat.status} ${JSON.stringify(chat.data)}`);
    const brief = await owner.req('/api/ai/brief', { method: 'POST', json: { noteId: ownerNoteId } });
    check('AI brief on private note -> 403', brief.status === 403, `got ${brief.status}`);
    const study = await owner.req('/api/ai/study', { method: 'POST', json: { noteId: ownerNoteId, action: 'flashcards' } });
    check('AI study on private note -> 403', study.status === 403, `got ${study.status}`);
    const transform = await owner.req('/api/ai/transform', { method: 'POST', json: { noteId: ownerNoteId, mode: 'summarize' } });
    check('AI transform on private note -> 403', transform.status === 403, `got ${transform.status}`);
    const corrSug = await owner.req('/api/ai/transcript-correct', { method: 'POST', json: { noteId: ownerNoteId } });
    check('AI transcript corrections on private note -> 403', corrSug.status === 403, `got ${corrSug.status}`);
    // Legacy forged body with isPrivate:false must still be rejected
    const forged = await owner.req('/api/ai/brief', {
      method: 'POST',
      json: { noteId: ownerNoteId, note: { isPrivate: false, content: 'forged' } },
    });
    check('AI brief with forged body still 403', forged.status === 403, `got ${forged.status}`);
  }

  console.log('\n== Share link rules ==');
  {
    const memberShare = await member.req(`/api/notes/${memberNoteId}/share`, { method: 'POST', json: {} });
    check('personal-tier member share -> 403', memberShare.status === 403, `got ${memberShare.status}`);
    const ownerShare = await owner.req(`/api/notes/${memberNoteId}/share`, { method: 'POST', json: {} });
    check('cross-tenant share -> 404', ownerShare.status === 404, `got ${ownerShare.status}`);
    const ownShare = await owner.req(`/api/notes/${ownerNoteId}/share`, { method: 'POST', json: {} });
    check('sharing a private note -> 400', ownShare.status === 400, `got ${ownShare.status}`);
  }

  console.log('\n== SSRF protections ==');
  {
    const r1 = await owner.req('/api/clip', { method: 'POST', json: { url: 'http://169.254.169.254/latest/meta-data/' } });
    check('clip metadata IP -> 400', r1.status === 400, `got ${r1.status} ${JSON.stringify(r1.data)}`);
    const r2 = await owner.req('/api/clip', { method: 'POST', json: { url: 'http://127.0.0.1:3100/api/workspace' } });
    check('clip loopback -> 400', r2.status === 400, `got ${r2.status}`);
    const r3 = await owner.req('/api/clip', { method: 'POST', json: { url: 'file:///etc/passwd' } });
    check('clip file:// -> 400', r3.status === 400, `got ${r3.status}`);
    const r4 = await owner.req('/api/media/import', { method: 'POST', json: { url: 'http://localhost:3100/' } });
    check('media video import loopback -> 400', r4.status === 400, `got ${r4.status}`);
  }

  console.log('\n== Attachment XSS hardening ==');
  {
    const html = await owner.req('/api/attachments', {
      method: 'POST',
      body: (() => {
        const fd = new FormData();
        fd.append('file', new Blob(['<script>alert(1)</script>'], { type: 'text/html' }), 'x.html');
        return fd;
      })(),
    });
    check('HTML attachment rejected -> 400', html.status === 400, `got ${html.status}`);
    const svg = await owner.req('/api/attachments', {
      method: 'POST',
      body: (() => {
        const fd = new FormData();
        fd.append('file', new Blob(['<svg onload=alert(1)>'], { type: 'image/svg+xml' }), 'x.svg');
        return fd;
      })(),
    });
    check('SVG attachment rejected -> 400', svg.status === 400, `got ${svg.status}`);
    const png = await owner.req('/api/attachments', {
      method: 'POST',
      body: (() => {
        const fd = new FormData();
        const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        fd.append('file', new Blob([pngBytes], { type: 'image/png' }), 'pixel.png');
        fd.append('noteId', memberNoteId); // foreign note -> 404
        return fd;
      })(),
    });
    check('attachment with foreign noteId -> 404', png.status === 404, `got ${png.status}`);
    const pngOk = await owner.req('/api/attachments', {
      method: 'POST',
      body: (() => {
        const fd = new FormData();
        const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        fd.append('file', new Blob([pngBytes], { type: 'image/png' }), 'pixel.png');
        fd.append('noteId', ownerNoteId);
        return fd;
      })(),
    });
    check('valid image attachment -> 201', pngOk.status === 201, `got ${pngOk.status} ${JSON.stringify(pngOk.data)}`);
    if (pngOk.data?.url) {
      const fetched = await owner.req(pngOk.data.url);
      check('attachment response nosniff', fetched.headers.get('x-content-type-options') === 'nosniff');
      check('attachment response CSP sandbox', (fetched.headers.get('content-security-policy') || '').includes('sandbox'));
    }
  }

  console.log('\n== Validation / safe errors ==');
  {
    const r1 = await owner.req('/api/notes/not-a-uuid');
    check('invalid UUID param -> 400', r1.status === 400, `got ${r1.status}`);
    const r2 = await owner.req('/api/notes', { method: 'POST', json: { type: 'Bogus' } });
    check('invalid note type -> 400', r2.status === 400, `got ${r2.status}`);
    const r3 = await owner.req('/api/auth/login', { method: 'POST', json: { email: 'nobody@test.local', password: 'wrong' } });
    check('unknown login -> 401 generic', r3.status === 401 && r3.data?.error === 'Invalid email or password.', `${r3.status} ${JSON.stringify(r3.data)}`);
    const r4 = await owner.req('/api/notes', { method: 'POST', json: { title: 'x'.repeat(600) } });
    check('over-long title -> 400', r4.status === 400, `got ${r4.status}`);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failures.length) {
    console.log('Failures:');
    for (const f of failures) console.log(' - ' + f);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('Smoke test crashed:', err);
  process.exitCode = 1;
});
