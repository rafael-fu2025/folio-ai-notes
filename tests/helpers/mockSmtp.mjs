/**
 * Standalone mock SMTP server for tests. Accepts AUTH PLAIN/LOGIN and appends
 * every accepted message as one JSON line to the outbox file.
 *
 * Usage:
 *   MOCK_SMTP_PORT=2526 MOCK_SMTP_OUTBOX=/tmp/folio-smtp-outbox.jsonl \
 *     node tests/helpers/mockSmtp.mjs
 *
 * The Folio server under test is pointed at it with:
 *   SMTP_HOST=127.0.0.1 SMTP_PORT=2526 SMTP_SECURE=false SMTP_USER=... SMTP_PASS=...
 */
import net from 'node:net';
import fs from 'node:fs';

const PORT = Number(process.env.MOCK_SMTP_PORT || 2526);
const OUTBOX = process.env.MOCK_SMTP_OUTBOX || '';

function record(entry) {
  if (!OUTBOX) return;
  try {
    fs.appendFileSync(OUTBOX, `${JSON.stringify(entry)}\n`);
  } catch (err) {
    console.error('[mock-smtp] failed to write outbox:', err.message);
  }
}

const server = net.createServer((socket) => {
  let buffer = '';
  let inData = false;
  let dataLines = [];
  let current = { from: '', to: [], auth: '' };
  let loginStage = null;

  const send = (line) => socket.write(`${line}\r\n`);
  send('220 mock.smtp.local ESMTP ready');

  socket.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    let idx;
    while ((idx = buffer.indexOf('\r\n')) !== -1) {
      const line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);

      if (inData) {
        if (line === '.') {
          inData = false;
          record({
            at: new Date().toISOString(),
            from: current.from,
            to: [...current.to],
            auth: current.auth,
            raw: dataLines.join('\r\n'),
          });
          dataLines = [];
          current = { from: '', to: [], auth: '' };
          send('250 2.0.0 OK queued');
        } else {
          dataLines.push(line.startsWith('..') ? line.slice(1) : line);
        }
        continue;
      }

      if (loginStage === 'user') {
        current.auth = `LOGIN:${Buffer.from(line, 'base64').toString('utf8')}`;
        loginStage = 'pass';
        send('334 UGFzc3dvcmQ6');
        continue;
      }
      if (loginStage === 'pass') {
        current.auth += `:${Buffer.from(line, 'base64').toString('utf8')}`;
        loginStage = null;
        send('235 2.7.0 Authentication successful');
        continue;
      }

      const upper = line.toUpperCase();
      if (upper.startsWith('EHLO') || upper.startsWith('HELO')) {
        send('250-mock.smtp.local');
        send('250-AUTH PLAIN LOGIN');
        send('250 SIZE 10485760');
      } else if (upper.startsWith('AUTH PLAIN')) {
        const b64 = line.slice('AUTH PLAIN '.length).trim();
        const decoded = Buffer.from(b64, 'base64').toString('utf8').split('\0');
        current.auth = `PLAIN:${decoded[1] || ''}:${decoded[2] || ''}`;
        send('235 2.7.0 Authentication successful');
      } else if (upper.startsWith('AUTH LOGIN')) {
        loginStage = 'user';
        send('334 VXNlcm5hbWU6');
      } else if (upper.startsWith('MAIL FROM:')) {
        const m = line.match(/<([^>]*)>/);
        current.from = m ? m[1] : line.slice('MAIL FROM:'.length).trim();
        send('250 2.1.0 OK');
      } else if (upper.startsWith('RCPT TO:')) {
        const m = line.match(/<([^>]*)>/);
        current.to.push(m ? m[1] : line.slice('RCPT TO:'.length).trim());
        send('250 2.1.5 OK');
      } else if (upper === 'DATA') {
        inData = true;
        send('354 End data with <CR><LF>.<CR><LF>');
      } else if (upper === 'RSET') {
        current = { from: '', to: [], auth: '' };
        send('250 2.0.0 OK');
      } else if (upper === 'NOOP') {
        send('250 2.0.0 OK');
      } else if (upper === 'QUIT') {
        send('221 2.0.0 Bye');
        socket.end();
      } else {
        send('250 OK');
      }
    }
  });
  socket.on('error', () => {});
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[mock-smtp] listening on 127.0.0.1:${PORT}`);
  if (OUTBOX) {
    try {
      fs.writeFileSync(OUTBOX, '');
    } catch {
      // ignore
    }
  }
});
