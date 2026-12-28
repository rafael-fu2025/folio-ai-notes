/**
 * End-to-end smoke test for Google SMTP email features against a running Folio
 * server configured to send through the local mock SMTP server
 * (tests/helpers/mockSmtp.mjs):
 *
 *   SMTP_HOST=127.0.0.1 SMTP_PORT=<mock port> SMTP_SECURE=false
 *   SMTP_USER=folio@test.local SMTP_PASS=testpass
 *
 * Covers: admin email status + test email, welcome email on register, password
 * reset (forgot -> email link -> reset -> old password rejected, new works,
 * token single-use), share-link email with a working /share URL, and validation.
 *
 * Usage:
 *   FOLIO_BASE_URL=http://127.0.0.1:3101 \
 *   MOCK_SMTP_PORT=2526 MOCK_SMTP_OUTBOX=/tmp/folio-smtp-outbox.jsonl \
 *   node tests/e2e/api-email.smoke.mjs
 */
import fs from 'node:fs';

const BASE = process.env.FOLIO_BASE_URL || 'http://127.0.0.1:3101';
const OUTBOX = process.env.MOCK_SMTP_OUTBOX || '';
const MOCK_SMTP_PORT = Number(process.env.MOCK_SMTP_PORT || 2526);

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

/** Read messages from the mock SMTP outbox (one JSON line per message). */
function allMessages() {
  if (!OUTBOX || !fs.existsSync(OUTBOX)) return [];
  const lines = fs.readFileSync(OUTBOX, 'utf8').split('\n').filter(Boolean);
  const out = [];
  for (const line of lines) {
    try {
      out.push(JSON.parse(line));
    } catch {
      // ignore a partial line
    }
  }
  return out;
}

