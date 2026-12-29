import { dump as yamlDump, JSON_SCHEMA, load as yamlLoad } from 'js-yaml';

/**
 * Safe YAML-only Markdown frontmatter parser and serializer.
 *
 * Replaces `gray-matter` to eliminate:
 * - Arbitrary JavaScript execution via `---js` / `---javascript` delimiters (CWE-94/95)
 * - Unbounded global `matter.cache` memory growth
 * - Re-parsing note bodies during Markdown export
 */

const FRONTMATTER_OPEN_RE = /^---([a-zA-Z0-9_-]*)[ \t]*\r?\n/;
const ALLOWED_LANGUAGES = new Set(['', 'yaml', 'yml']);

export interface ParsedFrontmatter {
  data: Record<string, unknown>;
  content: string;
}

/**
 * Parse optional YAML frontmatter from a Markdown/text document.
 *
 * Only plain `---` or `---yaml` / `---yml` fences are accepted. Any other
 * language fence (such as `---js` or `---javascript`) is never evaluated and
 * the entire document is returned unchanged as plain content.
 */
export function parseFrontmatterSafe(raw: string): ParsedFrontmatter {
  if (typeof raw !== 'string' || !raw.startsWith('---')) {
    return { data: {}, content: typeof raw === 'string' ? raw : '' };
  }

  const openMatch = FRONTMATTER_OPEN_RE.exec(raw);
  if (!openMatch) {
    return { data: {}, content: raw };
  }

  const lang = (openMatch[1] || '').trim().toLowerCase();
  if (!ALLOWED_LANGUAGES.has(lang)) {
    // Reject non-YAML engines (e.g. ---js, ---javascript, ---coffee) cleanly.
    return { data: {}, content: raw };
  }

  const rest = raw.slice(openMatch[0].length);
  const closeMatch = /\r?\n---[ \t]*(?:\r?\n|$)/.exec(rest);
  if (!closeMatch) {
    // Handle empty frontmatter block (`---\n---`)
    const emptyMatch = /^---[ \t]*(?:\r?\n|$)/.exec(rest);
    if (emptyMatch) {
      return { data: {}, content: rest.slice(emptyMatch[0].length) };
    }
    return { data: {}, content: raw };
  }

  const yamlSource = rest.slice(0, closeMatch.index);
  const content = rest.slice(closeMatch.index + closeMatch[0].length);

  try {
    const parsed = yamlLoad(yamlSource, { schema: JSON_SCHEMA });
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return {
        data: parsed as Record<string, unknown>,
        content,
      };
    }
    // Fall back to default safe YAML 1.2 schema (supports dates/booleans, no JS eval)
    const fallback = yamlLoad(yamlSource);
    if (fallback && typeof fallback === 'object' && !Array.isArray(fallback)) {
      return {
        data: fallback as Record<string, unknown>,
        content,
      };
    }
    return { data: {}, content };
  } catch {
    try {
      const fallback = yamlLoad(yamlSource);
      if (fallback && typeof fallback === 'object' && !Array.isArray(fallback)) {
        return {
          data: fallback as Record<string, unknown>,
          content,
        };
      }
    } catch {
      // Malformed YAML: treat the whole document as plain content.
    }
    return { data: {}, content: raw };
  }
}

/**
 * Prepend YAML frontmatter to a Markdown body without ever parsing or
 * evaluating the body content.
 */
export function stringifyFrontmatterSafe(
  body: string,
  data: Record<string, unknown>
): string {
  const safeBody = typeof body === 'string' ? body : '';
  const entries = Object.entries(data || {}).filter(([, v]) => v !== undefined);
  if (entries.length === 0) return safeBody;

  const cleanObj: Record<string, unknown> = {};
  for (const [key, value] of entries) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    cleanObj[key] = value;
  }

  const dumped = yamlDump(cleanObj, {
    lineWidth: -1,
    noRefs: true,
    skipInvalid: true,
  }).trimEnd();

  if (!dumped) return safeBody;
  const separator = safeBody.startsWith('\n') ? '' : '\n';
  return `---\n${dumped}\n---${separator}${safeBody}`;
}
