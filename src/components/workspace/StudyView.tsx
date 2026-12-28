'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  CheckCircle2,
  GraduationCap,
  Headphones,
  HelpCircle,
  Layers,
  Loader2,
  Play,
  Plus,
  Send,
  Sparkles,
  Square,
  Trash2,
} from 'lucide-react';
import { Flashcard, Note } from '@/lib/types';
import { CustomSelect } from '@/components/ui/CustomSelect';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';

interface Props {
  notes: Note[];
  activeNoteId: string | null;
  /** Model chosen in the AI chat; study generation uses it when set. */
  model?: string;
  onToast: (msg: string) => void;
}

interface QuizQuestion {
  question: string;
  options: string[];
  answerIndex: number;
  explanation?: string;
}

async function readJsonSafe<T>(res: Response): Promise<T & { error?: string }> {
  try {
    const data = (await res.json()) as T & { error?: string };
    return data && typeof data === 'object' ? data : ({} as T & { error?: string });
  } catch {
    return {} as T & { error?: string };
  }
}

function sanitizeQuestions(raw: unknown): QuizQuestion[] {
  if (!Array.isArray(raw)) return [];
  const out: QuizQuestion[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const q = item as Record<string, unknown>;
    const question = typeof q.question === 'string' ? q.question.trim() : '';
    const options = Array.isArray(q.options)
      ? q.options
          .filter((o): o is string => typeof o === 'string')
          .map((o) => o.trim())
          .filter(Boolean)
      : [];
    const answerIndex =
      typeof q.answerIndex === 'number' ? q.answerIndex : Number(q.answerIndex);
    if (!question || options.length < 2) continue;
    if (!Number.isInteger(answerIndex) || answerIndex < 0 || answerIndex >= options.length) {
      continue;
    }
    const explanation =
      typeof q.explanation === 'string' && q.explanation.trim()
        ? q.explanation.trim()
        : undefined;
    out.push({ question, options, answerIndex, explanation });
  }
  return out.slice(0, 10);
}

