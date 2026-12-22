/**
 * Duplicate / cumulative transcript detection.
 *
 * Streaming transcription models can emit the same utterance more than once:
 * a final transcript mid-speech, then trailing interim hypotheses for the same
 * sentence, then another final when the turn closes. Treating each as a new
 * transcript segment creates repeated entries. These pure helpers compare a
 * newly arrived text against the text already committed for the current turn
 * and decide whether it is a duplicate, a cumulative extension (only save the
 * new tail), or genuinely new speech.
 */

interface WordToken {
  norm: string;
  start: number;
  end: number;
}

function wordTokens(text: string): WordToken[] {
  const tokens: WordToken[] = [];
  if (!text) return tokens;
  // Runs of non-whitespace characters without sentence punctuation; this keeps
  // Unicode letters/digits intact without needing ES2018 property escapes.
  const re = /[^\s.,!?;:()[\]{}"'“”‘’—–-]+/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    tokens.push({
      norm: match[0].toLowerCase(),
      start: match.index,
      end: match.index + match[0].length,
    });
  }
  return tokens;
}

export function transcriptTokenCount(text: string): number {
  return wordTokens(text).length;
}

function diceCoefficient(a: string[], b: string[]): number {
  if (a.length === 0 && b.length === 0) return 1;
  if (a.length === 0 || b.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const token of a) counts.set(token, (counts.get(token) || 0) + 1);
  let overlap = 0;
  for (const token of b) {
    const remaining = counts.get(token) || 0;
    if (remaining > 0) {
      overlap += 1;
      counts.set(token, remaining - 1);
    }
  }
  return (2 * overlap) / (a.length + b.length);
}

export type TranscriptUpdateKind = 'new' | 'duplicate' | 'extension';

export interface TranscriptComparison {
  kind: TranscriptUpdateKind;
  /** For `extension`: the new text after the already-committed prefix. */
  deltaText?: string;
  /** The text that should become the new committed baseline. */
  committedText: string;
  /** 0..1 overlap score between committed and incoming word sequences. */
  similarity: number;
}

/**
 * Decide how `incoming` relates to the text already `committed` for the
 * current utterance/turn.
 */
export function compareTranscriptUpdate(
  committedRaw: string,
  incomingRaw: string
): TranscriptComparison {
  const committed = (committedRaw || '').trim();
  const incoming = (incomingRaw || '').trim();
  const committedTokens = wordTokens(committed);
  const incomingTokens = wordTokens(incoming);

  if (incomingTokens.length === 0) {
    return { kind: 'duplicate', committedText: committed, similarity: 1 };
  }
  if (committedTokens.length === 0) {
    return { kind: 'new', committedText: incoming, similarity: 0 };
  }

  let prefix = 0;
  while (
    prefix < committedTokens.length &&
    prefix < incomingTokens.length &&
    committedTokens[prefix].norm === incomingTokens[prefix].norm
  ) {
    prefix += 1;
  }

  // Identical word sequence (punctuation/casing may differ) => duplicate.
  if (prefix === committedTokens.length && prefix === incomingTokens.length) {
    return { kind: 'duplicate', committedText: committed, similarity: 1 };
  }

  // Incoming starts with the full committed text and adds more words => save only the tail.
  if (prefix === committedTokens.length && incomingTokens.length > committedTokens.length) {
    const deltaStart = incomingTokens[prefix].start;
    const deltaText = incoming.slice(deltaStart).trim();
    return {
      kind: 'extension',
      deltaText,
      committedText: incoming,
      similarity: committedTokens.length / incomingTokens.length,
    };
  }

  // Incoming is a shorter prefix of the committed text (e.g. a trailing interim
  // hypothesis after the final was already saved) => the committed text already
  // contains everything in the incoming hypothesis, so treat it as duplicate.
  if (prefix === incomingTokens.length && committedTokens.length > incomingTokens.length) {
    return {
      kind: 'duplicate',
      committedText: committed,
      similarity: incomingTokens.length / committedTokens.length,
    };
  }

  // Neither is a prefix: treat as a near-duplicate when the word overlap is high
  // (minor revision of the same sentence), otherwise as a new utterance.
  const similarity = diceCoefficient(
    committedTokens.map((t) => t.norm),
    incomingTokens.map((t) => t.norm)
  );
  if (similarity >= 0.75) {
    return { kind: 'duplicate', committedText: committed, similarity };
  }
  return { kind: 'new', committedText: incoming, similarity };
}

