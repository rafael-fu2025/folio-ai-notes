import { ParsedTask } from '@/lib/types';

export function getWordCount(text: string): number {
  const cleaned = text.trim();
  return cleaned ? cleaned.split(/\s+/).length : 0;
}

export function extractWikiLinks(content: string): string[] {
  const links: string[] = [];
  const re = /\[\[([^\]]+)\]\]/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(content)) !== null) {
    links.push(match[1].trim());
  }
  return links;
}

export function extractTasks(content: string): ParsedTask[] {
  const lines = content.split('\n');
  const tasks: ParsedTask[] = [];
  lines.forEach((line, idx) => {
    const m = line.match(/^\s*[-*]\s+\[([ xX])\]\s+(.+)$/);
    if (!m) return;
    const raw = m[2].trim();
    const ownerMatch = raw.match(/@([A-Za-z0-9_-]+)/);
    const dueMatch = raw.match(/due:(\d{4}-\d{2}-\d{2})/);
    const cleanText = raw
      .replace(/@[A-Za-z0-9_-]+/g, '')
      .replace(/due:\d{4}-\d{2}-\d{2}/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    tasks.push({
      lineIndex: idx,
      done: m[1].toLowerCase() === 'x',
      text: cleanText || raw,
      owner: ownerMatch ? ownerMatch[1] : null,
      due: dueMatch ? dueMatch[1] : null,
    });
  });
  return tasks;
}

export function extractHeadings(content: string): Array<{ level: number; text: string }> {
  return content
    .split('\n')
    .filter((l) => /^#{1,3}\s+/.test(l))
    .map((l) => ({
      level: (l.match(/^(#+)/)?.[1].length ?? 1),
      text: l.replace(/^#{1,3}\s+/, '').trim(),
    }));
}

export function formatRelativeTime(ts: number): string {
  const diff = Math.max(0, Date.now() - ts);
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}
