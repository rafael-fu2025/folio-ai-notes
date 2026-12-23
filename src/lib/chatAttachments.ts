/**
 * Shared chat attachment contracts and format helpers.
 * Kept free of Node-only imports so the client UI can use the same constants.
 */

export interface ChatAttachmentMeta {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  kind: ChatAttachmentKind;
  /** Whether the server extracted readable text for this file. */
  hasText: boolean;
  /** Length of the extracted text stored server-side. */
  textChars: number;
  /** True when the file is an image the model can inspect directly (vision). */
  image: boolean;
  /** Short server-side note about extraction (e.g. "pdf", "binary"). */
  note?: string;
  url: string;
  createdAt: string;
}

export type ChatAttachmentKind =
  | 'image'
  | 'pdf'
  | 'document'
  | 'spreadsheet'
  | 'presentation'
  | 'text'
  | 'code'
  | 'audio'
  | 'video'
  | 'archive'
  | 'ebook'
  | 'data'
  | 'binary';

const EXTENSION_MIME: Record<string, string> = {
  // images
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  avif: 'image/avif',
  heic: 'image/heic',
  heif: 'image/heif',
  ico: 'image/x-icon',
  // documents
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  rtf: 'application/rtf',
  odt: 'application/vnd.oasis.opendocument.text',
  pages: 'application/vnd.apple.pages',
  epub: 'application/epub+zip',
  // spreadsheets / data
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xlsm: 'application/vnd.ms-excel.sheet.macroEnabled.12',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  json: 'application/json',
  jsonl: 'application/x-ndjson',
  ndjson: 'application/x-ndjson',
  xml: 'application/xml',
  yaml: 'text/yaml',
  yml: 'text/yaml',
  toml: 'text/plain',
  // presentations
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odp: 'application/vnd.oasis.opendocument.presentation',
  // text / markup / code
  txt: 'text/plain',
  text: 'text/plain',
  log: 'text/plain',
  md: 'text/markdown',
  markdown: 'text/markdown',
  mdx: 'text/markdown',
  rst: 'text/plain',
  tex: 'text/plain',
  html: 'text/html',
  htm: 'text/html',
  xhtml: 'application/xhtml+xml',
  css: 'text/css',
  scss: 'text/x-scss',
  sass: 'text/x-sass',
  less: 'text/x-less',
  js: 'text/javascript',
  mjs: 'text/javascript',
  cjs: 'text/javascript',
  jsx: 'text/jsx',
  ts: 'text/typescript',
  tsx: 'text/tsx',
  py: 'text/x-python',
  pyw: 'text/x-python',
  rb: 'text/x-ruby',
  go: 'text/x-go',
  rs: 'text/x-rust',
  java: 'text/x-java',
  kt: 'text/x-kotlin',
  kts: 'text/x-kotlin',
  swift: 'text/x-swift',
  c: 'text/x-c',
  h: 'text/x-c',
  cc: 'text/x-c++',
  cpp: 'text/x-c++',
  cxx: 'text/x-c++',
  hpp: 'text/x-c++',
  cs: 'text/x-csharp',
  php: 'text/x-php',
  sql: 'text/x-sql',
  sh: 'text/x-shellscript',
  bash: 'text/x-shellscript',
  zsh: 'text/x-shellscript',
  ps1: 'text/x-powershell',
  bat: 'text/x-batch',
  cmd: 'text/x-batch',
  lua: 'text/x-lua',
  pl: 'text/x-perl',
  r: 'text/x-r',
  dart: 'text/x-dart',
  scala: 'text/x-scala',
  ex: 'text/x-elixir',
  exs: 'text/x-elixir',
  erl: 'text/x-erlang',
  hs: 'text/x-haskell',
  clj: 'text/x-clojure',
  vue: 'text/plain',
  svelte: 'text/plain',
  astro: 'text/plain',
  graphql: 'text/plain',
  gql: 'text/plain',
  proto: 'text/plain',
  ini: 'text/plain',
  cfg: 'text/plain',
  conf: 'text/plain',
  env: 'text/plain',
  dockerfile: 'text/plain',
  makefile: 'text/plain',
  gitignore: 'text/plain',
  diff: 'text/plain',
  patch: 'text/plain',
  srt: 'text/plain',
  vtt: 'text/vtt',
  // audio / video
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/opus',
  flac: 'audio/flac',
  wma: 'audio/x-ms-wma',
  aiff: 'audio/aiff',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
  // archives
  zip: 'application/zip',
  gz: 'application/gzip',
  tgz: 'application/gzip',
  tar: 'application/x-tar',
  rar: 'application/vnd.rar',
  '7z': 'application/x-7z-compressed',
  // misc
  eml: 'message/rfc822',
  msg: 'application/vnd.ms-outlook',
  ics: 'text/calendar',
  vcf: 'text/vcard',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
};

