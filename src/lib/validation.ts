import { z } from 'zod';
import { isValidModelLogoDataUrl } from '@/lib/modelLogo';

export const NOTE_TYPES = [
  'Note',
  'Meeting',
  'Spec',
  'Research',
  'Daily',
  'Web Clip',
  'Person',
  'Book',
  'Project',
] as const;
export type NoteTypeValue = (typeof NOTE_TYPES)[number];
export const noteTypeSchema = z.enum(NOTE_TYPES);

export const TONES = ['concise', 'executive', 'detailed'] as const;
export const toneSchema = z.enum(TONES);

export const PROVIDERS = ['local', 'custom'] as const;
export const providerSchema = z.enum(PROVIDERS);

export const uuidSchema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, 'Invalid UUID');

// ---------- Auth ----------

export const registerSchema = z.object({
  email: z.string().trim().toLowerCase().email('Enter a valid email address.').max(254),
  password: z.string().min(10, 'Password must be at least 10 characters.').max(128),
  name: z.string().trim().min(1).max(100).optional(),
  /** Optional owner-bootstrap token for production deployments (FOLIO_BOOTSTRAP_TOKEN). */
  bootstrapToken: z.string().trim().max(256).optional(),
  turnstileToken: z.string().trim().max(4096).optional(),
});

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().min(1).max(254),
  password: z.string().min(1).max(128),
  totpCode: z.string().trim().max(32).optional(),
  turnstileToken: z.string().trim().max(4096).optional(),
});

export const forgotPasswordSchema = z.object({
  email: z.string().trim().toLowerCase().email('Enter a valid email address.').max(254),
  turnstileToken: z.string().trim().max(4096).optional(),
});

export const resetPasswordSchema = z.object({
  token: z.string().trim().min(20, 'This reset link is invalid or has expired.').max(200),
  password: z.string().min(10, 'Password must be at least 10 characters.').max(128),
  totpCode: z.string().trim().max(32).optional(),
});

// ---------- Email ----------

export const shareEmailSchema = z.object({
  to: z.string().trim().toLowerCase().email('Enter a valid email address.').max(254),
  message: z.string().trim().max(1000).optional(),
});

export const adminEmailTestSchema = z.object({
  to: z.string().trim().toLowerCase().email('Enter a valid email address.').max(254).optional(),
});

// ---------- Notes / notebooks ----------

const tagsSchema = z.array(z.string().trim().max(64)).max(100);
const propertiesSchema = z.record(z.string(), z.unknown());

export const noteCreateSchema = z.object({
  title: z.string().max(500).optional(),
  folder: z.string().max(120).optional(),
  type: noteTypeSchema.optional(),
  content: z.string().max(2_000_000).optional(),
  tags: tagsSchema.optional(),
  properties: propertiesSchema.optional(),
  pinned: z.boolean().optional(),
});

export const notePatchSchema = noteCreateSchema.extend({
  archived: z.boolean().optional(),
  isPrivate: z.boolean().optional(),
});

export const notebookCreateSchema = z.object({
  name: z.string().trim().min(1, 'Notebook name is required.').max(120),
});

// ---------- Calendar ----------

export const calendarEventSchema = z.object({
  title: z.string().trim().min(1, 'Event title is required.').max(300),
  startTime: z.string().min(1).max(100),
  endTime: z.string().max(100).nullable().optional(),
  location: z.string().max(300).nullable().optional(),
  description: z.string().max(5000).nullable().optional(),
});

export const icsImportSchema = z.object({
  icsText: z.string().min(1).max(2_000_000),
});

export const calendarCreateSchema = z.union([icsImportSchema, calendarEventSchema]);

// ---------- Flashcards ----------

export const flashcardPairSchema = z.object({
  front: z.string().trim().min(1).max(5000),
  back: z.string().trim().min(1).max(5000),
});

export const flashcardSingleSchema = flashcardPairSchema.extend({
  noteId: uuidSchema.nullable().optional(),
});

export const flashcardBatchSchema = z.object({
  noteId: uuidSchema.nullable().optional(),
  cards: z.array(flashcardPairSchema).min(1).max(200),
});

export const flashcardCreateSchema = z.union([flashcardBatchSchema, flashcardSingleSchema]);

export const flashcardRatingSchema = z.object({
  rating: z.enum(['again', 'good', 'easy']),
});

// ---------- Transcripts ----------