/** True when `incoming` adds no new words to `previous`. */
export function isTranscriptDuplicate(previous: string, incoming: string): boolean {
  const comparison = compareTranscriptUpdate(previous, incoming);
  if (comparison.kind === 'duplicate') return true;
  if (comparison.kind === 'extension') {
    return !comparison.deltaText || comparison.deltaText.length === 0;
  }
  return false;
}

/** Near-duplicates are only skipped inside this window after the previous save. */
export const TRANSCRIPT_DUPLICATE_WINDOW_MS = 120_000;
/** Short utterances (<= 2 words) may legitimately repeat after a brief pause. */
export const TRANSCRIPT_SHORT_REPEAT_WINDOW_MS = 10_000;

/**
 * Decide whether a segment about to be saved is a duplicate of the last saved
 * segment for the same note. Used as a final guard in `persistSegment`.
 */
export function shouldSkipDuplicateTranscript(
  previousText: string,
  incomingText: string,
  elapsedMs: number
): boolean {
  if (!previousText || !incomingText) return false;
  if (!Number.isFinite(elapsedMs) || elapsedMs < 0) return false;
  const comparison = compareTranscriptUpdate(previousText, incomingText);
  if (comparison.kind !== 'duplicate') return false;
  const tokens = transcriptTokenCount(incomingText);
  if (tokens <= 2 && elapsedMs > TRANSCRIPT_SHORT_REPEAT_WINDOW_MS) return false;
  return elapsedMs <= TRANSCRIPT_DUPLICATE_WINDOW_MS;
}

export interface GeminiTranscriptDisplay {
  /** Text to show as the live row, or empty when nothing new is pending. */
  display: string;
  /** The incoming text is entirely covered by the committed text. */
  duplicate: boolean;
}

/**
 * Derive what should be shown in the live transcript preview for a Gemini
 * interim event, given the text already committed for the current turn.
 */
export function deriveGeminiInterimDisplay(
  committed: string,
  incoming: string
): GeminiTranscriptDisplay {
  const incomingText = (incoming || '').trim();
  if (!incomingText) return { display: '', duplicate: false };
  if (!(committed || '').trim()) return { display: incomingText, duplicate: false };
  const comparison = compareTranscriptUpdate(committed, incomingText);
  if (comparison.kind === 'duplicate') {
    return { display: '', duplicate: true };
  }
  if (comparison.kind === 'extension') {
    return { display: (comparison.deltaText || '').trim(), duplicate: false };
  }
  return { display: incomingText, duplicate: false };
}

/**
 * Collapse immediate stutter repetitions produced when speaking fast.
 *
 * Only runs of 3+ identical consecutive phrases of 1–4 words are collapsed
 * ("the see the see the see the ocean" -> "the see the ocean"). Twofold
 * repetitions are preserved because they can be intentional ("very very").
 * The longest phrase wins first so "see the" collapses before "the".
 */
export function collapseRepeatedPhrases(text: string, minRepeats = 3): string {
  if (!text) return text;
  const tokens = wordTokens(text);
  if (tokens.length < minRepeats) return text;

  const norm = tokens.map((t) => t.norm);
  let out = '';
  let cursor = 0;
  let i = 0;

  while (i < tokens.length) {
    let collapsed = false;
    for (let n = 4; n >= 1; n--) {
      if (i + n * minRepeats > tokens.length) continue;
      let repeats = 1;
      for (;;) {
        const nextStart = i + repeats * n;
        if (nextStart + n > tokens.length) break;
        let same = true;
        for (let k = 0; k < n; k++) {
          if (norm[i + k] !== norm[nextStart + k]) {
            same = false;
            break;
          }
        }
        if (!same) break;
        repeats += 1;
      }
      if (repeats >= minRepeats) {
        const firstStart = tokens[i].start;
        const firstEnd = tokens[i + n - 1].end;
        const endToken = tokens[i + repeats * n - 1];
        out += text.slice(cursor, firstStart) + text.slice(firstStart, firstEnd);
        cursor = endToken.end;
        i += repeats * n;
        collapsed = true;
        break;
      }
    }
    if (!collapsed) i += 1;
  }

  if (cursor === 0) return text;
  return (out + text.slice(cursor)).replace(/\s{2,}/g, ' ').trim();
}

