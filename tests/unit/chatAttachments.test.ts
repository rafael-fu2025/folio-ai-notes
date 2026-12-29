import { describe, expect, it } from 'vitest';
import {
  classifyFile,
  formatBytes,
  getFileExtension,
  guessMimeType,
  mimeFromExtension,
} from '@/lib/chatAttachments';
import {
  buildChatAttachmentContext,
  MAX_ATTACHMENT_CONTEXT_CHARS,
  wrapAttachmentContextBlock,
} from '@/lib/ai/chatAttachmentContext';
import {
  extractAttachmentContent,
  MAX_EXTRACTED_CHARS,
} from '@/lib/chatAttachmentExtract';
import type { LoadedChatAttachment } from '@/lib/chatAttachmentStore';
import type { ChatAttachmentMeta } from '@/lib/chatAttachments';

function meta(overrides: Partial<ChatAttachmentMeta> = {}): ChatAttachmentMeta {
  return {
    id: '00000000-0000-0000-0000-000000000010',
    filename: 'notes.txt',
    mimeType: 'text/plain',
    sizeBytes: 12,
    kind: 'text',
    hasText: true,
    textChars: 12,
    image: false,
    note: 'text',
    url: '/api/chat/attachments/00000000-0000-0000-0000-000000000010',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('chat attachment helpers', () => {
  it('extracts extensions including dotfiles', () => {
    expect(getFileExtension('Report.FINAL.PDF')).toBe('pdf');
    expect(getFileExtension('archive.tar.gz')).toBe('gz');
    expect(getFileExtension('README')).toBe('');
    expect(getFileExtension('.env')).toBe('env');
    expect(getFileExtension('.gitignore')).toBe('gitignore');
    expect(getFileExtension('C:\\path\\to\\file.TSX')).toBe('tsx');
  });

  it('guesses MIME types from extensions without rejecting unknown types', () => {
    expect(guessMimeType('photo.png')).toBe('image/png');
    expect(guessMimeType('sheet.xlsx')).toBe(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    expect(guessMimeType('deck.pptx')).toBe(
      'application/vnd.openxmlformats-officedocument.presentationml.presentation'
    );
    expect(guessMimeType('notes.unknownext')).toBe('application/octet-stream');
    expect(mimeFromExtension('data.csv')).toBe('text/csv');
    expect(mimeFromExtension('noext')).toBeNull();
  });

  it('classifies files into UI/parse kinds', () => {
    expect(classifyFile('a.png')).toBe('image');
    expect(classifyFile('a.pdf')).toBe('pdf');
    expect(classifyFile('a.docx')).toBe('document');
    expect(classifyFile('a.xlsx')).toBe('spreadsheet');
    expect(classifyFile('a.pptx')).toBe('presentation');
    expect(classifyFile('a.py')).toBe('code');
    expect(classifyFile('a.md')).toBe('text');
    expect(classifyFile('a.mp3')).toBe('audio');
    expect(classifyFile('a.mp4')).toBe('video');
    expect(classifyFile('a.zip')).toBe('archive');
    expect(classifyFile('a.epub')).toBe('ebook');
    expect(classifyFile('a.csv')).toBe('data');
    expect(classifyFile('a.bin')).toBe('binary');
    // MIME wins when extension is missing.
    expect(classifyFile('blob', 'image/webp')).toBe('image');
  });

  it('formats byte sizes', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(10 * 1024 * 1024)).toBe('10 MB');
  });
});

describe('buildChatAttachmentContext', () => {
  it('builds numbered untrusted blocks and vision data URLs', () => {
    const loaded: LoadedChatAttachment[] = [
      {
        meta: meta({ filename: 'report.pdf', mimeType: 'application/pdf', kind: 'pdf' }),
        extractedText: 'Quarterly revenue grew 20%.',
        imageData: null,
      },
      {
        meta: meta({
          filename: 'chart.png',
          mimeType: 'image/png',
          kind: 'image',
          image: true,
        }),
        extractedText: '',
        imageData: Buffer.from([1, 2, 3]),
      },
    ];
    const ctx = buildChatAttachmentContext(loaded);
    expect(ctx.metaCount).toBe(2);
    expect(ctx.text).toContain('[Attachment 1] report.pdf');
    expect(ctx.text).toContain('Quarterly revenue grew 20%.');
    expect(ctx.text).toContain('[Attachment 2] chart.png');
    expect(ctx.text).toContain('[image attached for visual inspection]');
    expect(ctx.images).toEqual(['data:image/png;base64,AQID']);
  });

  it('bounds total attachment text and notes omitted files', () => {
    const big = 'x'.repeat(MAX_ATTACHMENT_CONTEXT_CHARS + 5000);
    const loaded: LoadedChatAttachment[] = [
      { meta: meta(), extractedText: big, imageData: null },
      { meta: meta({ id: 'b', filename: 'second.txt' }), extractedText: 'second body', imageData: null },
    ];
    const ctx = buildChatAttachmentContext(loaded);
    expect(ctx.text.length).toBeLessThan(MAX_ATTACHMENT_CONTEXT_CHARS + 2000);
    expect(ctx.text).toContain('[truncated');
    // With one huge first file, the second file still reports omission or is
    // trimmed at the shared budget.
    expect(ctx.text).toContain('second.txt');
  });

  it('reports missing text and wraps context with delimiters', () => {
    const loaded: LoadedChatAttachment[] = [
      { meta: meta({ filename: 'blob.bin', kind: 'binary', hasText: false }), extractedText: '', imageData: null },
    ];
    const ctx = buildChatAttachmentContext(loaded);
    expect(ctx.text).toContain('No readable text could be extracted');
    expect(ctx.images).toEqual([]);
    const wrapped = wrapAttachmentContextBlock(ctx.text);
    expect(wrapped.startsWith('---BEGIN ATTACHMENT CONTEXT')).toBe(true);
    expect(wrapped.endsWith('---END ATTACHMENT CONTEXT---')).toBe(true);
    expect(wrapAttachmentContextBlock('')).toBe('');
  });
});

describe('extractAttachmentContent', () => {
  it('extracts plain text, markdown, CSV and HTML files', async () => {
    const text = await extractAttachmentContent('hello.txt', Buffer.from('Hello world'));
    expect(text.kind).toBe('text');
    expect(text.text).toBe('Hello world');

    const csv = await extractAttachmentContent('data.csv', Buffer.from('a,b\n1,2\n'));
    expect(csv.kind).toBe('data');
    expect(csv.text).toContain('a,b');

    const html = await extractAttachmentContent(
      'page.html',
      Buffer.from('<html><body><h1>Title</h1><p>Paragraph</p></body></html>')
    );
    expect(html.text).toContain('Title');
    expect(html.text).toContain('Paragraph');
    expect(html.text).not.toContain('<h1>');
  });

  it('extracts zip archive listings and file contents', async () => {
    const { createZipBuffer } = await import('@/lib/zip');
    const buf = createZipBuffer([
      { name: 'notes/a.txt', content: 'Inside A' },
      { name: 'b.md', content: '# Inside B' },
    ]);
    const res = await extractAttachmentContent('bundle.zip', buf);
    expect(res.kind).toBe('archive');
    expect(res.text).toContain('Archive contents (2 entries)');
    expect(res.text).toContain('### notes/a.txt');
    expect(res.text).toContain('Inside A');
    expect(res.text).toContain('### b.md');
    expect(res.text).toContain('# Inside B');
  });

  it('extracts xlsx spreadsheets to CSV per sheet', async () => {
    const { createZipBuffer } = await import('@/lib/zip');
    const buf = createZipBuffer([
      {
        name: 'xl/workbook.xml',
        content:
          '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Scores" sheetId="1" r:id="rId1"/></sheets></workbook>',
      },
      {
        name: 'xl/_rels/workbook.xml.rels',
        content:
          '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
      },
      {
        name: 'xl/sharedStrings.xml',
        content:
          '<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>Name</t></si><si><t>Score</t></si><si><t>Ada</t></si></sst>',
      },
      {
        name: 'xl/worksheets/sheet1.xml',
        content:
          '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>99</v></c></row></sheetData></worksheet>',
      },
    ]);
    const res = await extractAttachmentContent('scores.xlsx', buf);
    expect(res.kind).toBe('spreadsheet');
    expect(res.text).toContain('## Sheet: Scores');
    expect(res.text).toContain('Name,Score');
    expect(res.text).toContain('Ada,99');
  });

  it('rejects zip bombs before decompressing into memory (F-06)', async () => {
    const { zipSync } = await import('fflate');
    // 10 MB of zeros compresses down to ~10 KB (ratio ~1000x > 100x cap).
    const bomb = Buffer.from(
      zipSync({ 'bomb.txt': new Uint8Array(10 * 1024 * 1024) }, { level: 9 })
    );
    expect(bomb.length).toBeLessThan(64 * 1024);
    const { safeUnzip, ArchiveLimitError } = await import('@/lib/chatAttachmentExtract');
    expect(() => safeUnzip(bomb)).toThrow(ArchiveLimitError);

    // extractAttachmentContent gracefully falls back to binary metadata summary without OOM.
    const res = await extractAttachmentContent('bomb.zip', bomb);
    expect(res.note).toMatch(/compression ratio|failed/i);
    expect(res.text).toContain('Binary file: bomb.zip');
  });

  it('extracts RTF and legacy text-like buffers', async () => {
    const rtf = Buffer.from('{\\rtf1\\ansi Hello \\b world\\b0\\par Second line}');
    const res = await extractAttachmentContent('doc.rtf', rtf, 'application/rtf');
    expect(res.kind).toBe('document');
    expect(res.text).toContain('Hello');
    expect(res.text).toContain('Second line');
  });

  it('keeps an uploadable metadata summary for unknown binary files', async () => {
    const binary = Buffer.from([0, 1, 2, 3, 255, 0, 4, 5]);
    const res = await extractAttachmentContent('data.bin', binary, 'application/octet-stream');
    expect(res.kind).toBe('binary');
    expect(res.text).toContain('Binary file: data.bin');
    expect(res.text).toContain('8 bytes');
  });

  it('marks image uploads for vision without text extraction', async () => {
    const res = await extractAttachmentContent('photo.png', Buffer.from([137, 80, 78, 71]), 'image/png');
    expect(res.kind).toBe('image');
    expect(res.text).toBe('');
    expect(res.note).toContain('vision');
  });

  it('never exceeds MAX_EXTRACTED_CHARS', async () => {
    const huge = Buffer.from('a'.repeat(MAX_EXTRACTED_CHARS + 10_000));
    const res = await extractAttachmentContent('huge.txt', huge);
    expect(res.text.length).toBeLessThanOrEqual(MAX_EXTRACTED_CHARS + 100);
  });
});

describe('extractAttachmentContent (binary office formats)', () => {
  function makeMinimalPdf(text: string): Buffer {
    const content = `BT /F1 24 Tf 72 720 Td (${text}) Tj ET`;
    const objects = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ];
    let pdf = '%PDF-1.4\n';
    const offsets: number[] = [];
    objects.forEach((obj, idx) => {
      offsets.push(pdf.length);
      pdf += `${idx + 1} 0 obj\n${obj}\nendobj\n`;
    });
    const xrefOffset = pdf.length;
    pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (const off of offsets) {
      pdf += `${String(off).padStart(10, '0')} 00000 n \n`;
    }
    pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
    return Buffer.from(pdf, 'latin1');
  }

  it('extracts text from a PDF', async () => {
    const pdf = makeMinimalPdf('Hello Folio PDF');
    const res = await extractAttachmentContent('sample.pdf', pdf, 'application/pdf');
    expect(res.kind).toBe('pdf');
    expect(res.text).toContain('Hello Folio PDF');
  });

  it('extracts text from a DOCX', async () => {
    const { createZipBuffer } = await import('@/lib/zip');
    const docx = createZipBuffer([
      {
        name: '[Content_Types].xml',
        content:
          '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
      },
      {
        name: '_rels/.rels',
        content:
          '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
      },
      {
        name: 'word/document.xml',
        content:
          '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Hello DOCX</w:t></w:r></w:p></w:body></w:document>',
      },
    ]);
    const res = await extractAttachmentContent(
      'sample.docx',
      docx,
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    );
    expect(res.kind).toBe('document');
    expect(res.text).toContain('Hello DOCX');
  });

  it('extracts text from a PPTX', async () => {
    const { createZipBuffer } = await import('@/lib/zip');
    const pptx = createZipBuffer([
      {
        name: 'ppt/slides/slide1.xml',
        content:
          '<?xml version="1.0"?><p:sld xmlns:p="p" xmlns:a="a"><p:cSld><a:t>Hello PPTX</a:t></p:cSld></p:sld>',
      },
    ]);
    const res = await extractAttachmentContent(
      'deck.pptx',
      pptx,
      'application/vnd.openxmlformats-officedocument.presentationml.presentation'
    );
    expect(res.kind).toBe('presentation');
    expect(res.text).toContain('--- Slide 1 ---');
    expect(res.text).toContain('Hello PPTX');
  });
});

