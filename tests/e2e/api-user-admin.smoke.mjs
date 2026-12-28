/**
 * API smoke test for admin user lifecycle (disable/enable), per-service access
 * revocation, session revocation, admin password reset and the audit log.
 *
 * Usage (server must run with FOLIO_LOCAL_MODE=false, SMTP pointed at a mock
 * such as tests/helpers/mockSmtp.mjs, and FOLIO_BOOTSTRAP_TOKEN set if running
 * in production mode):
 *   FOLIO_BASE_URL=http://127.0.0.1:3100 \
 *   FOLIO_BOOTSTRAP_TOKEN=... \
 *   MOCK_SMTP_OUTBOX=/tmp/folio-smtp-outbox.jsonl \
 *   node tests/e2e/api-user-admin.smoke.mjs
 */
import fs from 'node:fs';

const BASE = process.env.FOLIO_BASE_URL || 'http://127.0.0.1:3100';
const BOOTSTRAP_TOKEN = process.env.FOLIO_BOOTSTRAP_TOKEN || '';
const SMTP_OUTBOX = process.env.MOCK_SMTP_OUTBOX || '';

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
      redirect: 'manual',
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) {
      const m = setCookie.match(/folio_session=([^;]+)/);
      if (m) this.cookie = m[1] ? `folio_session=${m[1]}` : '';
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

function decodeQuotedPrintable(input) {
  return String(input || '')
    .replace(/=\r?\n/g, '')
    .replace(/=([0-9A-Fa-f]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function decodeEmailBody(raw) {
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

function readOutbox() {
  if (!SMTP_OUTBOX || !fs.existsSync(SMTP_OUTBOX)) return [];
  return fs
    .readFileSync(SMTP_OUTBOX, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

async function waitFor(predicate, timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const hit = predicate();
    if (hit) return hit;
    await new Promise((r) => setTimeout(r, 200));
  }
  return null;
}

async function main() {
  const suffix = Date.now().toString(36);
  const ownerEmail = `owner+${suffix}@test.local`;
  const memberEmail = `member+${suffix}@test.local`;
  const password = 'secret123';
  let memberPassword = password;
  const owner = new Session();
  const member = new Session();

  console.log('\n== Setup: register owner + member ==');
  {
    const regOwner = await owner.req('/api/auth/register', {
      method: 'POST',
      json: {
        email: ownerEmail,
        password,
        name: 'Owner',
        ...(BOOTSTRAP_TOKEN ? { bootstrapToken: BOOTSTRAP_TOKEN } : {}),
      },
    });
    check(
      'owner registration succeeds as owner/admin',
      (regOwner.status === 200 || regOwner.status === 201) && regOwner.data?.user?.isAdmin === true,
      `${regOwner.status} ${JSON.stringify(regOwner.data)}`
    );
    check(
      'owner response includes empty disabledServices',
      Array.isArray(regOwner.data?.user?.disabledServices) &&
        regOwner.data.user.disabledServices.length === 0,
      JSON.stringify(regOwner.data?.user)
    );
    const regMember = await member.req('/api/auth/register', {
      method: 'POST',
      json: { email: memberEmail, password, name: 'Member' },
    });
    check(
      'member registration succeeds as member',
      (regMember.status === 200 || regMember.status === 201) &&
        regMember.data?.user?.role === 'member',
      `${regMember.status} ${JSON.stringify(regMember.data)}`
    );
  }

  let memberId = '';
  let memberNoteId = '';
  let shareToken = '';

  console.log('\n== Admin overview lists real users only ==');
  {
    const ov = await owner.req('/api/admin/overview');
    check('overview -> 200', ov.status === 200, `got ${ov.status}`);
    const users = Array.isArray(ov.data?.users) ? ov.data.users : [];
    const emails = users.map((u) => u.email);
    check('placeholder local owner hidden from users', !emails.includes('local@folio.workspace'), JSON.stringify(emails));
    check('real accounts listed', emails.includes(ownerEmail) && emails.includes(memberEmail), JSON.stringify(emails));
    check('totalUsers counts real accounts only', ov.data?.stats?.totalUsers >= 2, JSON.stringify(ov.data?.stats));
    const me = users.find((u) => u.email === memberEmail);
    memberId = me?.id || '';
    check(
      'user row includes status/services/sessions/lastLogin',
      Boolean(me) &&
        me.status === 'active' &&
        Array.isArray(me.disabledServices) &&
        me.disabledServices.length === 0 &&
        typeof me.activeSessions === 'number' &&
        typeof me.lastLoginAt === 'number',
      JSON.stringify(me)
    );

    const createNote = await member.req('/api/notes', {
      method: 'POST',
      json: { title: 'Member note before disable', content: 'keep me' },
    });
    check('member can create a note', createNote.status === 201, `got ${createNote.status}`);
    memberNoteId = createNote.data?.id || '';
  }

  console.log('\n== Disable / enable account ==');
  {
    const before = await member.req('/api/workspace');
    check('member workspace before disable -> 200', before.status === 200, `got ${before.status}`);

    const disable = await owner.req(`/api/admin/users/${memberId}`, {
      method: 'PATCH',
      json: { disabled: true, disabledReason: 'abuse test' },
    });
    check('admin disable -> 200', disable.status === 200 && disable.data?.user?.status === 'disabled', `${disable.status} ${JSON.stringify(disable.data)}`);
    check('disable ends active sessions', (disable.data?.sessionsRevoked ?? 0) >= 1, JSON.stringify(disable.data));

    const after = await member.req('/api/workspace');
    check('disabled session -> 401', after.status === 401, `got ${after.status}`);

    const fresh = new Session();
    const loginDisabled = await fresh.req('/api/auth/login', {
      method: 'POST',
      json: { email: memberEmail, password },
    });
    check('disabled login -> 403', loginDisabled.status === 403, `got ${loginDisabled.status} ${JSON.stringify(loginDisabled.data)}`);
    check(
      'disabled login message explains state',
      typeof loginDisabled.data?.error === 'string' && /disabled/i.test(loginDisabled.data.error),
      JSON.stringify(loginDisabled.data)
    );

    const enable = await owner.req(`/api/admin/users/${memberId}`, {
      method: 'PATCH',
      json: { disabled: false },
    });
    check('admin enable -> 200', enable.status === 200 && enable.data?.user?.status === 'active', `${enable.status} ${JSON.stringify(enable.data)}`);

    const loginAgain = await fresh.req('/api/auth/login', {
      method: 'POST',
      json: { email: memberEmail, password },
    });
    check('re-enabled login -> 200', loginAgain.status === 200, `got ${loginAgain.status}`);
    member.cookie = fresh.cookie;
    const noteAfter = await member.req(`/api/notes/${memberNoteId}`);
    check('data kept after disable/enable', noteAfter.status === 200 && noteAfter.data?.title === 'Member note before disable', `${noteAfter.status} ${JSON.stringify(noteAfter.data)}`);
  }

  console.log('\n== Per-service access revocation ==');
  {
    // AI revoked
    const revokeAi = await owner.req(`/api/admin/users/${memberId}`, {
      method: 'PATCH',
      json: { disabledServices: ['ai'] },
    });
    check('revoke ai -> 200', revokeAi.status === 200, `${revokeAi.status} ${JSON.stringify(revokeAi.data)}`);
    check(
      'revoke ai reflected in response',
      Array.isArray(revokeAi.data?.user?.disabledServices) &&
        revokeAi.data.user.disabledServices.includes('ai'),
      JSON.stringify(revokeAi.data?.user)
    );
    const chatBlocked = await member.req('/api/ai/chat', {
      method: 'POST',
      json: { question: 'hello', scope: 'note', noteId: memberNoteId },
    });
    check('AI chat -> 403 when ai revoked', chatBlocked.status === 403, `got ${chatBlocked.status}`);
    check(
      'AI blocked message names feature',
      typeof chatBlocked.data?.error === 'string' && /AI assistant has been disabled/i.test(chatBlocked.data.error),
      JSON.stringify(chatBlocked.data)
    );
    const noteStillWorks = await member.req('/api/notes', {
      method: 'POST',
      json: { title: 'Still allowed while AI revoked', content: 'core notes' },
    });
    check('core notes still work when ai revoked', noteStillWorks.status === 201, `got ${noteStillWorks.status}`);

    // Study revoked
    const revokeStudy = await owner.req(`/api/admin/users/${memberId}`, {
      method: 'PATCH',
      json: { disabledServices: ['study'] },
    });
    check('revoke study -> 200', revokeStudy.status === 200, `got ${revokeStudy.status}`);
    const cardsBlocked = await member.req('/api/flashcards');
    check('flashcards -> 403 when study revoked', cardsBlocked.status === 403, `got ${cardsBlocked.status}`);
    const studyBlocked = await member.req('/api/ai/study', {
      method: 'POST',
      json: { noteId: memberNoteId, action: 'quiz' },
    });
    check('study route -> 403 when study revoked', studyBlocked.status === 403, `got ${studyBlocked.status}`);
    const ttsBlocked = await member.req('/api/ai/study/tts', {
      method: 'POST',
      json: { text: 'hello', noteId: memberNoteId },
    });
    check('study tts -> 403 when study revoked', ttsBlocked.status === 403, `got ${ttsBlocked.status}`);

    // Sharing revoked (upgrade tier first so plan does not block sharing)
    const upgrade = await owner.req(`/api/admin/users/${memberId}`, {
      method: 'PATCH',
      json: { tier: 'pro' },
    });
    check('upgrade member tier to pro -> 200', upgrade.status === 200, `got ${upgrade.status}`);
    const shareOk = await member.req(`/api/notes/${memberNoteId}/share`, { method: 'POST', json: {} });
    check('create share link before revoke -> 200', shareOk.status === 200 && Boolean(shareOk.data?.shareToken), `${shareOk.status} ${JSON.stringify(shareOk.data)}`);
    shareToken = shareOk.data?.shareToken || '';
    if (shareToken) {
      const publicOk = await fetch(`${BASE}/share/${shareToken}`);
      const htmlOk = await publicOk.text();
      check('public share page works before revoke', publicOk.status === 200 && !/Shared Note Unavailable/.test(htmlOk), `got ${publicOk.status}`);
    }

    const revokeSharing = await owner.req(`/api/admin/users/${memberId}`, {
      method: 'PATCH',
      json: { disabledServices: ['sharing'] },
    });
    check('revoke sharing -> 200', revokeSharing.status === 200, `got ${revokeSharing.status}`);
    const shareBlocked = await member.req(`/api/notes/${memberNoteId}/share`, { method: 'POST', json: {} });
    check('programmatic share -> 403 when sharing revoked', shareBlocked.status === 403, `got ${shareBlocked.status}`);
    if (shareToken) {
      const publicBlocked = await fetch(`${BASE}/share/${shareToken}`);
      const htmlBlocked = await publicBlocked.text();
      check('existing public share page unavailable when sharing revoked', /Shared Note Unavailable/.test(htmlBlocked), `status ${publicBlocked.status}`);
      const attachmentBlocked = await fetch(`${BASE}/api/share/${shareToken}/attachments/00000000-0000-0000-0000-000000000000`);
      check('public share attachments -> 404 when sharing revoked', attachmentBlocked.status === 404, `got ${attachmentBlocked.status}`);
    }

    // Imports revoked
    const revokeImports = await owner.req(`/api/admin/users/${memberId}`, {
      method: 'PATCH',
      json: { disabledServices: ['imports'] },
    });
    check('revoke imports -> 200', revokeImports.status === 200, `got ${revokeImports.status}`);
    const clipBlocked = await member.req('/api/clip', {
      method: 'POST',
      json: { url: 'https://example.com' },
    });
    check('web clip -> 403 when imports revoked', clipBlocked.status === 403, `got ${clipBlocked.status}`);
    const importBlocked = await member.req('/api/import', {
      method: 'POST',
      json: { files: [{ name: 'a.md', content: '# hi' }] },
    });
    check('import -> 403 when imports revoked', importBlocked.status === 403, `got ${importBlocked.status}`);
    const mediaImportBlocked = await member.req('/api/media/import', {
      method: 'POST',
      json: { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
    });
    check('media import -> 403 when imports revoked', mediaImportBlocked.status === 403, `got ${mediaImportBlocked.status}`);

    // Transcription revoked
    const revokeTranscription = await owner.req(`/api/admin/users/${memberId}`, {
      method: 'PATCH',
      json: { disabledServices: ['transcription'] },
    });
    check('revoke transcription -> 200', revokeTranscription.status === 200, `got ${revokeTranscription.status}`);
    const tokenBlocked = await member.req('/api/transcribe/gemini-token', { method: 'POST', json: {} });
    check('gemini token -> 403 when transcription revoked', tokenBlocked.status === 403, `got ${tokenBlocked.status}`);

    // Web search revoked (favicon endpoint is gated with web_search)
    const revokeWeb = await owner.req(`/api/admin/users/${memberId}`, {
      method: 'PATCH',
      json: { disabledServices: ['web_search'] },
    });
    check('revoke web_search -> 200', revokeWeb.status === 200, `got ${revokeWeb.status}`);
    const favBlocked = await member.req('/api/favicon?url=https%3A%2F%2Fexample.com');
    check('favicon -> 403 when web_search revoked', favBlocked.status === 403, `got ${favBlocked.status}`);

    // Restore everything
    const restore = await owner.req(`/api/admin/users/${memberId}`, {
      method: 'PATCH',
      json: { disabledServices: [] },
    });
    check('restore all services -> 200', restore.status === 200, `got ${restore.status}`);
    const cardsOk = await member.req('/api/flashcards');
    check('flashcards -> 200 after restore', cardsOk.status === 200, `got ${cardsOk.status}`);
    const shareOkAgain = await member.req(`/api/notes/${memberNoteId}/share`, { method: 'POST', json: {} });
    check('share -> 200 after restore', shareOkAgain.status === 200, `got ${shareOkAgain.status}`);
    const meAfter = await member.req('/api/auth/me');
    check(
      'auth/me reflects restored services',
      meAfter.status === 200 &&
        Array.isArray(meAfter.data?.user?.disabledServices) &&
        meAfter.data.user.disabledServices.length === 0,
      JSON.stringify(meAfter.data)
    );
  }

  console.log('\n== Session revocation endpoint ==');
  {
    const second = new Session();
    const login2 = await second.req('/api/auth/login', {
      method: 'POST',
      json: { email: memberEmail, password },
    });
    check('second member login -> 200', login2.status === 200, `got ${login2.status}`);
    const revoke = await owner.req(`/api/admin/users/${memberId}/revoke-sessions`, {
      method: 'POST',
    });
    check('revoke sessions -> 200', revoke.status === 200 && revoke.data?.ok === true, `${revoke.status} ${JSON.stringify(revoke.data)}`);
    check('revoked count >= 2', (revoke.data?.revoked ?? 0) >= 2, JSON.stringify(revoke.data));
    const s1 = await member.req('/api/workspace');
    const s2 = await second.req('/api/workspace');
    check('first session invalidated', s1.status === 401, `got ${s1.status}`);
    check('second session invalidated', s2.status === 401, `got ${s2.status}`);
  }

  console.log('\n== Admin password reset ==');
  {
    if (SMTP_OUTBOX) {
      const reset = await owner.req(`/api/admin/users/${memberId}/reset-password`, {
        method: 'POST',
      });
      check('admin reset-password -> 200', reset.status === 200 && reset.data?.ok === true, `${reset.status} ${JSON.stringify(reset.data)}`);
      const msg = await waitFor(() => {
        const entries = readOutbox();
        return [...entries].reverse().find((e) => {
          if (!Array.isArray(e.to) || !e.to.some((t) => String(t).includes(memberEmail))) return false;
          return /Reset your Folio password/i.test(String(e.raw || ''));
        });
      });
      check('reset email delivered to member', Boolean(msg), JSON.stringify(readOutbox().map((e) => e.to)));
      if (msg) {
        const decoded = decodeEmailBody(msg.raw);
        const tokenMatch = decoded.match(/reset-password\?token=([A-Za-z0-9_-]+)/);
        check('reset email contains a reset link', Boolean(tokenMatch), decoded.slice(0, 200));
        if (tokenMatch) {
          memberPassword = 'newsecret456';
          const apply = await new Session().req('/api/auth/reset-password', {
            method: 'POST',
            json: { token: tokenMatch[1], password: memberPassword },
          });
          check('reset link works -> 200', apply.status === 200 && apply.data?.ok === true, `${apply.status} ${JSON.stringify(apply.data)}`);
          const loginNew = await new Session().req('/api/auth/login', {
            method: 'POST',
            json: { email: memberEmail, password: memberPassword },
          });
          check('login with new password -> 200', loginNew.status === 200, `got ${loginNew.status}`);
        }
      }
    } else {
      console.log('  -- skipped (MOCK_SMTP_OUTBOX not set)');
    }
  }

  console.log('\n== Guards: owner, self and last admin ==');
  {
    const selfDisable = await owner.req('/api/admin/users', {
      method: 'PATCH',
    });
    check('PATCH collection route not allowed', selfDisable.status === 405 || selfDisable.status === 404, `got ${selfDisable.status}`);

    const ov = await owner.req('/api/admin/overview');
    const ownerRow = (ov.data?.users || []).find((u) => u.email === ownerEmail);
    const memberRow = (ov.data?.users || []).find((u) => u.email === memberEmail);

    const modifyOwner = await owner.req(`/api/admin/users/${ownerRow?.id}`, {
      method: 'PATCH',
      json: { name: 'Hacker' },
    });
    check('owner account cannot be modified -> 400', modifyOwner.status === 400, `got ${modifyOwner.status} ${JSON.stringify(modifyOwner.data)}`);

    const deleteOwner = await owner.req(`/api/admin/users/${ownerRow?.id}`, { method: 'DELETE' });
    check('owner account cannot be deleted -> 400', deleteOwner.status === 400, `got ${deleteOwner.status}`);

    // Promote member to admin, then verify self-disable/self-demote/self-delete guards.
    const promote = await owner.req(`/api/admin/users/${memberId}`, {
      method: 'PATCH',
      json: { role: 'admin' },
    });
    check('promote member to admin -> 200', promote.status === 200, `got ${promote.status}`);
    const memberLogin = new Session();
    const login = await memberLogin.req('/api/auth/login', {
      method: 'POST',
      json: { email: memberEmail, password: memberPassword },
    });
    check('promoted admin login -> 200', login.status === 200, `got ${login.status}`);
    const selfDisable2 = await memberLogin.req(`/api/admin/users/${memberId}`, {
      method: 'PATCH',
      json: { disabled: true },
    });
    check('admin cannot disable own account -> 400', selfDisable2.status === 400, `got ${selfDisable2.status}`);
    const selfDemote = await memberLogin.req(`/api/admin/users/${memberId}`, {
      method: 'PATCH',
      json: { role: 'member' },
    });
    check('admin cannot demote own account -> 400', selfDemote.status === 400, `got ${selfDemote.status}`);
    const selfDelete = await memberLogin.req(`/api/admin/users/${memberId}`, { method: 'DELETE' });
    check('admin cannot delete own account -> 400', selfDelete.status === 400, `got ${selfDelete.status}`);

    // Invalid service keys are rejected by validation.
    const badService = await owner.req(`/api/admin/users/${memberId}`, {
      method: 'PATCH',
      json: { disabledServices: ['not-a-service'] },
    });
    check('unknown service key rejected -> 400', badService.status === 400, `got ${badService.status}`);

    // Demote back to member for cleanup.
    const demote = await owner.req(`/api/admin/users/${memberId}`, {
      method: 'PATCH',
      json: { role: 'member' },
    });
    check('owner can demote another admin -> 200', demote.status === 200, `got ${demote.status}`);
  }

  console.log('\n== Audit log ==');
  {
    const audit = await owner.req('/api/admin/audit?limit=100');
    check('audit endpoint -> 200', audit.status === 200, `got ${audit.status}`);
    const entries = Array.isArray(audit.data?.entries) ? audit.data.entries : [];
    const actions = entries.map((e) => e.action);
    for (const expected of [
      'user.disable',
      'user.enable',
      'user.services',
      'user.sessions_revoked',
      'user.password_reset',
      'user.update',
    ]) {
      check(`audit includes ${expected}`, actions.includes(expected), JSON.stringify(actions.slice(0, 20)));
    }
    const first = entries[0];
    check(
      'audit entry includes actor, target and metadata',
      Boolean(first) &&
        typeof first.actorEmail === 'string' &&
        typeof first.action === 'string' &&
        typeof first.metadata === 'object',
      JSON.stringify(first)
    );
    const filtered = await owner.req('/api/admin/audit?action=user.');
    check(
      'audit filter narrows to user actions',
      filtered.status === 200 &&
        Array.isArray(filtered.data?.entries) &&
        filtered.data.entries.every((e) => e.action.startsWith('user.')),
      JSON.stringify((filtered.data?.entries || []).map((e) => e.action).slice(0, 10))
    );
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failures.length > 0) {
    console.log('Failures:');
    for (const f of failures) console.log(' - ' + f);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('smoke aborted:', err);
  process.exitCode = 1;
});