export const transcriptSegmentInputSchema = z.object({
  speaker: z.string().trim().max(120).optional(),
  time: z.string().trim().max(20).optional(),
  startMs: z.number().int().min(0).max(7 * 24 * 3600 * 1000).optional(),
  endMs: z.number().int().min(0).max(7 * 24 * 3600 * 1000).optional(),
  text: z.string().trim().min(1).max(20_000),
});

export const transcriptBodySchema = z
  .object({
    segments: z.array(transcriptSegmentInputSchema).min(1).max(5000).optional(),
    speaker: z.string().trim().max(120).optional(),
    time: z.string().trim().max(20).optional(),
    startMs: z.number().int().min(0).max(7 * 24 * 3600 * 1000).optional(),
    endMs: z.number().int().min(0).max(7 * 24 * 3600 * 1000).optional(),
    text: z.string().trim().min(1).max(20_000).optional(),
  })
  .superRefine((val, ctx) => {
    if (!val.segments && !val.text) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Either segments or text is required.',
      });
    }
  });

export const transcriptSegmentPatchSchema = z
  .object({
    speaker: z.string().trim().min(1).max(120).optional(),
    text: z.string().trim().min(1).max(20_000).optional(),
  })
  .superRefine((val, ctx) => {
    if (val.speaker === undefined && val.text === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Nothing to update.',
      });
    }
  });

/** Batch approval payload: apply only the user-approved transcript corrections. */
export const transcriptCorrectionsApplySchema = z.object({
  corrections: z
    .array(
      z.object({
        segmentId: uuidSchema,
        /** The text the user saw and approved; guards against concurrent edits. */
        original: z.string().trim().min(1).max(20_000),
        corrected: z.string().trim().min(1).max(20_000),
      })
    )
    .min(1)
    .max(1000),
});

/** Request body for AI transcript correction suggestions (never writes). */
export const aiTranscriptCorrectSchema = z.object({
  noteId: uuidSchema,
  /** Optional model chosen in the AI chat (must be one of the configured models). */
  model: z.string().trim().max(200).optional(),
});

// ---------- Proposals / recipes ----------

export const proposalUpdateSchema = z.object({
  status: z.enum(['approved', 'dismissed']),
});

export const recipeCreateSchema = z.object({
  name: z.string().trim().min(1).max(120),
  prompt: z.string().trim().min(1).max(10_000),
});

// ---------- AI configuration ----------

export const aiModelOptionSchema = z.object({
  id: z.string().trim().min(1).max(200),
  displayName: z.string().trim().max(120).optional(),
  logoId: z.string().trim().max(64).optional(),
  disabled: z.boolean().optional(),
  logo: z
    .string()
    .trim()
    .max(1_500_000)
    .refine((v) => v === '' || isValidModelLogoDataUrl(v), 'Invalid model logo image.')
    .optional(),
});

const keyStrategySchema = z.enum(['failover', 'sticky', 'round_robin', 'random', 'least_used']);

export const aiConfigSchema = z.object({
  provider: providerSchema.optional(),
  endpointUrl: z.string().trim().max(2000).optional(),
  model: z.string().trim().max(200).optional(),
  modelDisplayName: z.string().trim().max(120).optional(),
  modelLogo: z
    .string()
    .trim()
    .max(1_500_000)
    .refine((v) => v === '' || isValidModelLogoDataUrl(v), 'Invalid model logo image.')
    .optional(),
  models: z.array(aiModelOptionSchema).max(50).optional(),
  apiKey: z.string().max(4000).optional(),
  apiKeys: z.array(z.string().max(4000)).max(20).optional(),
  apiKeyStrategy: keyStrategySchema.optional(),
  temperature: z.number().finite().min(0).max(2).optional(),
  tone: toneSchema.optional(),
  systemPrompt: z.string().max(20_000).optional(),
  activeProfileId: uuidSchema.nullable().optional(),
  endpointConfigured: z.boolean().optional(),
  clearApiKey: z.boolean().optional(),
  clearApiKeys: z.boolean().optional(),
  removeApiKeyIndices: z.array(z.number().int().min(0).max(50)).max(20).optional(),
});