/** A live interim hypothesis that has been quiet this long is treated as a pause. */
export const DICTATION_PAUSE_COMMIT_MS = 700;
const SENTENCE_END_RE = /[.!?]["')\]]*$/;

function joinDictationText(committedRaw: string, pendingRaw: string): string {
  const committed = (committedRaw || '').trimEnd();
  const pending = (pendingRaw || '').trim();
  if (!pending) return committed;
  if (!committed) return pending;
  return `${committed} ${pending}`;
}

function wordNormList(text: string): string[] {
  return wordTokens(text).map((t) => t.norm);
}

function isWordPrefixOf(shorterText: string, longerText: string): boolean {
  const shorter = wordNormList(shorterText);
  const longer = wordNormList(longerText);
  if (shorter.length === 0) return true;
  if (shorter.length > longer.length) return false;
  for (let i = 0; i < shorter.length; i++) {
    if (shorter[i] !== longer[i]) return false;
  }
  return true;
}

/** True when both strings contain the same words, ignoring case and punctuation. */
export function sameTranscriptWords(a: string, b: string): boolean {
  const aw = wordNormList(a);
  const bw = wordNormList(b);
  if (aw.length !== bw.length) return false;
  for (let i = 0; i < aw.length; i++) {
    if (aw[i] !== bw[i]) return false;
  }
  return true;
}

/** True when the committed text already ends with the incoming words. */
export function endsWithTranscriptWords(text: string, suffix: string): boolean {
  const words = wordNormList(text);
  const suffixWords = wordNormList(suffix);
  if (suffixWords.length === 0) return true;
  if (words.length < suffixWords.length) return false;
  const offset = words.length - suffixWords.length;
  for (let i = 0; i < suffixWords.length; i++) {
    if (words[offset + i] !== suffixWords[i]) return false;
  }
  return true;
}

/**
 * Remove a repeated tail of the committed transcript from the start of a new
 * hypothesis. Gemini Live re-emits the last few words of the previous sentence
 * when a new activity starts ("...long pause." followed by " pause. The third").
 *
 * - A lower-case continuation is stripped for any overlap (1+ words) when the
 *   previous text ended a sentence, or for 2+ words otherwise.
 * - An upper-case start is only stripped when it repeats the whole previous
 *   sentence ("The budget is due." -> "The budget is due. Next item"), so a
 *   genuinely new sentence that happens to share trailing words is kept.
 */
export function stripDictationOverlap(baseText: string, incomingRaw: string): string {
  const incoming = (incomingRaw || '').trim();
  if (!incoming) return '';
  const base = (baseText || '').trimEnd();
  if (!base) return incoming;
  const baseWords = wordTokens(base);
  const inWords = wordTokens(incoming);
  if (baseWords.length === 0 || inWords.length === 0) return incoming;
  const baseEndsSentence = SENTENCE_END_RE.test(base);
  const firstChar = incoming[inWords[0].start] ?? '';
  const firstIsLower =
    firstChar !== '' && firstChar === firstChar.toLowerCase() && firstChar !== firstChar.toUpperCase();
  // Words in the last sentence of the base text (used to recognise a full
  // sentence re-emission even when the server capitalises it).
  let lastSentenceStart = 0;
  for (let i = baseWords.length - 1; i > 0; i--) {
    const gap = base.slice(baseWords[i - 1].end, baseWords[i].start);
    if (/[.!?]/.test(gap)) {
      lastSentenceStart = i;
      break;
    }
  }
  const lastSentenceLen = baseWords.length - lastSentenceStart;
  const maxK = Math.min(60, baseWords.length, inWords.length);
  for (let k = maxK; k >= 1; k--) {
    let matches = true;
    for (let i = 0; i < k; i++) {
      if (baseWords[baseWords.length - k + i].norm !== inWords[i].norm) {
        matches = false;
        break;
      }
    }
    if (!matches) continue;
    const isWholeLastSentence = baseEndsSentence && lastSentenceLen >= 2 && k === lastSentenceLen;
    const shouldStrip = firstIsLower
      ? k >= 2 || (k === 1 && baseEndsSentence)
      : isWholeLastSentence;
    if (!shouldStrip) return incoming;
    const nextStart = k < inWords.length ? inWords[k].start : incoming.length;
    return incoming.slice(nextStart).trim();
  }
  return incoming;
}

export interface DictationInterimReconciliation {
  /** Finalized chunk to append to the committed input, if a pause boundary was crossed. */
  commit: string | null;
  /** Live hypothesis tail to display after the committed text. */
  pending: string;
}

/**
 * Reconcile a new live interim hypothesis with the previous one.
 *
 * Gemini Live's interim hypothesis is cumulative within an utterance but can
 * restart from scratch after a pause — sometimes without emitting a final
 * transcript event. When the hypothesis is replaced by a different sentence we
 * commit the previous hypothesis instead of overwriting it, otherwise a paused
 * speaker loses the sentence just spoken.
 */
export function reconcileDictationInterim(
  prevPendingRaw: string,
  incomingRaw: string,
  elapsedMs: number,
  committedText = ''
): DictationInterimReconciliation {
  const prev = (prevPendingRaw || '').trim();
  const incoming = (incomingRaw || '').trim();
  if (!incoming) return { commit: null, pending: prev };
  if (!prev) {
    return { commit: null, pending: stripDictationOverlap(committedText, incoming) };
  }
  const comparison = compareTranscriptUpdate(prev, incoming);
  if (comparison.kind === 'extension') {
    return { commit: null, pending: incoming };
  }
  if (comparison.kind === 'duplicate') {
    if (
      isWordPrefixOf(incoming, prev) ||
      transcriptTokenCount(incoming) < transcriptTokenCount(prev)
    ) {
      // Trailing or shortened hypothesis of the same utterance: keep the
      // richer hypothesis so the preview does not flicker backwards.
      return { commit: null, pending: prev };
    }
    // Revised wording for the same utterance: show the correction.
    return { commit: null, pending: stripDictationOverlap(committedText, incoming) };
  }
  const pendingEndsSentence = SENTENCE_END_RE.test(prev);
  const pauseGap = Number.isFinite(elapsedMs) && elapsedMs >= DICTATION_PAUSE_COMMIT_MS;
  if (pendingEndsSentence || pauseGap) {
    // Only commit words that are not already present at the end of the input.
    const alreadyCommitted = endsWithTranscriptWords(committedText, prev);
    const commit = alreadyCommitted ? null : stripDictationOverlap(committedText, prev) || null;
    const committedAfter = joinDictationText(committedText, commit || '');
    return {
      commit,
      pending: stripDictationOverlap(committedAfter, incoming),
    };
  }
  // Hypothesis restarted mid-utterance without a pause signal: replace it
  // silently rather than committing a partial fragment.
  return { commit: null, pending: stripDictationOverlap(committedText, incoming) };
}

/**
 * Reconcile a final transcript event. The final transcript is authoritative for
 * the utterance; if it merely restates words already committed (for example
 * after an implicit pause commit), nothing new is appended.
 */
export function reconcileDictationFinal(
  committedText: string,
  pendingRaw: string,
  incomingRaw: string
): { commit: string | null } {
  let incoming = (incomingRaw || '').trim();
  if (!incoming) return { commit: null };
  const pending = (pendingRaw || '').trim();
  // Gemini's final transcript is sometimes lower-cased ("need to...") or trims
  // a leading word ("The first..." -> "First...") relative to the live
  // hypothesis the user already saw. Keep the richer preview when the final
  // only restates it.
  if (
    pending &&
    (sameTranscriptWords(pending, incoming) ||
      (transcriptTokenCount(pending) > transcriptTokenCount(incoming) &&
        endsWithTranscriptWords(pending, incoming)))
  ) {
    incoming = pending;
  }
  if (endsWithTranscriptWords(committedText, incoming)) {
    return { commit: null };
  }
  // A cumulative final may repeat the previous sentence before the new words.
  const base = (committedText || '').trimEnd();
  const finalText = base ? stripDictationOverlap(base, incoming) : incoming;
  if (!finalText) {
    // The pending preview was more complete than the final event; keep it.
    if (pending && !endsWithTranscriptWords(committedText, pending)) {
      return { commit: stripDictationOverlap(committedText, pending) || null };
    }
    return { commit: null };
  }
  if (endsWithTranscriptWords(committedText, finalText)) {
    return { commit: null };
  }
  return { commit: finalText };
}