describe('chat attachment context in model messages', () => {
  it('buildMessages adds attachment context and vision parts', async () => {
    const { buildMessages } = await import('@/lib/ai/provider');
    const config = {
      provider: 'local' as const,
      endpointUrl: 'http://127.0.0.1:1/v1/chat/completions',
      model: 'test-model',
      apiKey: '',
      temperature: 0.3,
      tone: 'concise' as const,
      systemPrompt: 'You are a test assistant.',
    };
    const messages = buildMessages(
      config,
      'Summarize the attachment',
      '',
      undefined,
      undefined,
      undefined,
      '[Attachment 1] report.pdf\nRevenue grew 20%.',
      ['data:image/png;base64,AQID']
    );
    const user = messages[messages.length - 1];
    expect(Array.isArray(user.content)).toBe(true);
    const parts = user.content as Array<{ type: string; text?: string }>;
    expect(parts[0].type).toBe('text');
    expect(parts[0].text).toContain('Summarize the attachment');
    expect(parts[0].text).toContain('---BEGIN ATTACHMENT CONTEXT');
    expect(parts[0].text).toContain('Revenue grew 20%.');
    expect(parts.some((p) => p.type === 'image_url')).toBe(true);
  });

  it('buildAgentMessages adds attachment context without images when none provided', async () => {
    const { buildAgentMessages } = await import('@/lib/ai/agentRunner');
    const config = {
      provider: 'local' as const,
      endpointUrl: 'http://127.0.0.1:1/v1/chat/completions',
      model: 'test-model',
      apiKey: '',
      temperature: 0.3,
      tone: 'concise' as const,
      systemPrompt: 'You are a test assistant.',
    };
    const messages = buildAgentMessages({
      config,
      question: '',
      attachmentContext: '[Attachment 1] notes.txt\nHello from the file.',
    });
    const user = messages[messages.length - 1];
    expect(typeof user.content).toBe('string');
    expect(user.content as string).toContain('Hello from the file.');
    expect(user.content as string).toContain('---BEGIN ATTACHMENT CONTEXT');
  });

  it('vision helpers flatten multipart content and detect unsupported errors', async () => {
    const {
      buildUserContentWithImages,
      flattenContentPartsToText,
      isVisionUnsupportedStatus,
    } = await import('@/lib/ai/contentParts');
    const content = buildUserContentWithImages('hello', ['data:image/png;base64,AA==']);
    expect(Array.isArray(content)).toBe(true);
    const flattened = flattenContentPartsToText([
      { role: 'user', content },
      { role: 'assistant', content: 'plain' },
    ]);
    expect(flattened[0].content).toBe('hello');
    expect(flattened[1].content).toBe('plain');
    expect(isVisionUnsupportedStatus(400, 'image_url is not supported')).toBe(true);
    expect(isVisionUnsupportedStatus(422, 'invalid content type')).toBe(true);
    expect(isVisionUnsupportedStatus(400, 'invalid JSON body')).toBe(false);
    expect(isVisionUnsupportedStatus(500, 'image error')).toBe(false);
  });
});