export function StudyView({ notes, activeNoteId, model, onToast }: Props) {
  const [tab, setTab] = useState<'flashcards' | 'quiz' | 'tutor' | 'audio'>('flashcards');
  const [selectedNoteId, setSelectedNoteId] = useState<string>(
    activeNoteId || notes.find((n) => !n.archived && !n.isPrivate)?.id || ''
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Flashcards state
  const [cards, setCards] = useState<Flashcard[]>([]);
  const [loadingCards, setLoadingCards] = useState(true);
  const [cardsError, setCardsError] = useState<string | null>(null);
  const [reviewIdx, setReviewIdx] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [reviewMode, setReviewMode] = useState<'due' | 'all'>('due');
  const [noteOnly, setNoteOnly] = useState(false);
  const [frontInput, setFrontInput] = useState('');
  const [backInput, setBackInput] = useState('');
  const [savingCard, setSavingCard] = useState(false);
  const [ratingCardId, setRatingCardId] = useState<string | null>(null);
  const [deletingCardId, setDeletingCardId] = useState<string | null>(null);
  /** Flashcard awaiting confirmation in the custom dialog (never a native confirm). */
  const [pendingDeleteCard, setPendingDeleteCard] = useState<Flashcard | null>(null);
  const [generatingCards, setGeneratingCards] = useState(false);

  // Quiz state
  const [questions, setQuestions] = useState<QuizQuestion[]>([]);
  const [answers, setAnswers] = useState<Record<number, number>>({});
  const [generatingQuiz, setGeneratingQuiz] = useState(false);

  // Tutor state
  const [tutorInput, setTutorInput] = useState('');
  const [tutorMessages, setTutorMessages] = useState<Array<{ role: 'user' | 'tutor'; text: string }>>([]);
  const [tutorBusy, setTutorBusy] = useState(false);
  const tutorEndRef = useRef<HTMLDivElement | null>(null);

  // Audio Overview state
  const [audioScript, setAudioScript] = useState('');
  const [generatingAudio, setGeneratingAudio] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [speechRate, setSpeechRate] = useState(1);
  const [audioError, setAudioError] = useState<string | null>(null);

  const availableNotes = useMemo(
    () => notes.filter((n) => !n.archived && !n.isPrivate),
    [notes]
  );

  const selectedNote = useMemo(
    () => availableNotes.find((n) => n.id === selectedNoteId) || availableNotes[0] || null,
    [availableNotes, selectedNoteId]
  );
  const selectedNoteKey = selectedNote?.id || '';

  const loadCards = useCallback(async () => {
    setLoadingCards(true);
    setCardsError(null);
    try {
      const res = await fetch('/api/flashcards', { cache: 'no-store' });
      const data = await readJsonSafe<{ cards?: Flashcard[] }>(res);
      if (!res.ok) {
        setCardsError(data.error || 'Could not load flashcards.');
        return;
      }
      setCards(Array.isArray(data.cards) ? data.cards : []);
    } catch {
      setCardsError('Network error while loading flashcards.');
    } finally {
      setLoadingCards(false);
    }
  }, []);

  useEffect(() => {
    void loadCards();
    return () => {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, [loadCards]);

  // Reset note-scoped state when the selected note changes.
  useEffect(() => {
    setQuestions([]);
    setAnswers({});
    setTutorMessages([]);
    setAudioScript('');
    setAudioError(null);
    setErrorMsg(null);
    setReviewIdx(0);
    setFlipped(false);
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    setSpeaking(false);
  }, [selectedNoteKey]);

  useEffect(() => {
    setReviewIdx(0);
    setFlipped(false);
  }, [reviewMode, noteOnly]);

  useEffect(() => {
    if (tab === 'tutor') {
      tutorEndRef.current?.scrollIntoView({ block: 'end' });
    }
  }, [tutorMessages, tab]);

  const scopedCards = useMemo(() => {
    if (noteOnly && selectedNote) {
      return cards.filter((c) => c.noteId === selectedNote.id);
    }
    return cards;
  }, [cards, noteOnly, selectedNote]);

  // "Due" means review time has arrived (with a 1-hour grace window).
  const dueCards = useMemo(
    () => scopedCards.filter((c) => c.nextReviewAt <= Date.now() + 3600 * 1000),
    [scopedCards]
  );
  const deck = reviewMode === 'all' ? scopedCards : dueCards;
  const safeIdx = deck.length > 0 ? reviewIdx % deck.length : 0;
  const currentCard = deck[safeIdx] || null;
  const noDueCards = reviewMode === 'due' && dueCards.length === 0 && scopedCards.length > 0;

  const handleAddCard = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingCard) return;
    const front = frontInput.trim();
    const back = backInput.trim();
    if (!front || !back) return;
    setSavingCard(true);
    try {
      const res = await fetch('/api/flashcards', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          noteId: selectedNote?.id || null,
          front,
          back,
        }),
      });
      const data = await readJsonSafe<{ cards?: Flashcard[] }>(res);
      if (res.ok && Array.isArray(data.cards) && data.cards.length > 0) {
        setCards((prev) => [...data.cards!, ...prev]);
        setFrontInput('');
        setBackInput('');
        if (reviewMode === 'due') setReviewMode('all');
        onToast('Flashcard saved');
      } else {
        const msg = data.error || 'Could not save flashcard.';
        setErrorMsg(msg);
        onToast(msg);
      }
    } catch {
      const msg = 'Network error while saving flashcard.';
      setErrorMsg(msg);
      onToast(msg);
    } finally {
      setSavingCard(false);
    }
  };

  const handleRateCard = async (card: Flashcard, rating: 'again' | 'good' | 'easy') => {
    if (ratingCardId) return;
    setRatingCardId(card.id);
    try {
      const res = await fetch(`/api/flashcards/${card.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rating }),
      });
      const updated = await readJsonSafe<{
        easeFactor?: number;
        intervalDays?: number;
        nextReviewAt?: number;
      }>(res);
      if (
        !res.ok ||
        typeof updated.nextReviewAt !== 'number' ||
        typeof updated.intervalDays !== 'number'
      ) {
        const msg = updated.error || 'Could not save your review. Please try again.';
        setErrorMsg(msg);
        onToast(msg);
        return;
      }
      const nextEase = typeof updated.easeFactor === 'number' ? updated.easeFactor : card.easeFactor;
      const nextInterval = updated.intervalDays;
      const nextReviewAt = updated.nextReviewAt;
      setCards((prev) =>
        prev.map((c) =>
          c.id === card.id
            ? { ...c, easeFactor: nextEase, intervalDays: nextInterval, nextReviewAt }
            : c
        )
      );
      setFlipped(false);
      // In "all cards" mode the card stays in the deck, so advance. In "due" mode
      // the rated card leaves the due deck and the next card shifts into this index.
      if (reviewMode === 'all') {
        setReviewIdx(safeIdx + 1);
      } else {
        setReviewIdx(safeIdx);
      }
      onToast(
        rating === 'again'
          ? 'Scheduled for review again tomorrow'
          : `Next review in ${nextInterval} day(s)`
      );
    } catch {
      const msg = 'Network error while saving your review. Please try again.';
      setErrorMsg(msg);
      onToast(msg);
    } finally {
      setRatingCardId(null);
    }
  };

  const handleDeleteCard = async (id: string) => {
    if (deletingCardId) return;
    setPendingDeleteCard(null);
    setDeletingCardId(id);
    try {
      const res = await fetch(`/api/flashcards/${id}`, { method: 'DELETE' });
      const data = await readJsonSafe<{ ok?: boolean }>(res);
      if (!res.ok && res.status !== 404) {
        const msg = data.error || 'Could not delete flashcard.';
        setErrorMsg(msg);
        onToast(msg);
        return;
      }
      const newLen = Math.max(0, deck.length - 1);
      setCards((prev) => prev.filter((c) => c.id !== id));
      setReviewIdx(newLen > 0 ? safeIdx % newLen : 0);
      setFlipped(false);
      onToast('Flashcard deleted');
    } catch {
      const msg = 'Network error while deleting flashcard.';
      setErrorMsg(msg);
      onToast(msg);
    } finally {
      setDeletingCardId(null);
    }
  };

  const handleGenerateFlashcards = async () => {
    if (!selectedNote) {
      onToast('Select an unlocked note first.');
      return;
    }
    if (generatingCards) return;
    setGeneratingCards(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/ai/study', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ noteId: selectedNote.id, action: 'flashcards', ...(model ? { model } : {}) }),
      });
      const data = await readJsonSafe<{ cards?: Array<{ front: string; back: string }> }>(res);
      if (!res.ok) {
        const msg = data.error || 'Could not generate flashcards.';
        setErrorMsg(msg);
        onToast(msg);
        return;
      }
      const validCards = Array.isArray(data.cards)
        ? data.cards
            .filter(
              (c): c is { front: string; back: string } =>
                !!c &&
                typeof c === 'object' &&
                typeof c.front === 'string' &&
                typeof c.back === 'string' &&
                c.front.trim().length > 0 &&
                c.back.trim().length > 0
            )
            .map((c) => ({ front: c.front.trim(), back: c.back.trim() }))
        : [];
      if (validCards.length === 0) {
        const msg = 'AI returned no usable flashcards. Try again.';
        setErrorMsg(msg);
        onToast(msg);
        return;
      }
      const saveRes = await fetch('/api/flashcards', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ noteId: selectedNote.id, cards: validCards }),
      });
      const saved = await readJsonSafe<{ cards?: Flashcard[] }>(saveRes);
      if (!saveRes.ok || !Array.isArray(saved.cards)) {
        const msg = saved.error || 'Generated cards could not be saved.';
        setErrorMsg(msg);
        onToast(msg);
        return;
      }
      setCards((prev) => [...saved.cards!, ...prev]);
      onToast(`Created ${saved.cards.length} flashcard(s) from "${selectedNote.title || 'Untitled'}"`);
    } catch {
      const msg = 'Network error while generating flashcards.';
      setErrorMsg(msg);
      onToast(msg);
    } finally {
      setGeneratingCards(false);
    }
  };

  const handleGenerateQuiz = async () => {
    if (!selectedNote) {
      onToast('Select an unlocked note first.');
      return;
    }
    if (generatingQuiz) return;
    setGeneratingQuiz(true);
    setErrorMsg(null);
    setAnswers({});
    try {
      const res = await fetch('/api/ai/study', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ noteId: selectedNote.id, action: 'quiz', ...(model ? { model } : {}) }),
      });
      const data = await readJsonSafe<{ questions?: unknown }>(res);
      if (!res.ok) {
        const msg = data.error || 'Could not generate quiz.';
        setErrorMsg(msg);
        onToast(msg);
        setQuestions([]);
        return;
      }
      const valid = sanitizeQuestions(data.questions);
      if (valid.length === 0) {
        const msg = 'AI returned an unexpected quiz format. Try again.';
        setErrorMsg(msg);
        onToast(msg);
        setQuestions([]);
        return;
      }
      setQuestions(valid);
    } catch {
      const msg = 'Network error while generating quiz.';
      setErrorMsg(msg);
      onToast(msg);
    } finally {
      setGeneratingQuiz(false);
    }
  };

  const handleAskTutor = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedNote || tutorBusy) return;
    const q = tutorInput.trim() || 'Quiz me on the key idea from this note.';
    const history = tutorMessages.slice(-20).map((m) => ({ role: m.role, text: m.text }));
    setTutorMessages((prev) => [...prev, { role: 'user', text: q }]);
    setTutorInput('');
    setTutorBusy(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/ai/study', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'tutor',
          noteId: selectedNote.id,
          question: q,
          history,
          ...(model ? { model } : {}),
        }),
      });
      const data = await readJsonSafe<{ reply?: string }>(res);
      if (!res.ok || !data.reply) {
        const msg = data.error || 'Could not reach study tutor.';
        setErrorMsg(msg);
        setTutorMessages((prev) => [...prev, { role: 'tutor', text: msg }]);
      } else {
        setTutorMessages((prev) => [...prev, { role: 'tutor', text: data.reply! }]);
      }
    } catch {
      const msg = 'Network error while contacting the study tutor.';
      setErrorMsg(msg);
      setTutorMessages((prev) => [...prev, { role: 'tutor', text: msg }]);
    } finally {
      setTutorBusy(false);
    }
  };

  const handleGenerateAudio = async () => {
    if (!selectedNote) {
      onToast('Select an unlocked note first.');
      return;
    }
    if (generatingAudio) return;
    setGeneratingAudio(true);
    setErrorMsg(null);
    setAudioError(null);
    try {
      const res = await fetch('/api/ai/study', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ noteId: selectedNote.id, action: 'audio_overview', ...(model ? { model } : {}) }),
      });
      const data = await readJsonSafe<{ script?: string }>(res);
      if (!res.ok || !data.script) {
        const msg = data.error || 'Could not generate spoken overview.';
        setAudioError(msg);
        setErrorMsg(msg);
        onToast(msg);
        return;
      }
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
      setSpeaking(false);
      setAudioScript(data.script);
    } catch {
      const msg = 'Network error while generating audio overview.';
      setAudioError(msg);
      setErrorMsg(msg);
      onToast(msg);
    } finally {
      setGeneratingAudio(false);
    }
  };

  const speechSupported = () =>
    typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    typeof window.SpeechSynthesisUtterance !== 'undefined';

  const startSpeech = (rate: number) => {
    if (!speechSupported()) {
      onToast('Spoken playback is not supported in this browser.');
      return;
    }
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(audioScript);
    utter.rate = rate;
    utter.onend = () => setSpeaking(false);
    utter.onerror = () => setSpeaking(false);
    setSpeaking(true);
    window.speechSynthesis.speak(utter);
  };

  const toggleSpeak = () => {
    if (!speechSupported()) {
      onToast('Spoken playback is not supported in this browser.');
      return;
    }
    if (speaking) {
      window.speechSynthesis.cancel();
      setSpeaking(false);
      return;
    }
    if (!audioScript.trim()) return;
    startSpeech(speechRate);
  };

  const handleRateChange = (rate: number) => {
    setSpeechRate(rate);
    // Apply the new speed immediately by restarting the current utterance.
    if (speaking && audioScript.trim() && speechSupported()) {
      startSpeech(rate);
    }
  };

  const answeredCount = Object.keys(answers).length;
  const correctCount = questions.reduce(
    (sum, q, qi) => (answers[qi] === q.answerIndex ? sum + 1 : sum),
    0
  );
  const allAnswered = questions.length > 0 && answeredCount === questions.length;

  return (
    <div className="flex-1 overflow-y-auto p-6 bg-paper-50 dark:bg-ink-950">
      <div className="max-w-4xl mx-auto space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold flex items-center gap-2">
              <GraduationCap className="w-5 h-5 text-accent-600 dark:text-emerald-400" />
              <span>Study &amp; Review Mode</span>
            </h2>
            <p className="text-xs text-ink-500 dark:text-ink-400">
              Review flashcards with spaced repetition, take auto-generated quizzes, practice with a tutor, or listen hands-free.
            </p>
          </div>

          <div className="w-56">
            <CustomSelect
              value={selectedNote?.id || ''}
              onChange={(v) => setSelectedNoteId(v)}
              size="sm"
              fullWidth
              placeholder="Choose a note..."
              ariaLabel="Study source note"
              options={availableNotes.map((n) => ({
                value: n.id,
                label: n.title || 'Untitled',
              }))}
            />
          </div>
        </div>

        {errorMsg && (
          <div
            role="alert"
            className="px-3 py-2 r-control border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-xs text-red-700 dark:text-red-300 flex items-center justify-between gap-3"
          >
            <span>{errorMsg}</span>
            <button
              type="button"
              onClick={() => setErrorMsg(null)}
              className="text-[11px] underline shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        <div className="flex flex-wrap gap-1.5 border-b border-paper-200 dark:border-ink-800 pb-2">
          {([
            ['flashcards', `Flashcards (${cards.length})`, Layers],
            ['quiz', 'Auto Quiz', HelpCircle],
            ['tutor', 'Study Tutor', BookOpen],
            ['audio', 'Audio Overview', Headphones],
          ] as const).map(([key, label, Icon]) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              aria-pressed={tab === key}
              className={`px-3 py-1.5 r-control text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
                tab === key
                  ? 'bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950'
                  : 'text-ink-600 dark:text-ink-400 hover:bg-paper-200/70 dark:hover:bg-ink-800'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{label}</span>
            </button>
          ))}
        </div>

        {tab === 'flashcards' && (
          <div className="space-y-5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-ink-500">
                  {dueCards.length} due for review &middot; {scopedCards.length} card{scopedCards.length === 1 ? '' : 's'} in view &middot; {cards.length} total
                </span>
                <label className="inline-flex items-center gap-1.5 text-[11px] text-ink-600 dark:text-ink-400 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={noteOnly}
                    onChange={(e) => setNoteOnly(e.target.checked)}
                    className="accent-[#2F5D50]"
                  />
                  <span>This note only</span>
                </label>
              </div>
              <div className="flex items-center gap-2">
                {reviewMode === 'all' ? (
                  <button
                    type="button"
                    onClick={() => setReviewMode('due')}
                    className="h-8 px-3 r-control border border-paper-300 dark:border-ink-700 text-[11px] font-medium hover:bg-paper-100 dark:hover:bg-ink-800"
                  >
                    Review due only
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setReviewMode('all')}
                    disabled={scopedCards.length === 0}
                    className="h-8 px-3 r-control border border-paper-300 dark:border-ink-700 text-[11px] font-medium hover:bg-paper-100 dark:hover:bg-ink-800 disabled:opacity-50"
                  >
                    Review all cards
                  </button>
                )}
                <button
                  type="button"
                  disabled={generatingCards || !selectedNote}
                  onClick={handleGenerateFlashcards}
                  className="h-8 px-3 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
                >
                  {generatingCards ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                  <span>Generate Cards from Note</span>
                </button>
              </div>
            </div>

            {loadingCards ? (
              <div className="p-8 text-center text-ink-400">Loading flashcards...</div>
            ) : cardsError && cards.length === 0 ? (
              <div className="p-8 r-panel border border-red-200 dark:border-red-900 text-center text-red-600 dark:text-red-400 space-y-3">
                <div>{cardsError}</div>
                <button
                  type="button"
                  onClick={() => void loadCards()}
                  className="h-7 px-3 r-control border border-paper-300 dark:border-ink-700 text-ink-700 dark:text-paper-200 font-medium"
                >
                  Retry
                </button>
              </div>
            ) : currentCard ? (
              <div className="p-6 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 shadow-sm space-y-4">
                <div className="flex items-center justify-between text-[11px] text-ink-400">
                  <span>
                    Card {safeIdx + 1} of {deck.length}
                    {reviewMode === 'all' ? ' · reviewing all cards' : ' · due today'}
                  </span>
                  <button
                    type="button"
                    disabled={deletingCardId === currentCard.id}
                    onClick={() => setPendingDeleteCard(currentCard)}
                    className="p-1 r-control hover:text-red-600 disabled:opacity-50"
                    aria-label="Delete flashcard"
                  >
                    {deletingCardId === currentCard.id ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Trash2 className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>

                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => setFlipped((f) => !f)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setFlipped((f) => !f);
                    }
                  }}
                  className="min-h-[120px] flex flex-col items-center justify-center text-center cursor-pointer px-4 py-6 r-control bg-paper-50 dark:bg-ink-950 border border-paper-200 dark:border-ink-800"
                >
                  <div className="text-[10px] uppercase tracking-wider text-ink-400 mb-2">
                    {flipped ? 'Answer' : 'Prompt (click to flip)'}
                  </div>
                  <div className="text-sm font-medium leading-relaxed text-ink-900 dark:text-paper-50">
                    {flipped ? currentCard.back : currentCard.front}
                  </div>
                </div>

                {flipped ? (
                  <div className="flex items-center justify-center gap-2">
                    <button
                      type="button"
                      disabled={ratingCardId === currentCard.id}
                      onClick={() => void handleRateCard(currentCard, 'again')}
                      className="h-8 px-3 r-control border border-red-300 dark:border-red-900 text-red-600 dark:text-red-400 font-medium disabled:opacity-50"
                    >
                      Again (1d)
                    </button>
                    <button
                      type="button"
                      disabled={ratingCardId === currentCard.id}
                      onClick={() => void handleRateCard(currentCard, 'good')}
                      className="h-8 px-3 r-control border border-paper-300 dark:border-ink-700 font-medium hover:bg-paper-100 dark:hover:bg-ink-800 disabled:opacity-50"
                    >
                      Good
                    </button>
                    <button
                      type="button"
                      disabled={ratingCardId === currentCard.id}
                      onClick={() => void handleRateCard(currentCard, 'easy')}
                      className="h-8 px-3 r-control bg-accent-600 text-paper-50 font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
                    >
                      {ratingCardId === currentCard.id && <Loader2 className="w-3 h-3 animate-spin" />}
                      Easy
                    </button>
                  </div>
                ) : (
                  <div className="flex justify-center">
                    <button
                      type="button"
                      onClick={() => setFlipped(true)}
                      className="h-8 px-4 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 font-medium"
                    >
                      Show Answer
                    </button>
                  </div>
                )}
              </div>
            ) : noDueCards ? (
              <div className="p-6 r-panel border border-dashed border-paper-300 dark:border-ink-700 text-center text-ink-500 space-y-3">
                <div className="text-sm font-medium text-ink-700 dark:text-paper-200">No cards due</div>
                <div>
                  You&apos;re all caught up. You have {scopedCards.length} card{scopedCards.length === 1 ? '' : 's'} scheduled for later.
                </div>
                <button
                  type="button"
                  onClick={() => setReviewMode('all')}
                  className="h-8 px-3.5 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 font-medium"
                >
                  Review all cards
                </button>
              </div>
            ) : (
              <div className="p-6 r-panel border border-dashed border-paper-300 dark:border-ink-700 text-center text-ink-500">
                {noteOnly
                  ? 'No flashcards for this note yet. Generate cards from this note above, or turn off "This note only".'
                  : (
                    <>
                      No flashcards yet. Generate cards from any note above, add one below, or press <kbd className="font-mono px-1 bg-paper-200 dark:bg-ink-800 r-tag">Ctrl/Cmd+Shift+F</kbd> on a bullet line in the editor.
                    </>
                  )}
              </div>
            )}

            <form
              onSubmit={handleAddCard}
              className="p-4 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 grid grid-cols-1 sm:grid-cols-2 gap-2.5"
            >
              <input
                type="text"
                required
                value={frontInput}
                onChange={(e) => setFrontInput(e.target.value)}
                placeholder="Front (question or term)"
                aria-label="Flashcard front"
                disabled={savingCard}
                className="h-8 px-2.5 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none disabled:opacity-60"
              />
              <div className="flex gap-2">
                <input
                  type="text"
                  required
                  value={backInput}
                  onChange={(e) => setBackInput(e.target.value)}
                  placeholder="Back (answer)"
                  aria-label="Flashcard back"
                  disabled={savingCard}
                  className="flex-1 h-8 px-2.5 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none disabled:opacity-60"
                />
                <button
                  type="submit"
                  disabled={savingCard}
                  className="h-8 px-3 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 font-medium inline-flex items-center gap-1 shrink-0 disabled:opacity-50"
                >
                  {savingCard ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
                  <span>Add</span>
                </button>
              </div>
            </form>
          </div>
        )}

        {tab === 'quiz' && (
          <div className="space-y-4 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="text-ink-500">
                Test your understanding of &ldquo;{selectedNote?.title || 'selected note'}&rdquo;.
              </span>
              <button
                type="button"
                disabled={generatingQuiz || !selectedNote}
                onClick={handleGenerateQuiz}
                className="h-8 px-3 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                {generatingQuiz ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                <span>Generate Quiz</span>
              </button>
            </div>

            {questions.length === 0 ? (
              <div className="p-8 r-panel border border-dashed border-paper-300 dark:border-ink-700 text-center text-ink-500">
                {generatingQuiz
                  ? 'Building your quiz...'
                  : 'Click "Generate Quiz" to build a multiple-choice quiz from your note.'}
              </div>
            ) : (
              <div className="space-y-3">
                {allAnswered && (
                  <div
                    role="status"
                    className="p-3 r-control border border-accent-600/40 bg-accent-50 dark:bg-accent-900/30 text-accent-700 dark:text-emerald-300 font-medium flex items-center justify-between gap-2"
                  >
                    <span>
                      Correct: {correctCount}/{questions.length}
                    </span>
                    <button
                      type="button"
                      onClick={() => setAnswers({})}
                      className="text-[11px] underline"
                    >
                      Retake
                    </button>
                  </div>
                )}
                {questions.map((q, qi) => {
                  const chosen = answers[qi];
                  return (
                    <div
                      key={qi}
                      className="p-4 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 space-y-2.5"
                    >
                      <div className="font-semibold text-sm">
                        {qi + 1}. {q.question}
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {q.options.map((opt, oi) => {
                          const isPicked = chosen === oi;
                          const isCorrect = oi === q.answerIndex;
                          let cls =
                            'border-paper-200 dark:border-ink-800 hover:bg-paper-50 dark:hover:bg-ink-800';
                          if (chosen !== undefined) {
                            if (isCorrect)
                              cls =
                                'border-accent-600 bg-accent-50 dark:bg-accent-900/40 text-accent-700 dark:text-emerald-300';
                            else if (isPicked)
                              cls = 'border-red-400 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300';
                          }
                          return (
                            <button
                              key={oi}
                              type="button"
                              disabled={chosen !== undefined}
                              onClick={() => setAnswers((prev) => ({ ...prev, [qi]: oi }))}
                              className={`p-2.5 r-control border text-left transition-colors ${cls} disabled:cursor-default`}
                            >
                              {opt}
                            </button>
                          );
                        })}
                      </div>
                      {chosen !== undefined && q.explanation && (
                        <div className="p-2.5 r-control bg-paper-50 dark:bg-ink-950 text-[11px] text-ink-600 dark:text-paper-300 flex items-start gap-1.5">
                          <CheckCircle2 className="w-3.5 h-3.5 text-accent-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                          <span>{q.explanation}</span>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {tab === 'tutor' && (
          <div className="r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 flex flex-col h-[460px] text-xs">
            <div className="flex-1 overflow-y-auto p-4 space-y-3">
              {tutorMessages.length === 0 ? (
                <div className="p-4 r-control bg-paper-50 dark:bg-ink-950 text-ink-500">
                  Ask your Study Tutor to explain a concept, walk you through a problem, or quiz you step-by-step on &ldquo;{selectedNote?.title || 'your note'}&rdquo;.
                </div>
              ) : (
                tutorMessages.map((m, i) => (
                  <div
                    key={i}
                    className={`p-3 r-panel whitespace-pre-wrap leading-relaxed ${
                      m.role === 'user'
                        ? 'ml-10 bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950'
                        : 'mr-10 bg-paper-50 dark:bg-ink-950 border border-paper-200 dark:border-ink-800'
                    }`}
                  >
                    {m.text}
                  </div>
                ))
              )}
              {tutorBusy && (
                <div className="mr-10 p-3 r-panel bg-paper-50 dark:bg-ink-950 border border-paper-200 dark:border-ink-800 inline-flex items-center gap-1.5 text-ink-500">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Tutor is thinking...</span>
                </div>
              )}
              <div ref={tutorEndRef} />
            </div>
            <form
              onSubmit={handleAskTutor}
              className="p-3 border-t border-paper-200 dark:border-ink-800 flex gap-2"
            >
              <input
                type="text"
                value={tutorInput}
                onChange={(e) => setTutorInput(e.target.value)}
                placeholder="Ask your tutor or type your answer..."
                aria-label="Ask study tutor"
                disabled={tutorBusy}
                className="flex-1 h-8 px-3 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none disabled:opacity-60"
              />
              <button
                type="submit"
                disabled={tutorBusy || !selectedNote}
                className="h-8 px-3 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                {tutorBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                <span>Send</span>
              </button>
            </form>
          </div>
        )}

        {tab === 'audio' && (
          <div className="p-5 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="font-semibold text-sm">Spoken Audio Overview</div>
                <div className="text-[11px] text-ink-500">
                  Generate a conversational spoken recap and listen hands-free.
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={generatingAudio || !selectedNote}
                  onClick={handleGenerateAudio}
                  className="h-8 px-3 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
                >
                  {generatingAudio ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                  <span>{generatingAudio ? 'Generating...' : audioScript ? 'Regenerate Overview' : 'Generate Overview'}</span>
                </button>
              </div>
            </div>

            {audioError && (
              <div
                role="alert"
                className="p-3 r-control border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300"
              >
                {audioError}
              </div>
            )}

            {generatingAudio && !audioScript ? (
              <div className="p-6 r-control border border-dashed border-paper-300 dark:border-ink-700 text-center text-ink-500">
                Building your audio overview...
              </div>
            ) : audioScript ? (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={toggleSpeak}
                    className="h-8 px-3.5 r-control bg-accent-600 text-paper-50 font-medium inline-flex items-center gap-1.5"
                  >
                    {speaking ? <Square className="w-3.5 h-3.5 fill-current" /> : <Play className="w-3.5 h-3.5 fill-current" />}
                    <span>{speaking ? 'Stop Listening' : 'Listen Now'}</span>
                  </button>
                  <div
                    className="inline-flex items-center gap-1 bg-paper-100 dark:bg-ink-800 p-0.5 r-control"
                    role="group"
                    aria-label="Playback speed"
                  >
                    {[0.9, 1, 1.25, 1.5].map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => handleRateChange(r)}
                        aria-pressed={speechRate === r}
                        aria-label={`Playback speed ${r}x`}
                        className={`px-2 py-1 r-tag text-[11px] tabular-nums ${
                          speechRate === r
                            ? 'bg-white dark:bg-ink-900 font-semibold shadow-sm'
                            : 'text-ink-500'
                        }`}
                      >
                        {r}x
                      </button>
                    ))}
                  </div>
                  {speaking && (
                    <span className="text-[11px] text-ink-500">Playing at {speechRate}x</span>
                  )}
                </div>
                <div className="p-4 r-control bg-paper-50 dark:bg-ink-950 border border-paper-200 dark:border-ink-800 leading-relaxed whitespace-pre-wrap text-ink-700 dark:text-paper-200">
                  {audioScript}
                </div>
              </div>
            ) : (
              <div className="p-6 r-control border border-dashed border-paper-300 dark:border-ink-700 text-center text-ink-500">
                Click &ldquo;Generate Overview&rdquo; to create a hands-free spoken briefing for &ldquo;{selectedNote?.title || 'this note'}&rdquo;.
              </div>
            )}
          </div>
        )}
      </div>

      <ConfirmDialog
        open={Boolean(pendingDeleteCard)}
        title="Delete this flashcard?"
        description={
          pendingDeleteCard
            ? `"${(pendingDeleteCard.front || 'Untitled card').slice(0, 120)}" will be permanently deleted.`
            : 'This flashcard will be permanently deleted.'
        }
        confirmLabel="Delete Flashcard"
        danger
        onConfirm={() => (pendingDeleteCard ? handleDeleteCard(pendingDeleteCard.id) : Promise.resolve())}
        onCancel={() => setPendingDeleteCard(null)}
      />
    </div>
  );
}