export function getFileExtension(filename: string): string {
  const base = (filename || '').split(/[\\/]/).pop() || '';
  const lower = base.toLowerCase();
  // Dotfiles such as .env / .gitignore carry no extension.
  if (lower.startsWith('.') && lower.indexOf('.', 1) === -1) return lower.slice(1);
  const idx = lower.lastIndexOf('.');
  if (idx <= 0 || idx === lower.length - 1) return '';
  return lower.slice(idx + 1);
}

/** Best-effort MIME guess from the filename; never rejects. */
export function guessMimeType(filename: string): string {
  const ext = getFileExtension(filename);
  return EXTENSION_MIME[ext] || 'application/octet-stream';
}

export function mimeFromExtension(filename: string): string | null {
  const ext = getFileExtension(filename);
  return EXTENSION_MIME[ext] || null;
}

const CODE_EXTENSIONS = new Set([
  'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'py', 'pyw', 'rb', 'go', 'rs', 'java', 'kt', 'kts',
  'swift', 'c', 'h', 'cc', 'cpp', 'cxx', 'hpp', 'cs', 'php', 'sql', 'sh', 'bash', 'zsh',
  'ps1', 'bat', 'cmd', 'lua', 'pl', 'r', 'dart', 'scala', 'ex', 'exs', 'erl', 'hs', 'clj',
  'vue', 'svelte', 'astro', 'graphql', 'gql', 'proto', 'css', 'scss', 'sass', 'less', 'json',
  'jsonl', 'ndjson', 'xml', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'env', 'dockerfile',
  'makefile', 'gitignore', 'sql',
]);

const TEXT_EXTENSIONS = new Set([
  'txt', 'text', 'log', 'md', 'markdown', 'mdx', 'rst', 'tex', 'csv', 'tsv', 'html', 'htm',
  'xhtml', 'srt', 'vtt', 'ics', 'vcf', 'diff', 'patch', 'eml',
]);

const AUDIO_EXTENSIONS = new Set(['mp3', 'wav', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'flac', 'wma', 'aiff']);
const VIDEO_EXTENSIONS = new Set(['mp4', 'm4v', 'mov', 'webm', 'mkv', 'avi']);
const ARCHIVE_EXTENSIONS = new Set(['zip', 'gz', 'tgz', 'tar', 'rar', '7z']);
const IMAGE_EXTENSIONS = new Set([
  'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tif', 'tiff', 'avif', 'heic', 'heif', 'ico',
]);

/** Classify an upload for UI icons and server-side parsing. */
export function classifyFile(filename: string, mimeType?: string | null): ChatAttachmentKind {
  const ext = getFileExtension(filename);
  const mime = (mimeType || '').split(';')[0].trim().toLowerCase();
  if (mime.startsWith('image/') || IMAGE_EXTENSIONS.has(ext)) return 'image';
  if (mime.startsWith('audio/') || AUDIO_EXTENSIONS.has(ext)) return 'audio';
  if (mime.startsWith('video/') || VIDEO_EXTENSIONS.has(ext)) return 'video';
  if (ext === 'pdf' || mime === 'application/pdf') return 'pdf';
  if (ext === 'epub' || mime === 'application/epub+zip') return 'ebook';
  if (['xls', 'xlsx', 'xlsm', 'ods'].includes(ext) || mime.includes('spreadsheet') || mime.includes('ms-excel')) {
    return 'spreadsheet';
  }
  if (['ppt', 'pptx', 'odp'].includes(ext) || mime.includes('presentation') || mime.includes('ms-powerpoint')) {
    return 'presentation';
  }
  if (['doc', 'docx', 'rtf', 'odt', 'pages'].includes(ext) || mime.includes('wordprocessing') || mime === 'application/rtf') {
    return 'document';
  }
  if (ARCHIVE_EXTENSIONS.has(ext) || mime.includes('zip') || mime.includes('gzip') || mime.includes('tar') || mime.includes('compressed')) {
    return 'archive';
  }
  if (['csv', 'tsv', 'json', 'jsonl', 'ndjson'].includes(ext) || mime === 'text/csv' || mime === 'application/json') {
    return 'data';
  }
  if (CODE_EXTENSIONS.has(ext)) return 'code';
  if (TEXT_EXTENSIONS.has(ext) || mime.startsWith('text/')) return 'text';
  return 'binary';
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  const digits = idx === 0 || value >= 10 ? 0 : 1;
  return `${value.toFixed(digits)} ${units[idx]}`;
}