function decodeQuotedPrintable(s) {
  return s
    .replace(/=\r?\n/g, '')
    .replace(/=([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

function decodeBody(raw) {
  const text = String(raw || '').replace(/\r\n/g, '\n');
  const parts = text.split(/--[^\n]+\n/);
  const decoded = [];
  for (const part of parts) {
    const split = part.indexOf('\n\n');
    if (split === -1) continue;
    const headers = part.slice(0, split).toLowerCase();
    const body = part.slice(split + 2).trim();
    if (headers.includes('base64')) {
      decoded.push(Buffer.from(body.replace(/\s+/g, ''), 'base64').toString('utf8'));
    } else if (headers.includes('quoted-printable')) {
      decoded.push(decodeQuotedPrintable(body));
    } else {
      decoded.push(body);
    }
  }
  if (decoded.length === 0) decoded.push(text);
  return decoded.join('\n');
}

function findMessage(messages, predicate) {
  return messages.find((m) => predicate(m, decodeBody(m.raw)));
}

async function waitForMessage(predicate, timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const found = findMessage(allMessages(), predicate);
    if (found) return found;
    await new Promise((r) => setTimeout(r, 150));
  }
  return undefined;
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
    return { status: res.status, data, headers: res.headers };
  }
}

async function main() {
  console.log(`Smoke testing email against ${BASE} (mock SMTP port ${MOCK_SMTP_PORT})`);
  const suffix = Date.now().toString(36);
  const owner = new Session();
  const adminEmail = `owner+${suffix}@test.local`;
  const ownerPassword = 'secret123';
  const newPassword = 'newsecret456';

  console.log('\n== Admin email status + test email ==');
  {
    const reg = await owner.req('/api/auth/register', {
      method: 'POST',
      json: { email: adminEmail, password: ownerPassword, name: 'Owner' },
    });
    check('register owner -> 200/201', reg.status === 200 || reg.status === 201, `got ${reg.status}`);

    const welcome = await waitForMessage(
      (m, body) => m.to.includes(adminEmail) && body.includes('Welcome to Folio')
    );
    check('welcome email delivered on registration', Boolean(welcome), JSON.stringify(allMessages().map((m) => m.to)));
    if (welcome) {
      const wb = decodeBody(welcome.raw);
      check('welcome email has HTML + text parts', /text\/html/i.test(welcome.raw) && /text\/plain/i.test(welcome.raw));
      check('welcome email uses Folio design tokens', wb.includes('#2F5D50') && wb.includes('#FAF9F7'));
      check('welcome email has logo attachment', /folio-logo/i.test(welcome.raw), 'missing logo');
    }

    const overview = await owner.req('/api/admin/overview');
    check('admin overview -> 200', overview.status === 200, `got ${overview.status}`);
    const email = overview.data?.email;
    check('overview includes email status', Boolean(email), JSON.stringify(overview.data?.email));
    check('email configured from env', email?.configured === true, JSON.stringify(email));
    check('email host/port from env', email?.host === '127.0.0.1' && email?.port === MOCK_SMTP_PORT, JSON.stringify(email));
    check('email status hides password', email?.hasPassword === true && !JSON.stringify(email).includes('testpass'));

    const test = await owner.req('/api/admin/email/test', { method: 'POST', json: {} });
    check('admin test email -> 200 ok', test.status === 200 && test.data?.ok === true, `${test.status} ${JSON.stringify(test.data)}`);

    const testMsg = await waitForMessage(
      (m, body) => m.to.includes(adminEmail) && body.includes('SMTP is working')
    );
    check('test email delivered to admin', Boolean(testMsg), JSON.stringify(allMessages().map((m) => m.to)));
    if (testMsg) {
      check('test email from uses SMTP_FROM', /folio@test\.local/i.test(testMsg.from), testMsg.from);
      const tb = decodeBody(testMsg.raw);
      check('test email HTML has Folio design tokens', tb.includes('#2F5D50') && tb.includes('#FAF9F7'), tb.slice(0, 120));
      check('test email auth used SMTP_USER', /folio@test\.local/.test(testMsg.auth || ''), testMsg.auth);
    }
  }

  console.log('\n== Password reset flow ==');
  {
    const forgot = await owner.req('/api/auth/forgot-password', { method: 'POST', json: { email: adminEmail } });
    check('forgot-password -> 200 generic', forgot.status === 200 && Boolean(forgot.data?.message), `${forgot.status} ${JSON.stringify(forgot.data)}`);
    const forgotUnknown = await owner.req('/api/auth/forgot-password', {
      method: 'POST',
      json: { email: `nobody+${suffix}@test.local` },
    });
    check(
      'forgot-password does not enumerate (same response for unknown email)',
      forgotUnknown.status === forgot.status &&
        forgotUnknown.data?.message === forgot.data?.message &&
        !JSON.stringify(forgot.data).toLowerCase().includes('not found'),
      `${forgotUnknown.status} ${JSON.stringify(forgotUnknown.data)}`
    );

    const resetMsg = await waitForMessage(
      (m, body) => m.to.includes(adminEmail) && body.includes('/reset-password?token=')
    );
    check('reset email delivered', Boolean(resetMsg), JSON.stringify(allMessages().map((m) => m.to)));
    const body = resetMsg ? decodeBody(resetMsg.raw) : '';
    const m = body.match(/\/reset-password\?token=([A-Za-z0-9_-]+)/);
    check('reset email contains a token link', Boolean(m), body.slice(0, 200));
    const token = m ? m[1] : '';

    const checkValidRes = await fetch(`${BASE}/api/auth/reset-password?token=${encodeURIComponent(token)}`);
    const validData = await checkValidRes.json();
    check('reset token reported valid', validData?.valid === true, JSON.stringify(validData));

    const badReset = await owner.req('/api/auth/reset-password', {
      method: 'POST',
      json: { token: 'x'.repeat(43), password: newPassword },
    });
    check('unknown reset token -> 400', badReset.status === 400, `got ${badReset.status}`);

    // Re-requesting retires the previous link.
    const forgot2 = await owner.req('/api/auth/forgot-password', { method: 'POST', json: { email: adminEmail } });
    check('second forgot-password -> 200', forgot2.status === 200, `got ${forgot2.status}`);
    const resetMsg2 = await waitForMessage(
      (mm, b) => mm.to.includes(adminEmail) && b.includes('/reset-password?token=') && mm.raw !== resetMsg?.raw
    );
    const token2Match = resetMsg2 ? decodeBody(resetMsg2.raw).match(/\/reset-password\?token=([A-Za-z0-9_-]+)/) : null;
    const token2 = token2Match ? token2Match[1] : '';
    check('new reset token issued', Boolean(token2) && token2 !== token);

    const oldLink = await owner.req('/api/auth/reset-password', {
      method: 'POST',
      json: { token, password: newPassword },
    });
    check('previous reset token invalidated', oldLink.status === 400, `got ${oldLink.status}`);

    const reset = await owner.req('/api/auth/reset-password', {
      method: 'POST',
      json: { token: token2, password: newPassword },
    });
    check('reset-password -> 200 with session', reset.status === 200 && reset.data?.ok === true, `${reset.status} ${JSON.stringify(reset.data)}`);
    check('reset response has no password field', !JSON.stringify(reset.data).includes('password'));

    const reuse = await owner.req('/api/auth/reset-password', {
      method: 'POST',
      json: { token: token2, password: 'another789' },
    });
    check('reset token is single-use', reuse.status === 400, `got ${reuse.status}`);

    const oldLogin = await new Session().req('/api/auth/login', {
      method: 'POST',
      json: { email: adminEmail, password: ownerPassword },
    });
    check('old password rejected', oldLogin.status === 401, `got ${oldLogin.status}`);
    const newLogin = await new Session().req('/api/auth/login', {
      method: 'POST',
      json: { email: adminEmail, password: newPassword },
    });
    check('new password works', newLogin.status === 200, `got ${newLogin.status}`);
  }

  console.log('\n== Share-link email ==');
  {
    const noteRes = await owner.req('/api/notes', {
      method: 'POST',
      json: {
        title: 'Quarterly Plan',
        folder: 'Unfiled',
        content: '# Quarterly Plan\n\nSome **bold** text and a [link](https://example.com).\n\n- [ ] Task one',
      },
    });
    check('create note -> 201', noteRes.status === 201, `got ${noteRes.status}`);
    const noteId = noteRes.data?.id;
    const friendEmail = `friend+${suffix}@test.local`;
    const send = await owner.req(`/api/notes/${noteId}/share/email`, {
      method: 'POST',
      json: { to: friendEmail, message: 'Have a look at this' },
    });
    check('share email -> 200', send.status === 200 && send.data?.ok === true, `${send.status} ${JSON.stringify(send.data)}`);
    check('share email returns share path', typeof send.data?.sharePath === 'string' && send.data.sharePath.startsWith('/share/'));

    const shareMsg = await waitForMessage(
      (msg, b) => msg.to.includes(friendEmail) && b.includes('shared a note with you')
    );
    check('share email delivered to recipient', Boolean(shareMsg), JSON.stringify(allMessages().map((m) => m.to)));
    const body = shareMsg ? decodeBody(shareMsg.raw) : '';
    check('share email has the share URL', Boolean(send.data?.sharePath) && body.includes(send.data.sharePath));
    check('share email escapes markdown excerpt', body.includes('Some bold text') && !body.includes('**bold**'));
    check('share email includes optional message', body.includes('Have a look at this'));

    const anon = await new Session().req(send.data.sharePath);
    check('share link works without a session', anon.status === 200, `got ${anon.status}`);
  }

  console.log('\n== Validation / errors ==');
  {
    const badTo = await owner.req('/api/notes/00000000-0000-0000-0000-000000000000/share/email', {
      method: 'POST',
      json: { to: 'not-an-email' },
    });
    check('invalid recipient -> 400', badTo.status === 400, `got ${badTo.status}`);
    const missing = await owner.req('/api/notes/00000000-0000-0000-0000-000000000000/share/email', {
      method: 'POST',
      json: { to: 'friend@example.com' },
    });
    check('unknown note -> 404', missing.status === 404, `got ${missing.status}`);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failures.length) {
    console.log('Failures:');
    for (const f of failures) console.log(' - ' + f);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