export const transcriptionConfigSchema = z.object({
  geminiApiKey: z.string().max(4000).optional(),
  clearGeminiApiKey: z.boolean().optional(),
  geminiApiKeys: z.array(z.string().max(4000)).max(20).optional(),
  clearGeminiApiKeys: z.boolean().optional(),
  removeGeminiBackupIndices: z.array(z.number().int().min(0).max(50)).max(20).optional(),
  geminiKeyStrategy: keyStrategySchema.optional(),
  geminiModel: z.string().trim().max(100).optional(),
  geminiTtsModel: z.string().trim().max(100).optional(),
  geminiVoice: z.string().trim().max(40).optional(),
  fishApiKey: z.string().max(4000).optional(),
  clearFishApiKey: z.boolean().optional(),
  fishApiKeys: z.array(z.string().max(4000)).max(20).optional(),
  clearFishApiKeys: z.boolean().optional(),
  removeFishBackupIndices: z.array(z.number().int().min(0).max(50)).max(20).optional(),
  fishKeyStrategy: keyStrategySchema.optional(),
  fishModel: z.string().trim().max(64).optional(),
  fishReferenceId: z.string().trim().max(128).optional(),
  elevenlabsApiKey: z.string().max(4000).optional(),
  clearElevenlabsApiKey: z.boolean().optional(),
  elevenlabsApiKeys: z.array(z.string().max(4000)).max(20).optional(),
  clearElevenlabsApiKeys: z.boolean().optional(),
  removeElevenlabsBackupIndices: z.array(z.number().int().min(0).max(50)).max(20).optional(),
  elevenlabsKeyStrategy: keyStrategySchema.optional(),
  elevenlabsVoiceId: z.string().trim().max(100).optional(),
  elevenlabsModelId: z.string().trim().max(100).optional(),
  ttsProviderOrder: z.array(z.enum(['gemini', 'fish', 'elevenlabs'])).max(6).optional(),
  vocabulary: z.string().max(20_000).optional(),
});

export const webSearchConfigSchema = z.object({
  serperApiKey: z.string().max(4000).optional(),
  clearSerperApiKey: z.boolean().optional(),
  serperApiKeys: z.array(z.string().max(4000)).max(20).optional(),
  clearSerperApiKeys: z.boolean().optional(),
  removeSerperBackupIndices: z.array(z.number().int().min(0).max(50)).max(20).optional(),
  keyStrategy: keyStrategySchema.optional(),
});

export const aiProfileSchema = z.object({
  id: uuidSchema.nullable().optional(),
  name: z.string().trim().min(1, 'Profile name is required.').max(80),
  aiConfig: aiConfigSchema,
  activate: z.boolean().optional(),
});

export const aiConfigUpdateSchema = aiConfigSchema;

// ---------- AI requests ----------

/** What the assistant may use as context. `notebook` = the chat thread's notebook only. */
export const aiScopeSchema = z.enum(['note', 'notebook', 'meetings', 'all']);

export const chatTurnSchema = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.string().max(32_000),
});

/** Which conversation a chat request belongs to. */
export const aiThreadKindSchema = z.enum(['workspace', 'unfiled', 'notebook']);

export const aiThreadCreateSchema = z
  .object({
    kind: aiThreadKindSchema,
    /** Required for `notebook` threads; ignored otherwise. */
    notebookId: uuidSchema.optional(),
  })
  .superRefine((value, ctx) => {
    if (value.kind === 'notebook' && !value.notebookId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['notebookId'],
        message: 'notebookId is required for a notebook thread.',
      });
    }
  });

export const aiChatSchema = z
  .object({
    question: z.string().trim().max(120_000).default(''),
    scope: aiScopeSchema.optional(),
    noteId: uuidSchema.nullable().optional(),
    /**
     * Conversation this turn belongs to. Omitted → the user's "All notebooks"
     * thread, so older clients keep working.
     */
    threadId: uuidSchema.optional(),
    stream: z.boolean().optional(),
    history: z.array(chatTurnSchema).max(120).optional(),
  /** Chat attachments to include as model context (text + vision images). */
  attachmentIds: z.array(uuidSchema).max(100).optional(),
  /** Optional selected model id (must be in the provider's configured models). */
  model: z.string().trim().max(200).optional(),
  /** Agentic tool use (default true). Set false for plain single-shot answers. */
  agentic: z.boolean().optional(),
    /** Optional allowlist/denylist of tool names for this request. */
    disabledTools: z.array(z.string().trim().max(64)).max(40).optional(),
    // Deprecated: accepted for backward compatibility but ignored server-side.
    scopeNotes: z.array(z.unknown()).max(100).optional(),
    aiConfig: z.unknown().optional(),
  })
  .superRefine((value, ctx) => {
    if (!value.question.trim() && (!value.attachmentIds || value.attachmentIds.length === 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['question'],
        message: 'Question or at least one attachment is required.',
      });
    }
  });

