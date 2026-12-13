import { ActionProposal, AiCitation, AiRecipe, EnhanceBlock, Note } from '@/lib/types';
import { extractTasks, getWordCount } from '@/lib/parsers/noteParser';

export function generateNoteSummary(note: Note | null): string[] {
  if (!note || !note.content.trim()) {
    return ['Add a few sentences or bullets to generate an instant summary.'];
  }
  const lines = note.content
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('```') && !l.startsWith('---'));

  const bullets: string[] = [];
  for (const l of lines) {
    if (l.startsWith('#')) continue;
    const clean = l
      .replace(/^[-*]\s+(\[[ xX]\]\s+)?/, '')
      .replace(/^>\s+/, '')
      .replace(/^\d+\.\s+/, '')
      .replace(/\*\*/g, '')
      .trim();
    if (clean.length > 22 && bullets.length < 3) {
      bullets.push(clean.length > 135 ? `${clean.slice(0, 132).trim()}...` : clean);
    }
  }
  return bullets.length ? bullets : [note.title || 'Draft note in progress.'];
}

export function answerQuestionLocally(
  question: string,
  scopeNotes: Note[],
  activeNote: Note | null,
  scope: 'note' | 'all'
): { text: string; citations: AiCitation[]; insertable: string | null } {
  const q = question.trim();
  const ql = q.toLowerCase();

  if (scopeNotes.length === 0) {
    return { text: 'There are no active notes in this scope yet.', citations: [], insertable: null };
  }

  if (/\b(summar|recap|tldr|overview|takeaway)\b/.test(ql)) {
    if (scope === 'note' && activeNote) {
      const pts = generateNoteSummary(activeNote);
      const citations = pts.map((p, i) => ({
        num: i + 1,
        noteId: activeNote.id,
        title: activeNote.title,
        snippet: p,
      }));
      return {
        text: `Summary of "${activeNote.title}":\n\n${pts.map((p, i) => `- ${p} [${i + 1}]`).join('\n')}`,
        citations,
        insertable: `\n\n## AI Summary\n${pts.map((p) => `- ${p}`).join('\n')}`,
      };
    }
    const top = scopeNotes.slice(0, 4);
    const citations = top.map((n, i) => ({
      num: i + 1,
      noteId: n.id,
      title: n.title,
      snippet: generateNoteSummary(n)[0],
    }));
    return {
      text: `Workspace overview (${scopeNotes.length} notes):\n\n${citations.map((c) => `- ${c.title}: ${c.snippet} [${c.num}]`).join('\n')}`,
      citations,
      insertable: null,
    };
  }

  if (/\b(task|action|todo|open|checklist|next step|owner)\b/.test(ql)) {
    const allOpen = scopeNotes.flatMap((n) =>
      extractTasks(n.content)
        .filter((t) => !t.done)
        .map((t) => ({ ...t, noteId: n.id, noteTitle: n.title }))
    );
    if (allOpen.length === 0) {
      return { text: 'All checklist items in this scope are completed.', citations: [], insertable: null };
    }
    const slice = allOpen.slice(0, 6);
    const citations = slice.map((item, i) => ({
      num: i + 1,
      noteId: item.noteId,
      title: item.noteTitle,
      snippet: item.text,
    }));
    const lines = slice.map(
      (item, i) => `- [ ] ${item.text}${item.owner ? ` @${item.owner}` : ''}${item.due ? ` (${item.due})` : ''} [${i + 1}]`
    );
    return {
      text: `Found ${allOpen.length} open action item${allOpen.length === 1 ? '' : 's'}:\n\n${lines.join('\n')}`,
      citations,
      insertable: scope === 'note' ? `\n\n## Open Action Items\n${slice.map((i) => `- [ ] ${i.text}`).join('\n')}` : null,
    };
  }

  const stopWords = new Set(['what', 'where', 'when', 'which', 'about', 'from', 'with', 'this', 'that', 'have', 'does', 'note', 'notes', 'show', 'find', 'tell', 'give']);
  const terms = ql.replace(/[^a-z0-9\s-]/g, '').split(/\s+/).filter((w) => w.length > 2 && !stopWords.has(w));
  const matches: Array<{ score: number; noteId: string; noteTitle: string; line: string }> = [];

  scopeNotes.forEach((n) => {
    n.content
      .split('\n')
      .filter((l) => l.trim() && !l.startsWith('```'))
      .forEach((line) => {
        const ll = line.toLowerCase();
        const hits = terms.filter((t) => ll.includes(t)).length;
        if (hits > 0) {
          matches.push({ score: hits, noteId: n.id, noteTitle: n.title, line: line.replace(/^[-*#>\s]+/, '').trim() });
        }
      });
    (n.transcript || []).forEach((seg) => {
      const ll = seg.text.toLowerCase();
      const hits = terms.filter((t) => ll.includes(t)).length;
      if (hits > 0) {
        matches.push({ score: hits, noteId: n.id, noteTitle: `${n.title} (Transcript)`, line: `${seg.speaker}: ${seg.text}` });
      }
    });
  });

  matches.sort((a, b) => b.score - a.score);
  if (matches.length > 0) {
    const top = matches.slice(0, 3);
    const citations = top.map((m, i) => ({ num: i + 1, noteId: m.noteId, title: m.noteTitle, snippet: m.line }));
    return {
      text: `Grounded passages found:\n\n${top.map((m, i) => `- ${m.line} [${i + 1}]`).join('\n')}`,
      citations,
      insertable: null,
    };
  }

  const target = activeNote || scopeNotes[0];
  return {
    text: `Scanned ${scopeNotes.length} note${scopeNotes.length === 1 ? '' : 's'} without an exact match for "${q}". "${target.title}" has ${getWordCount(target.content)} words and ${extractTasks(target.content).filter((t) => !t.done).length} open tasks.`,
    citations: [],
    insertable: null,
  };
}

export function buildEnhanceBlocks(note: Note): EnhanceBlock[] {
  const blocks: EnhanceBlock[] = [];
  note.content
    .split('\n')
    .filter((l) => l.trim())
    .slice(0, 4)
    .forEach((l, idx) => blocks.push({ id: `blk-u-${idx}`, kind: 'user', text: l }));

  if (note.transcript && note.transcript.length > 0) {
    note.transcript.forEach((seg, idx) => {
      blocks.push({
        id: `blk-ai-tr-${idx}`,
        kind: 'ai',
        accepted: false,
        dismissed: false,
        text: `- **From transcript (${seg.speaker}, ${seg.time}):** ${seg.text}`,
      });
    });
  } else {
    const openCount = extractTasks(note.content).filter((t) => !t.done).length;
    blocks.push({
      id: 'blk-ai-0',
      kind: 'ai',
      accepted: false,
      dismissed: false,
      text: `## AI Context Expansion\n- Clarified scope for **${note.title || 'this note'}** under *${note.folder}* with ${openCount} open action item${openCount === 1 ? '' : 's'}.`,
    });
    blocks.push({
      id: 'blk-ai-1',
      kind: 'ai',
      accepted: false,
      dismissed: false,
      text: `- [ ] Confirm final sign-off and share recap @Maya due:${new Date(Date.now() + 86400000 * 3).toISOString().slice(0, 10)}`,
    });
  }
  return blocks;
}

export function runRecipeLocally(recipe: AiRecipe, note: Note): string {
  const summary = generateNoteSummary(note);
  const openTasks = extractTasks(note.content).filter((t) => !t.done);

  if (recipe.id === 'exec-brief') {
    return [
      `Executive Brief: ${note.title}`,
      `Notebook: ${note.folder} · ${getWordCount(note.content)} words`,
      '',
      'Key Points:',
      ...summary.map((s) => `- ${s}`),
      '',
      `Open Action Items (${openTasks.length}):`,
      ...(openTasks.length ? openTasks.map((t) => `- [ ] ${t.text}${t.owner ? ` @${t.owner}` : ''}${t.due ? ` due:${t.due}` : ''}`) : ['- None detected']),
    ].join('\n');
  }
  if (recipe.id === 'meeting-followup') {
    return [
      `Subject: Follow-up — ${note.title}`,
      '',
      'Hi team,',
      '',
      'Here is a quick recap of what we aligned on:',
      ...summary.map((s) => `- ${s}`),
      '',
      openTasks.length ? 'Next steps:' : 'No open action items were logged.',
      ...openTasks.map((t) => `- ${t.text}${t.owner ? ` (${t.owner})` : ''}${t.due ? ` — by ${t.due}` : ''}`),
    ].join('\n');
  }
  if (recipe.id === 'tighten') {
    return note.content
      .split('\n')
      .map((l) => l.replace(/\b(very|really|actually|basically|just|in order to)\b\s*/gi, ''))
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }
  return `Recipe "${recipe.name}" (${recipe.prompt})\n\nKey signals from "${note.title}":\n${summary.map((s) => `- ${s}`).join('\n')}`;
}

export function buildActionProposals(note: Note): ActionProposal[] {
  const openTasks = extractTasks(note.content).filter((t) => !t.done);
  const proposals: ActionProposal[] = [];
  if (openTasks.length > 0) {
    const t = openTasks[0];
    proposals.push({
      id: `prop-linear-${Date.now()}`,
      target: 'Linear',
      title: `Create issue: ${t.text.slice(0, 56)}`,
      payload: `Project: ${note.folder}\nAssignee: ${t.owner || 'Unassigned'}\nDue: ${t.due || 'Next Sprint'}\nSource: ${note.title}`,
      status: 'pending',
    });
  }
  proposals.push({
    id: `prop-slack-${Date.now() + 1}`,
    target: 'Slack',
    title: `Post recap of "${note.title.slice(0, 42)}"`,
    payload: `Channel: #${note.folder.toLowerCase()}-updates\nSummary: ${generateNoteSummary(note)[0]}`,
    status: 'pending',
  });
  return proposals;
}
