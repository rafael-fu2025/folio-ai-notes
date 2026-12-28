/**
 * End-to-end smoke test for note-safety features against a running Folio
 * server (local mode on loopback) with an in-process mock OpenAI-compatible
 * server that emits tool calls based on keywords in the user message.
 *
 * Covers:
 *  - list_notes({emptyOnly:true}) returns only truly empty notes; an untitled
 *    note with content is reported untitled:true, isEmpty:false with a real
 *    preview/wordCount/revision
 *  - delete_note on a non-empty note without confirmation is NOT turned into an
 *    approval; the tool returns not_empty and the note stays
 *  - delete_note on an empty note creates an approval with isEmpty:true preview;
 *    approving moves it to Trash; restore brings it back
 *  - confirmed non-empty delete creates an approval with title/preview/word
 *    count/revision; editing the note before approving returns 409 stale with
 *    an updated preview and the note intact; approving again moves it to Trash
 *  - restore returns content, transcript, snapshots, attachment bytes (same id),
 *    audio and flashcard links
 *  - permanent delete / empty trash remove trash rows
 *
 * Usage:
 *   FOLIO_BASE_URL=http://127.0.0.1:3107 node tests/e2e/api-note-safety.smoke.mjs
 */
import http from 'node:http';

const BASE = process.env.FOLIO_BASE_URL || 'http://127.0.0.1:3107';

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
          res.end(JSON.stringify({ data: [{ embedding: [0.1, 0.2, 0.3, 0.4] }] }));
          return;
        }
        if (req.method === 'POST' && url.startsWith('/v1/chat/completions')) {
          const msgs = Array.isArray(body.messages) ? body.messages : [];
          const lastUser = [...msgs].reverse().find((m) => m.role === 'user');
          const userText = typeof lastUser?.content === 'string' ? lastUser.content : '';
          // Tool messages that belong to the latest user turn (after its index).
          const lastUserIdx = msgs.map((m) => m.role).lastIndexOf('user');
          const toolMsgs = msgs.slice(lastUserIdx + 1).filter((m) => m.role === 'tool');
          const hasToolResult = toolMsgs.length > 0;

          let toolCall = null;
          if (!hasToolResult) {
            if (userText.includes('SAFETY_LIST_EMPTY')) {
              toolCall = { name: 'list_notes', arguments: { emptyOnly: true, limit: 50 } };
            } else if (userText.includes('SAFETY_GET_NOTE:')) {
              const noteId = userText.split('SAFETY_GET_NOTE:')[1].trim().split(/\s/)[0];
              toolCall = { name: 'get_note', arguments: { noteId } };
            } else if (userText.includes('SAFETY_DELETE_UNCONFIRMED:')) {
              const noteId = userText.split('SAFETY_DELETE_UNCONFIRMED:')[1].trim().split(/\s/)[0];
              toolCall = { name: 'delete_note', arguments: { noteId } };
            } else if (userText.includes('SAFETY_DELETE_EMPTY:')) {
              const noteId = userText.split('SAFETY_DELETE_EMPTY:')[1].trim().split(/\s/)[0];
              toolCall = { name: 'delete_note', arguments: { noteId } };
            } else if (userText.includes('SAFETY_DELETE_CONFIRMED:')) {
              const rest = userText.split('SAFETY_DELETE_CONFIRMED:')[1].trim();
              const [noteId, revision] = rest.split(':');
              toolCall = {
                name: 'delete_note',
                arguments: { noteId, confirmNonEmpty: true, expectedRevision: revision },
              };
            }
          }

          const reply = toolCall ? null : 'Done.';
          const send = (content, calls) => {
            if (body.stream) {
              res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
              if (calls) {
                const args = JSON.stringify(calls.arguments);
                res.write(
                  `data: ${JSON.stringify({
                    choices: [
                      {
                        delta: {
                          tool_calls: [
                            {
                              index: 0,
                              id: 'call_safety',
                              type: 'function',
                              function: { name: calls.name, arguments: '' },
                            },
                          ],
                        },
                      },
                    ],
                  })}\n\n`
                );
                for (let i = 0; i < args.length; i += 10) {
                  res.write(
                    `data: ${JSON.stringify({
                      choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: args.slice(i, i + 10) } }] } }],
                    })}\n\n`
                  );
                }
                res.write(
                  `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })}\n\n`
                );
              } else {
                res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: content || '' } }] })}\n\n`);
                res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
              }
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
                        content: content,
                        ...(calls
                          ? {
                              tool_calls: [
                                {
                                  id: 'call_safety',
                                  type: 'function',
                                  function: { name: calls.name, arguments: JSON.stringify(calls.arguments) },
                                },
                              ],
                            }
                          : {}),
                      },
                      finish_reason: calls ? 'tool_calls' : 'stop',
                    },
                  ],
                })
              );
            }
          };
          send(reply, toolCall);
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
  if (opts.json !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${BASE}${path}`, {
    method: opts.method || 'GET',
    headers,
    body:
      opts.json !== undefined
        ? JSON.stringify(opts.json)
        : opts.body !== undefined
        ? opts.body
        : undefined,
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

async function agentChat(question) {
  const res = await fetch(`${BASE}/api/ai/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ question, scope: 'all', stream: true, agentic: true }),
  });
  const text = await res.text();
  return { status: res.status, events: parseSse(text), text };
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
        systemPrompt: 'You are Folio.',
      },
    });
    check('PUT /api/admin/ai -> 200', cfg.status === 200, `got ${cfg.status} ${JSON.stringify(cfg.data)}`);

    console.log('\n== Create test notes ==');
    const contentNote = await api('/api/notes', {
      method: 'POST',
      json: {
        title: '',
        content:
          'Foundation University Acting Dean of CCS\n\nAppointment details and background research about the acting dean of the College of Computer Studies.',
      },
    });
    check('create untitled content note -> 201', contentNote.status === 201, `got ${contentNote.status}`);
    const contentId = contentNote.data?.id;

    const emptyNote = await api('/api/notes', {
      method: 'POST',
      json: { title: '', content: '' },
    });
    check('create empty note -> 201', emptyNote.status === 201, `got ${emptyNote.status}`);
    const emptyId = emptyNote.data?.id;

    console.log('\n== list_notes({emptyOnly:true}) ==');
    const listRun = await agentChat('SAFETY_LIST_EMPTY delete the empty note');
    const listResult = listRun.events.find((e) => e.type === 'tool_result' && e.name === 'list_notes');
    check('list_notes ran', Boolean(listResult), `types=${listRun.events.map((e) => e.type).join(',')}`);
    let listOut = {};
    try {
      listOut = JSON.parse(listResult?.output || '{}');
    } catch {
      listOut = {};
    }
    const listedIds = (listOut.notes || []).map((n) => n.noteId);
    check('emptyOnly includes the truly empty note', listedIds.includes(emptyId), JSON.stringify(listedIds));
    check('emptyOnly excludes the untitled content note', !listedIds.includes(contentId), JSON.stringify(listedIds));
    check('emptyOnly returns emptyNotes mirror', Array.isArray(listOut.emptyNotes), JSON.stringify(Object.keys(listOut)));
    const emptyItem = (listOut.notes || []).find((n) => n.noteId === emptyId);
    check(
      'empty note item: isEmpty true, untitled true, no preview',
      emptyItem?.isEmpty === true && emptyItem?.untitled === true && emptyItem?.preview === '' && emptyItem?.wordCount === 0,
      JSON.stringify(emptyItem)
    );

    const allRun = await agentChat('SAFETY_LIST_ALL list notes');
    // No SAFETY_LIST_ALL handler in mock → plain reply; use search via list_notes emptyOnly false not needed.
    // Instead inspect the untitled note through get_note.
    const getRun = await agentChat(`SAFETY_GET_NOTE:${contentId}`);
    const getResult = getRun.events.find((e) => e.type === 'tool_result' && e.name === 'get_note');
    let getOut = {};
    try {
      getOut = JSON.parse(getResult?.output || '{}');
    } catch {
      getOut = {};
    }
    check('get_note reports untitled + not empty', getOut.untitled === true && getOut.isEmpty === false, JSON.stringify(getOut).slice(0, 300));
    check('get_note reports displayTitle "Untitled note"', getOut.displayTitle === 'Untitled note', String(getOut.displayTitle));
    check('get_note reports word count and preview', (getOut.wordCount || 0) > 10 && String(getOut.preview || '').includes('Foundation University'), JSON.stringify({ w: getOut.wordCount, p: getOut.preview }));
    check('get_note reports a revision', typeof getOut.revision === 'string' && getOut.revision.length === 16, String(getOut.revision));
    const contentRevision = getOut.revision;

    console.log('\n== Unconfirmed delete on non-empty note is refused without an approval card ==');
    const unconfirmedRun = await agentChat(`SAFETY_DELETE_UNCONFIRMED:${contentId}`);
    check(
      'no approval was requested for the unconfirmed delete',
      !unconfirmedRun.events.some((e) => e.type === 'tool_approval_required'),
      `types=${unconfirmedRun.events.map((e) => e.type).join(',')}`
    );
    const refused = unconfirmedRun.events.find((e) => e.type === 'tool_result' && e.name === 'delete_note');
    let refusedOut = {};
    try {
      refusedOut = JSON.parse(refused?.output || '{}');
    } catch {
      refusedOut = {};
    }
    check('delete_note refused with not_empty', refused?.error === true && refusedOut.error_code === 'not_empty', JSON.stringify(refusedOut).slice(0, 300));
    check('refusal names the note as untitled and not empty', refusedOut.note?.untitled === true && refusedOut.note?.isEmpty === false && refusedOut.note?.displayTitle === 'Untitled note', JSON.stringify(refusedOut.note));
    check('refusal includes word count, preview, revision', refusedOut.note?.wordCount > 10 && String(refusedOut.note?.preview || '').includes('Foundation') && refusedOut.note?.revision === contentRevision, JSON.stringify(refusedOut.note).slice(0, 300));
    const stillThere = await api(`/api/notes/${contentId}`);
    check('content note still exists', stillThere.status === 200, `got ${stillThere.status}`);

    console.log('\n== Empty note delete: approval preview, trash, restore ==');
    const emptyDeleteRun = await agentChat(`SAFETY_DELETE_EMPTY:${emptyId}`);
    const approvalEv = emptyDeleteRun.events.find((e) => e.type === 'tool_approval_required' && e.name === 'delete_note');
    check('empty delete requests approval', Boolean(approvalEv), `types=${emptyDeleteRun.events.map((e) => e.type).join(',')}`);
    check('approval carries an isEmpty:true preview', approvalEv?.preview?.isEmpty === true && approvalEv?.preview?.kind === 'note' && approvalEv?.preview?.displayTitle === 'Untitled note', JSON.stringify(approvalEv?.preview));
    const emptyApprovalId = approvalEv?.approvalId;
    const approveEmpty = await api(`/api/ai/chat/approvals/${emptyApprovalId}`, {
      method: 'POST',
      json: { decision: 'approve' },
    });
    check('approve empty delete -> 200', approveEmpty.status === 200 && approveEmpty.data?.error === false, `${approveEmpty.status} ${JSON.stringify(approveEmpty.data).slice(0, 300)}`);
    let approveEmptyOut = {};
    try {
      approveEmptyOut = JSON.parse(approveEmpty.data?.output || '{}');
    } catch {
      approveEmptyOut = {};
    }
    check('empty delete moved note to Trash', approveEmptyOut.trashed === true && approveEmptyOut.wasEmpty === true && typeof approveEmptyOut.trashId === 'string', JSON.stringify(approveEmptyOut));
    const emptyGone = await api(`/api/notes/${emptyId}`);
    check('empty note is gone from notes', emptyGone.status === 404, `got ${emptyGone.status}`);
    const wsAfterEmpty = await api('/api/workspace');
    const trashList = wsAfterEmpty.data?.trash || [];
    const emptyTrashItem = trashList.find((t) => t.id === approveEmptyOut.trashId);
    check('workspace payload lists the trashed note', Boolean(emptyTrashItem) && emptyTrashItem?.isEmpty === true && emptyTrashItem?.displayTitle === 'Untitled note', JSON.stringify(trashList));
    const restoreEmpty = await api(`/api/trash/${approveEmptyOut.trashId}/restore`, { method: 'POST', json: {} });
    check('restore empty note -> 200', restoreEmpty.status === 200 && restoreEmpty.data?.note?.id === emptyId, `${restoreEmpty.status} ${JSON.stringify(restoreEmpty.data).slice(0, 200)}`);
    const emptyBack = await api(`/api/notes/${emptyId}`);
    check('restored empty note is readable', emptyBack.status === 200, `got ${emptyBack.status}`);

    console.log('\n== Rich note: attachment + transcript + snapshot + flashcard ==');
    const richNote = await api('/api/notes', {
      method: 'POST',
      json: {
        title: 'Rich Research Note',
        content: '# Rich Research Note\n\nBody text with **bold** words for the rich note.',
      },
    });
    const richId = richNote.data?.id;
    check('create rich note -> 201', richNote.status === 201, `got ${richNote.status}`);

    const fd = new FormData();
    fd.append('file', new Blob(['attachment-bytes-12345'], { type: 'text/plain' }), 'evidence.txt');
    fd.append('noteId', richId);
    const attRes = await api('/api/attachments', { method: 'POST', body: fd });
    check('upload attachment -> 201', attRes.status === 201, `got ${attRes.status}`);
    const attachmentId = attRes.data?.id;

    const transcriptRes = await api(`/api/notes/${richId}/transcript`, {
      method: 'POST',
      json: { segments: [{ speaker: 'Alice', startMs: 0, text: 'First transcript line.' }] },
    });
    check('add transcript -> 201', transcriptRes.status === 201, `got ${transcriptRes.status}`);

    const snapRes = await api(`/api/notes/${richId}/snapshots`, {
      method: 'POST',
      json: { reason: 'Before edit', content: 'Original snapshot body' },
    });
    check('create snapshot -> 201', snapRes.status === 201, `got ${snapRes.status}`);

    const fcRes = await api('/api/flashcards', {
      method: 'POST',
      json: { noteId: richId, front: 'What is rich?', back: 'This note.' },
    });
    check('create flashcard -> 201', fcRes.status === 201, `got ${fcRes.status}`);
    const flashcardId = fcRes.data?.cards?.[0]?.id;

    const richGet = await agentChat(`SAFETY_GET_NOTE:${richId}`);
    const richGetResult = richGet.events.find((e) => e.type === 'tool_result' && e.name === 'get_note');
    let richOut = {};
    try {
      richOut = JSON.parse(richGetResult?.output || '{}');
    } catch {
      richOut = {};
    }
    check('rich note flags transcript/attachment/flashcard', richOut.hasTranscript === true && richOut.attachmentCount === 1 && richOut.flashcardCount === 1, JSON.stringify(richOut).slice(0, 300));
    const richRevision = richOut.revision;

    console.log('\n== Confirmed non-empty delete: preview, stale re-review, trash, full restore ==');
    const confirmedRun = await agentChat(`SAFETY_DELETE_CONFIRMED:${richId}:${richRevision}`);
    const richApproval = confirmedRun.events.find((e) => e.type === 'tool_approval_required' && e.name === 'delete_note');
    check('confirmed delete requests approval', Boolean(richApproval), `types=${confirmedRun.events.map((e) => e.type).join(',')}`);
    check(
      'approval preview shows title, preview, word count, flags, revision',
      richApproval?.preview?.displayTitle === 'Rich Research Note' &&
        String(richApproval?.preview?.preview || '').includes('Rich Research Note') &&
        richApproval?.preview?.wordCount > 5 &&
        richApproval?.preview?.isEmpty === false &&
        (richApproval?.preview?.flags || []).includes('Transcript') &&
        (richApproval?.preview?.flags || []).includes('1 attachment') &&
        richApproval?.preview?.revision === richRevision,
      JSON.stringify(richApproval?.preview)
    );
    check('approval preview warns it moves to Trash and is recoverable', String(richApproval?.preview?.summary || '').includes('Trash') && String(richApproval?.preview?.summary || '').includes('restored'), String(richApproval?.preview?.summary));
    const richApprovalId = richApproval?.approvalId;

    // Edit the note after the proposal → approve must return 409 stale with an updated preview.
    const edited = await api(`/api/notes/${richId}`, {
      method: 'PATCH',
      json: { content: '# Rich Research Note\n\nBody text with **bold** words for the rich note.\n\nAdded after proposal.' },
    });
    check('edit rich note after proposal -> 200', edited.status === 200, `got ${edited.status}`);
    const staleApprove = await api(`/api/ai/chat/approvals/${richApprovalId}`, {
      method: 'POST',
      json: { decision: 'approve' },
    });
    check('approve after edit -> 409 stale', staleApprove.status === 409 && staleApprove.data?.status === 'stale', `${staleApprove.status} ${JSON.stringify(staleApprove.data).slice(0, 300)}`);
    check('stale response includes an updated preview', Boolean(staleApprove.data?.preview) && staleApprove.data.preview.revision !== richRevision && String(staleApprove.data.preview.preview || '').includes('Added after proposal'), JSON.stringify(staleApprove.data?.preview).slice(0, 300));
    const intact = await api(`/api/notes/${richId}`);
    check('note still exists after stale approval', intact.status === 200, `got ${intact.status}`);

    const approveRich = await api(`/api/ai/chat/approvals/${richApprovalId}`, {
      method: 'POST',
      json: { decision: 'approve' },
    });
    check('approve again -> 200', approveRich.status === 200 && approveRich.data?.error === false, `${approveRich.status} ${JSON.stringify(approveRich.data).slice(0, 300)}`);
    let approveRichOut = {};
    try {
      approveRichOut = JSON.parse(approveRich.data?.output || '{}');
    } catch {
      approveRichOut = {};
    }
    check('rich note moved to Trash', approveRichOut.trashed === true && approveRichOut.wasEmpty === false && typeof approveRichOut.trashId === 'string', JSON.stringify(approveRichOut));
    const richGone = await api(`/api/notes/${richId}`);
    check('rich note gone from notes', richGone.status === 404, `got ${richGone.status}`);

    const restoreRich = await api(`/api/trash/${approveRichOut.trashId}/restore`, { method: 'POST', json: {} });
    check('restore rich note -> 200', restoreRich.status === 200, `${restoreRich.status} ${JSON.stringify(restoreRich.data).slice(0, 200)}`);
    const restoredNote = restoreRich.data?.note || {};
    check('restored note keeps original id and content', restoredNote.id === richId && String(restoredNote.content || '').includes('Added after proposal'), JSON.stringify({ id: restoredNote.id, c: String(restoredNote.content || '').slice(0, 80) }));
    check('restored note keeps transcript', Array.isArray(restoredNote.transcript) && restoredNote.transcript.length === 1 && restoredNote.transcript[0].text === 'First transcript line.', JSON.stringify(restoredNote.transcript));
    check('restored note keeps snapshots', Array.isArray(restoredNote.snapshots) && restoredNote.snapshots.some((s) => s.content === 'Original snapshot body'), JSON.stringify(restoredNote.snapshots));
    const attAfter = await fetch(`${BASE}/api/attachments/${attachmentId}`);
    const attBytes = await attAfter.text();
    check('attachment restored with the same id and bytes', attAfter.status === 200 && attBytes === 'attachment-bytes-12345', `${attAfter.status} ${attBytes.slice(0, 40)}`);
    const cardsAfter = await api('/api/flashcards');
    const card = (cardsAfter.data?.cards || []).find((c) => c.id === flashcardId);
    check('flashcard re-linked to the restored note', card?.noteId === richId, JSON.stringify(card));
    const trashAfterRestore = await api('/api/trash');
    check('trash no longer lists restored notes', !(trashAfterRestore.data?.trash || []).some((t) => t.id === approveRichOut.trashId), JSON.stringify(trashAfterRestore.data?.trash));

    console.log('\n== Trash list, permanent delete, empty trash ==');
    const tempNote = await api('/api/notes', { method: 'POST', json: { title: 'Temp Delete Me', content: 'temp body' } });
    const tempId = tempNote.data?.id;
    const delTemp = await api(`/api/notes/${tempId}`, { method: 'DELETE' });
    check('DELETE /api/notes/:id -> trashed', delTemp.status === 200 && delTemp.data?.trashed === true && typeof delTemp.data?.trash?.id === 'string', `${delTemp.status} ${JSON.stringify(delTemp.data).slice(0, 200)}`);
    check('DELETE response includes trash summary', delTemp.data?.trash?.displayTitle === 'Temp Delete Me' && delTemp.data?.trash?.isEmpty === false, JSON.stringify(delTemp.data?.trash));
    const trashId = delTemp.data?.trash?.id;
    const trashApi = await api('/api/trash');
    check('GET /api/trash lists it', (trashApi.data?.trash || []).some((t) => t.id === trashId), JSON.stringify(trashApi.data?.trash));
    const purgeOne = await api(`/api/trash/${trashId}`, { method: 'DELETE' });
    check('DELETE /api/trash/:id -> 200', purgeOne.status === 200, `got ${purgeOne.status}`);
    const restorePurged = await api(`/api/trash/${trashId}/restore`, { method: 'POST', json: {} });
    check('restoring a purged trash id -> 404', restorePurged.status === 404, `got ${restorePurged.status}`);

    const temp2 = await api('/api/notes', { method: 'POST', json: { title: 'Empty me', content: '' } });
    await api(`/api/notes/${temp2.data?.id}`, { method: 'DELETE' });
    const emptyTrash = await api('/api/trash', { method: 'DELETE' });
    check('DELETE /api/trash empties it -> 200', emptyTrash.status === 200, `got ${emptyTrash.status}`);
    const trashEmpty = await api('/api/trash');
    check('trash is empty after emptying', (trashEmpty.data?.trash || []).length === 0, JSON.stringify(trashEmpty.data?.trash));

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
  console.error('Note safety smoke test crashed:', err);
  process.exitCode = 1;
});