export const briefLayoutSchema = z.enum(['hybrid', 'checkin', 'lecture', 'interview', 'executive']);

export const aiBriefSchema = z.object({
  noteId: uuidSchema,
  layout: briefLayoutSchema.optional(),
  /** Optional model chosen in the AI chat (must be one of the configured models). */
  model: z.string().trim().max(200).optional(),
});

export const aiLiveNoteSchema = z.object({
  noteId: uuidSchema,
  /** Current note draft (may include notes streamed in earlier live increments). */
  content: z.string().max(2_000_000).optional(),
  /** Optional model chosen in the AI chat (must be one of the configured models). */
  model: z.string().trim().max(200).optional(),
});

export const aiNoteMetaSchema = z.object({
  noteId: uuidSchema,
  /** Current note content; falls back to the stored note server-side. */
  content: z.string().max(2_000_000).optional(),
  /** Optional model chosen in the AI chat (must be one of the configured models). */
  model: z.string().trim().max(200).optional(),
});

export const aiEnhanceSchema = z.object({
  noteId: uuidSchema,
  /** Optional model chosen in the AI chat (must be one of the configured models). */
  model: z.string().trim().max(200).optional(),
});

export const transformModeSchema = z.enum([
  'summarize',
  'tasks',
  'tighten',
  'fix',
  'tone-friendly',
  'tone-professional',
  'tone-concise',
  'translate',
  'custom',
]);

export const aiTransformSchema = z.object({
  noteId: uuidSchema,
  mode: transformModeSchema,
  selectedText: z.string().max(100_000).optional(),
  targetLanguage: z.string().trim().min(1).max(40).optional(),
  customPrompt: z.string().trim().max(5000).optional(),
  /** Optional model chosen in the AI chat (must be one of the configured models). */
  model: z.string().trim().max(200).optional(),
});

export const aiStudySchema = z.object({
  noteId: uuidSchema,
  action: z.enum(['flashcards', 'quiz', 'tutor', 'audio_overview']),
  question: z.string().trim().max(5000).optional(),
  /** Requested number of quiz questions (3-10). */
  count: z.number().int().min(3).max(10).optional(),
  history: z
    .array(
      z.object({
        role: z.enum(['user', 'tutor']),
        text: z.string().max(20_000),
      })
    )
    .max(30)
    .optional(),
  /** Optional model chosen in the AI chat (must be one of the configured models). */
  model: z.string().trim().max(200).optional(),
});

export const aiStudyTtsSchema = z.object({
  text: z.string().trim().min(1).max(8000),
  voice: z.string().trim().max(40).optional(),
  noteId: uuidSchema.optional(),
  provider: z.enum(['auto', 'gemini', 'fish', 'elevenlabs']).optional(),
});

export const aiRecipeRunSchema = z.object({
  noteId: uuidSchema,
  recipe: z.object({
    name: z.string().trim().max(120).optional(),
    prompt: z.string().trim().min(1).max(10_000),
  }),
  /** Optional model chosen in the AI chat (must be one of the configured models). */
  model: z.string().trim().max(200).optional(),
});

export const aiProposalsSchema = z.object({
  noteId: uuidSchema,
  /** Optional model chosen in the AI chat (must be one of the configured models). */
  model: z.string().trim().max(200).optional(),
});

// ---------- Web clip / media / import ----------

export const clipCreateSchema = z.object({
  url: z.string().trim().min(1).max(2000),
  folder: z.string().trim().max(120).optional(),
});

export const mediaVideoImportSchema = z.object({
  url: z.string().trim().min(1).max(2000),
});

export const importFileSchema = z.object({
  name: z.string().trim().min(1).max(300),
  content: z.string().max(5_000_000),
});

export const importPayloadSchema = z.object({
  files: z.array(importFileSchema).min(1).max(500),
});

export const shareCreateSchema = z
  .object({
    rotate: z.boolean().optional(),
    expiresInDays: z.number().int().min(1).max(365).nullable().optional(),
  })
  .optional();

// ---------- Export helpers ----------

export type AiConfigInput = z.infer<typeof aiConfigSchema>;
export type NoteCreateInput = z.infer<typeof noteCreateSchema>;
export type NotePatchInput = z.infer<typeof notePatchSchema>;
export type TranscriptSegmentInput = z.infer<typeof transcriptSegmentInputSchema>;
