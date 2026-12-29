export type ChangelogTag = 'new' | 'improved' | 'fix';

export interface ChangelogItem {
  tag: ChangelogTag;
  text: string;
}

export interface ChangelogRelease {
  date: string;
  title: string;
  items: ChangelogItem[];
}

export const FOLIO_GITHUB_URL = 'https://github.com/rafael-fu2025/folio-ai-notes';

/**
 * Curated, user-facing release highlights derived from main feature and
 * quality-of-life milestones.
 */
export const FOLIO_CHANGELOG: ChangelogRelease[] = [
  {
    date: 'Dec 29, 2026',
    title: 'Social Sign-In, Polished Study Audio & Remote MCP',
    items: [
      {
        tag: 'new',
        text: 'Sign in with Google or GitHub alongside email and password, with seamless 2FA support.',
      },
      {
        tag: 'new',
        text: 'Personal Remote MCP server with revocable access tokens to connect your notes to external AI tools.',
      },
      {
        tag: 'improved',
        text: 'Study Mode Audio Overview now streams Gemini voice with a centered live waveform and loading indicator.',
      },
      {
        tag: 'improved',
        text: 'Study tabs and Admin Console sections now persist cleanly in URLs across page reloads.',
      },
      {
        tag: 'fix',
        text: 'Switching notebooks from the note header dropdown now switches the active notebook view cleanly.',
      },
    ],
  },
  {
    date: 'Dec 28, 2026',
    title: 'Inline Image Editing & Redesigned Study Desk',
    items: [
      {
        tag: 'new',
        text: 'Inline note image editing — resize, align (left, center, right), link, caption, and replace images from a floating toolbar.',
      },
      {
        tag: 'new',
        text: 'Redesigned Study Desk featuring spaced-repetition Flashcards, Auto Quiz, AI Study Tutor, and saved Audio Overviews.',
      },
      {
        tag: 'improved',
        text: 'Searchable AI model selector, URL-backed workspace views, and persistent audio overviews across reloads.',
      },
      {
        tag: 'fix',
        text: 'Active open note stays visible to the AI Assistant across every chat scope and auto-scrolls spoken transcripts.',
      },
    ],
  },
  {
    date: 'Dec 26, 2026',
    title: 'Version History & Expanded Agent Tools',
    items: [
      {
        tag: 'new',
        text: 'Note Version History lets you browse previous snapshots and restore earlier edits anytime.',
      },
      {
        tag: 'new',
        text: 'Expanded Agent Mode workspace tools with clear write-approval previews before modifying notes or calendar events.',
      },
      {
        tag: 'improved',
        text: 'Interactive workspace walkthrough on the sign-in screen and smoother live transcription reconnects.',
      },
    ],
  },
  {
    date: 'Dec 23, 2026',
    title: 'Chat Attachments & Live AI Notes',
    items: [
      {
        tag: 'new',
        text: 'Attach PDFs, DOCX files, and images directly in AI chat for grounded answers and vision support.',
      },
      {
        tag: 'new',
        text: 'Live AI Notes automatically structure and summarize notes as your meeting progresses.',
      },
      {
        tag: 'improved',
        text: 'Multi-model provider profiles and custom model logos in the assistant picker.',
      },
    ],
  },
  {
    date: 'Dec 22, 2026',
    title: 'Gemini Live Transcription & Right-Click Formatting',
    items: [
      {
        tag: 'new',
        text: 'Gemini Live real-time transcription with speaker timestamps and one-click transcript cleanup.',
      },
      {
        tag: 'new',
        text: 'Right-click highlighted text in any note for instant formatting and AI writing shortcuts.',
      },
    ],
  },
  {
    date: 'Dec 14, 2026',
    title: 'Browser Tab & Mic Audio Capture',
    items: [
      {
        tag: 'new',
        text: 'Capture either microphone or browser tab/meeting audio with continuous voice activity detection.',
      },
      {
        tag: 'fix',
        text: 'Auto-recycle long speech sessions smoothly without losing recent transcript segments.',
      },
    ],
  },
];
