import { AiConfig, AiRecipe, Note } from '@/lib/types';

export const SEED_FOLDERS = ['Product', 'Engineering', 'Research', 'Meetings'];

export const DEFAULT_AI_CONFIG: AiConfig = {
  provider: 'builtin',
  endpointUrl: '',
  model: 'gpt-4o-mini',
  apiKey: '',
  temperature: 0.3,
  tone: 'concise',
  systemPrompt:
    "You are Folio, an editorial note-taking assistant. Answer concisely, preserve the user's voice, and cite specific note passages with [1], [2].",
};

export const DEFAULT_RECIPES: AiRecipe[] = [
  { id: 'exec-brief', name: 'Executive Brief', prompt: 'Distill this note into a 3-point executive brief with open commitments.' },
  { id: 'meeting-followup', name: 'Follow-up Email', prompt: 'Draft a concise follow-up email summarizing decisions and owners.' },
  { id: 'tighten', name: 'Tighten Prose', prompt: 'Remove filler words and tighten the prose without losing specifics.' },
  { id: 'questions', name: 'Open Questions', prompt: 'Identify unverified assumptions and follow-up questions to resolve next.' },
];

export function createSeedNotes(): Note[] {
  const now = Date.now();
  return [
    {
      id: 'note-1',
      title: 'Q4 Design System Audit & Token Cleanup',
      folder: 'Product',
      type: 'Spec',
      properties: { status: 'In Review', owner: 'Maya' },
      tags: ['design-system', 'tokens', 'q4'],
      pinned: true,
      archived: false,
      hasTranscript: false,
      transcript: [],
      snapshots: [],
      createdAt: now - 1000 * 60 * 60 * 50,
      updatedAt: now - 1000 * 60 * 24,
      content: `## Context
Across the web workspace we accumulated 14 redundant surface grays and inconsistent corner radii. See [[Editorial Typography & Grid Guidelines]] for the baseline token rules. The goal for Q4 is to standardize on a strict 3-tier nested radius scale (4px tags, 6px controls, 10px panels).

## Key Decisions
- Standardize neutral surfaces on warm paper tones for light mode and muted slate-ink for dark mode.
- Replace all decorative pill indicators with crisp tabular metadata and Lucide icons.
- Enforce WCAG AA contrast (minimum 4.5:1) on secondary metadata labels.

## Action Items
- [x] Inventory all border-radius values across core navigation components @Maya due:2026-12-10
- [ ] Publish updated CSS custom properties to the component package @Devon due:2026-12-16
- [ ] Review dark-mode focus ring contrast with frontend leads @Maya due:2026-12-18`,
    },
    {
      id: 'note-2',
      title: 'Weekly Product Sync — Dec 11',
      folder: 'Meetings',
      type: 'Meeting',
      properties: { attendees: 'Maya, Devon, Elena', date: '2026-12-11' },
      tags: ['sync', 'roadmap', 'transcript'],
      pinned: false,
      archived: false,
      hasTranscript: true,
      transcript: [
        {
          speaker: 'Maya (PM)',
          time: '00:14',
          text: 'Users love drafting rough bullets during calls, then hitting one button to pull out clean follow-ups.',
        },
        {
          speaker: 'Devon (Eng)',
          time: '01:08',
          text: 'Parsing Markdown checkboxes with @owner and due dates keeps the global task view synced with the note.',
        },
        {
          speaker: 'Elena (Design)',
          time: '02:22',
          text: 'Keep the AI diff transparent—user notes stay dark while AI additions appear muted until accepted.',
        },
      ],
      snapshots: [],
      createdAt: now - 1000 * 60 * 60 * 36,
      updatedAt: now - 1000 * 60 * 95,
      content: `## Summary
Aligned on shipping inline voice transcription, Granola-style note enhancement, and cross-note action item tracking before the end of the sprint. Connected to [[Q4 Design System Audit & Token Cleanup]] and [[User Interview Synthesis: Onboarding Friction]].

## Decisions
- Keep local-first storage as default so users can edit offline without latency.
- Expose customizable AI endpoints in Settings for teams running Ollama or OpenAI-compatible gateways.

## Action Items
- [ ] Finalize keyboard shortcut map for command palette and focus mode @Devon due:2026-12-15
- [ ] Run usability check on mobile drawer navigation at 375px width @Elena due:2026-12-17
- [x] Confirm Markdown export preserves task completion state @Maya due:2026-12-12`,
    },
    {
      id: 'note-3',
      title: 'User Interview Synthesis: Onboarding Friction',
      folder: 'Research',
      type: 'Research',
      properties: { cohort: '9 PMs & Researchers' },
      tags: ['ux-research', 'onboarding'],
      pinned: true,
      archived: false,
      hasTranscript: false,
      transcript: [],
      snapshots: [],
      createdAt: now - 1000 * 60 * 60 * 96,
      updatedAt: now - 1000 * 60 * 60 * 14,
      content: `## Cohort
Spoke with 9 researchers and product managers who take daily meeting notes across 3–5 projects. Referenced during [[Weekly Product Sync — Dec 11]].

## Recurring Themes
- **Blank-page hesitation:** 7 of 9 participants wanted starter templates one click away.
- **Trust in AI summaries:** Users preferred transparent inline diffs and source citations over silent overwrites.
- **Fast retrieval:** Bidirectional [[wiki-links]], tag filtering, and command search beat deep nested folders.

## Next Steps
- [ ] Test two-click template creation with 5 new beta signups @Elena due:2026-12-18`,
    },
    {
      id: 'note-4',
      title: 'Editorial Typography & Grid Guidelines',
      folder: 'Product',
      type: 'Note',
      properties: {},
      tags: ['design-system', 'typography'],
      pinned: false,
      archived: false,
      hasTranscript: false,
      transcript: [],
      snapshots: [],
      createdAt: now - 1000 * 60 * 60 * 180,
      updatedAt: now - 1000 * 60 * 60 * 52,
      content: `## Hierarchy
Keep line lengths between 65 and 75 characters in the reading pane. Use generous vertical rhythm (1.7 line-height) and tabular numerals for timestamps and word counts.

## Visual Restraint
- Prefer 1px hairline borders over heavy drop shadows.
- Pairs directly with [[Q4 Design System Audit & Token Cleanup]].`,
    },
  ];
}
