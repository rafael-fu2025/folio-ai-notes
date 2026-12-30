'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  ArrowRight,
  BookOpen,
  Brain,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  GraduationCap,
  Headphones,
  HelpCircle,
  Keyboard,
  Layers,
  Lightbulb,
  Loader2,
  MessageCircle,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Send,
  SkipBack,
  Sparkles,
  Trash2,
  Trophy,
  Volume2,
  X,
  XCircle,
} from 'lucide-react';
import { Flashcard, Note } from '@/lib/types';
import { CustomSelect } from '@/components/ui/CustomSelect';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { useMediaQuery } from '@/lib/useMediaQuery';
import {
  pathnameForStudyTab,
  studyTabFromPathname,
  type StudyTab,
} from '@/lib/workspaceRoutes';
import {
  buildReviewForecast,
  dueCardCount,
  estimateReviewMinutes,
  formatDurationSeconds,
  formatIntervalDays,
  isCardDue,
  previewNextInterval,
  segmentIndexAtOffset,
  splitScriptSegments,
  type StudyRating,
} from '@/lib/study';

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

interface TutorMessage {
  role: 'user' | 'tutor';
  text: string;
}

const STUDY_STATS_KEY = 'folio-study-stats-v1';
const QUIZ_COUNTS = [4, 6, 8] as const;
const SPEEDS = [0.75, 1, 1.25, 1.5, 2] as const;
const EMPTY_BREAKDOWN = { again: 0, good: 0, easy: 0 };

function todayKey(date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate()
  ).padStart(2, '0')}`;
}

function yesterdayKey(): string {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  return todayKey(d);
}

interface LocalStudyStats {
  lastDate: string;
  streak: number;
  reviewedToday: number;
}

function loadLocalStudyStats(): LocalStudyStats {
  if (typeof window === 'undefined') return { lastDate: '', streak: 0, reviewedToday: 0 };
  try {
    const raw = window.localStorage.getItem(STUDY_STATS_KEY);
    if (!raw) return { lastDate: '', streak: 0, reviewedToday: 0 };
    const parsed = JSON.parse(raw) as Partial<LocalStudyStats>;
    const lastDate = typeof parsed.lastDate === 'string' ? parsed.lastDate : '';
    const streak = typeof parsed.streak === 'number' && Number.isFinite(parsed.streak) ? parsed.streak : 0;
    const reviewedToday =
      typeof parsed.reviewedToday === 'number' && Number.isFinite(parsed.reviewedToday)
        ? parsed.reviewedToday
        : 0;
    if (lastDate === todayKey()) return { lastDate, streak, reviewedToday };
    if (lastDate === yesterdayKey()) return { lastDate, streak, reviewedToday: 0 };
    return { lastDate: '', streak: 0, reviewedToday: 0 };
  } catch {
    return { lastDate: '', streak: 0, reviewedToday: 0 };
  }
}

function bumpLocalStudyStats(): LocalStudyStats {
  const current = loadLocalStudyStats();
  const today = todayKey();
  let next: LocalStudyStats;
  if (current.lastDate === today) {
    next = { ...current, reviewedToday: current.reviewedToday + 1 };
  } else if (current.lastDate === yesterdayKey()) {
    next = { lastDate: today, streak: current.streak + 1, reviewedToday: 1 };
  } else {
    next = { lastDate: today, streak: 1, reviewedToday: 1 };
  }
  try {
    window.localStorage.setItem(STUDY_STATS_KEY, JSON.stringify(next));
  } catch {
    // ignore storage failures (private mode, quota)
  }
  return next;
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

function formatNextDue(ts: number): string {
  const diff = Math.max(0, ts - Date.now());
  const hours = Math.round(diff / 3_600_000);
  if (hours < 1) return 'in under an hour';
  if (hours < 24) return `in ${hours}h`;
  const days = Math.round(hours / 24);
  if (days === 1) return 'tomorrow';
  return `in ${days} days`;
}

function ProgressRing({
  value,
  size = 96,
  stroke = 8,
  children,
}: {
  value: number;
  size?: number;
  stroke?: number;
  children?: ReactNode;
}) {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const dash = circumference * clamped;
  return (
    <div className="relative inline-flex items-center justify-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90 text-accent-600 dark:text-emerald-400" aria-hidden="true">
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeOpacity={0.14}
          strokeWidth={stroke}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={`${dash} ${circumference - dash}`}
          className="transition-all duration-700"
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">{children}</div>
    </div>
  );
}

function KeyCap({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-flex h-4 min-w-4 items-center justify-center rounded border border-paper-300 dark:border-ink-700 bg-paper-50 dark:bg-ink-950 px-1 font-mono text-[9px] leading-none text-ink-500 dark:text-ink-400">
      {children}
    </kbd>
  );
}

function SkeletonLine({ className = '' }: { className?: string }) {
  return <div className={`animate-pulse rounded bg-paper-200/80 dark:bg-ink-800 ${className}`} />;
}

const WAVE_HEIGHTS = Array.from({ length: 37 }, (_, i) => {
  const center = 18;
  const dist = Math.abs(i - center) / center;
  const envelope = 1 - 0.62 * dist * dist;
  return Math.round(6 + envelope * (14 + 10 * Math.abs(Math.cos(dist * Math.PI * 2.2))));
});

export function StudyView({ notes, activeNoteId, model, onToast }: Props) {
  /** Below the Tailwind `md` breakpoint: compact mobile study layout. */
  const isMobile = useMediaQuery('(max-width: 767px)');
  const [tab, setTabState] = useState<StudyTab>(() =>
    typeof window !== 'undefined' ? studyTabFromPathname(window.location.pathname) : 'flashcards'
  );
  const setTab = useCallback((next: StudyTab) => {
    setTabState(next);
    if (typeof window !== 'undefined') {
      const nextPath = pathnameForStudyTab(next);
      if (window.location.pathname !== nextPath) {
        try {
          window.history.pushState({ view: 'study', studyTab: next }, '', nextPath);
        } catch {
          // ignore history errors
        }
      }
    }
  }, []);

  useEffect(() => {
    const onPopState = () => {
      setTabState(studyTabFromPathname(window.location.pathname));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);
  const [selectedNoteId, setSelectedNoteId] = useState<string>(
    activeNoteId || notes.find((n) => !n.archived && !n.isPrivate)?.id || ''
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [, setLocalStats] = useState<LocalStudyStats>({
    lastDate: '',
    streak: 0,
    reviewedToday: 0,
  });
  const [nowTick, setNowTick] = useState(() => Date.now());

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
  const [showAddForm, setShowAddForm] = useState(false);
  const [ratingCardId, setRatingCardId] = useState<string | null>(null);
  const [ratingChoice, setRatingChoice] = useState<StudyRating | null>(null);
  const [deletingCardId, setDeletingCardId] = useState<string | null>(null);
  const [pendingDeleteCard, setPendingDeleteCard] = useState<Flashcard | null>(null);
  const [generatingCards, setGeneratingCards] = useState(false);
  const [reviewedCount, setReviewedCount] = useState(0);
  const [breakdown, setBreakdown] = useState({ ...EMPTY_BREAKDOWN });

  // Quiz state
  const [questions, setQuestions] = useState<QuizQuestion[]>([]);
  const [answers, setAnswers] = useState<Record<number, number>>({});
  const [quizIndex, setQuizIndex] = useState(0);
  const [quizCount, setQuizCount] = useState<number>(4);
  const [generatingQuiz, setGeneratingQuiz] = useState(false);

  // Tutor state
  const [tutorInput, setTutorInput] = useState('');
  const [tutorMessages, setTutorMessages] = useState<TutorMessage[]>([]);
  const [tutorBusy, setTutorBusy] = useState(false);
  const [tutorError, setTutorError] = useState<string | null>(null);
  const tutorScrollRef = useRef<HTMLDivElement | null>(null);
  const tutorInputRef = useRef<HTMLTextAreaElement | null>(null);

  // Audio Overview state
  const [audioScript, setAudioScript] = useState('');
  const [generatingAudio, setGeneratingAudio] = useState(false);
  const [audioStage, setAudioStage] = useState<'script' | 'voice' | null>(null);
  const [speaking, setSpeaking] = useState(false);
  const [paused, setPaused] = useState(false);
  const [speechRate, setSpeechRate] = useState(1);
  const [audioError, setAudioError] = useState<string | null>(null);
  const [audioProgress, setAudioProgress] = useState(0);
  const [activeSegment, setActiveSegment] = useState(0);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [audioSource, setAudioSource] = useState<'gemini' | null>(null);
  const [audioDuration, setAudioDuration] = useState(0);
  const [loadingSavedAudio, setLoadingSavedAudio] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlRef = useRef<string | null>(null);
  const transcriptRef = useRef<HTMLDivElement | null>(null);
  const waveBarsRef = useRef<Array<HTMLSpanElement | null>>([]);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const sourceNodeRef = useRef<{
    element: HTMLAudioElement;
    source: MediaElementAudioSourceNode;
  } | null>(null);
  const waveRafRef = useRef<number | null>(null);

  const noteEpochRef = useRef(0);
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const availableNotes = useMemo(
    () => notes.filter((n) => !n.archived && !n.isPrivate),
    [notes]
  );

  const selectedNote = useMemo(
    () => availableNotes.find((n) => n.id === selectedNoteId) || availableNotes[0] || null,
    [availableNotes, selectedNoteId]
  );
  const selectedNoteKey = selectedNote?.id || '';

  useEffect(() => {
    setLocalStats(loadLocalStudyStats());
  }, []);

  useEffect(() => {
    const id = window.setInterval(() => setNowTick(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);

  const loadCards = useCallback(async () => {
    setLoadingCards(true);
    setCardsError(null);
    try {
      const res = await fetch('/api/flashcards?limit=500', { cache: 'no-store' });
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
  }, [loadCards]);

  // Refresh when returning to the tab so cards added from the editor/chat appear.
  useEffect(() => {
    const onFocus = () => {
      if (document.visibilityState === 'visible') void loadCards();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [loadCards]);

  // Keep the selection valid if notes change.
  useEffect(() => {
    if (availableNotes.length === 0) return;
    if (!availableNotes.some((n) => n.id === selectedNoteId)) {
      const preferred =
        activeNoteId && availableNotes.some((n) => n.id === activeNoteId)
          ? activeNoteId
          : availableNotes[0].id;
      setSelectedNoteId(preferred);
    }
  }, [availableNotes, activeNoteId, selectedNoteId]);

  const scopedCards = useMemo(() => {
    if (noteOnly && selectedNote) {
      return cards.filter((c) => c.noteId === selectedNote.id);
    }
    return cards;
  }, [cards, noteOnly, selectedNote]);

  const dueCards = useMemo(
    () => scopedCards.filter((c) => isCardDue(c, nowTick)),
    [scopedCards, nowTick]
  );
  const deck = reviewMode === 'all' ? scopedCards : dueCards;
  const safeIdx = deck.length > 0 ? Math.min(reviewIdx, deck.length - 1) : 0;
  const currentCard = deck[safeIdx] || null;
  const noDueCards = reviewMode === 'due' && dueCards.length === 0 && scopedCards.length > 0;
  const sessionComplete =
    reviewedCount > 0 &&
    ((reviewMode === 'all' && deck.length > 0 && reviewIdx >= deck.length) ||
      (reviewMode === 'due' && dueCards.length === 0 && scopedCards.length > 0));
  const totalDue = dueCardCount(cards, nowTick);
  const forecast = useMemo(() => buildReviewForecast(cards, 7, nowTick), [cards, nowTick]);
  const nextDueAt = useMemo(() => {
    if (scopedCards.length === 0) return null;
    let min = Infinity;
    for (const card of scopedCards) {
      if (card.nextReviewAt < min) min = card.nextReviewAt;
    }
    return Number.isFinite(min) ? min : null;
  }, [scopedCards]);

  const audioSegments = useMemo(() => splitScriptSegments(audioScript), [audioScript]);
  const audioWordCount = useMemo(
    () => (audioScript.trim() ? audioScript.trim().split(/\s+/).length : 0),
    [audioScript]
  );
  const estimatedSeconds = useMemo(
    () => Math.max(10, Math.round(audioWordCount / 2.5)) / speechRate,
    [audioWordCount, speechRate]
  );
  const audioElapsedSeconds =
    audioUrl && audioDuration > 0 ? audioDuration * audioProgress : estimatedSeconds * audioProgress;
  const audioDisplayDuration = audioUrl && audioDuration > 0 ? audioDuration : estimatedSeconds;

  const quizQuestion = questions[quizIndex] || null;
  const quizAnswered = quizQuestion ? answers[quizIndex] !== undefined : false;
  const quizAllAnswered =
    questions.length > 0 && questions.every((_, i) => answers[i] !== undefined);
  const quizShowResults = questions.length > 0 && quizIndex >= questions.length && quizAllAnswered;
  const correctCount = questions.reduce(
    (sum, q, qi) => (answers[qi] === q.answerIndex ? sum + 1 : sum),
    0
  );

  // ---------- Audio helpers ----------
  const setAudioObjectUrl = (url: string | null) => {
    if (audioUrlRef.current && audioUrlRef.current !== url) {
      URL.revokeObjectURL(audioUrlRef.current);
    }
    audioUrlRef.current = url;
    setAudioUrl(url);
  };

  const stopSpeech = (reset = false) => {
    setSpeaking(false);
    setPaused(false);
    if (reset) {
      setAudioProgress(0);
      setActiveSegment(0);
    }
  };

  const resetAudioPlayback = () => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
    }
    stopSpeech(true);
    setAudioObjectUrl(null);
    setAudioSource(null);
    setAudioDuration(0);
  };

  const setupAnalyser = useCallback((): AnalyserNode | null => {
    if (audioSource !== 'gemini' || !audioUrl || !audioRef.current) return null;
    try {
      let ctx = audioCtxRef.current;
      if (!ctx) {
        const Ctor =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctor) return null;
        ctx = new Ctor();
        audioCtxRef.current = ctx;
      }
      if (sourceNodeRef.current && sourceNodeRef.current.element !== audioRef.current) {
        try {
          sourceNodeRef.current.source.disconnect();
        } catch {
          // ignore
        }
        sourceNodeRef.current = null;
        analyserRef.current = null;
      }
      if (!sourceNodeRef.current) {
        const source = ctx.createMediaElementSource(audioRef.current);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 128;
        analyser.smoothingTimeConstant = 0.82;
        source.connect(analyser);
        analyser.connect(ctx.destination);
        sourceNodeRef.current = { element: audioRef.current, source };
        analyserRef.current = analyser;
      }
      if (ctx.state === 'suspended') void ctx.resume();
      return analyserRef.current;
    } catch {
      return null;
    }
  }, [audioSource, audioUrl]);

  const audioLoading = loadingSavedAudio || (generatingAudio && audioStage === 'voice');
  const audioReady = Boolean(audioUrl && audioSource === 'gemini' && !audioLoading);

  const toggleSpeech = () => {
    if (!audioReady || !audioUrl || !audioRef.current) return;
    const el = audioRef.current;
    if (speaking) {
      el.pause();
      setSpeaking(false);
      setPaused(true);
    } else {
      if (el.ended || audioProgress >= 0.999) {
        el.currentTime = 0;
        setAudioProgress(0);
        setActiveSegment(0);
      }
      setupAnalyser();
      void el.play().catch(() => {
        setSpeaking(false);
        setPaused(false);
      });
    }
  };

  const handleRateChange = (rate: number) => {
    setSpeechRate(rate);
    if (audioUrl && audioRef.current) {
      audioRef.current.playbackRate = rate;
    }
  };

  const jumpToSegment = (index: number) => {
    const segment = audioSegments[index];
    if (!segment || !audioReady || !audioUrl || !audioRef.current) return;
    setActiveSegment(index);
    setAudioProgress(segment.start / Math.max(1, audioScript.length));
    const el = audioRef.current;
    const duration =
      Number.isFinite(el.duration) && el.duration > 0 ? el.duration : audioDuration;
    if (duration > 0) {
      el.currentTime = (segment.start / Math.max(1, audioScript.length)) * duration;
    }
    setupAnalyser();
    void el.play().catch(() => {});
  };

  // ---------- Flashcard handlers ----------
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
        const created = data.cards.map((c) => ({
          ...c,
          ...(selectedNote && !c.noteTitle
            ? { noteTitle: selectedNote.title || 'Untitled' }
            : {}),
        }));
        setCards((prev) => [...created, ...prev]);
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

  const handleRateCard = async (card: Flashcard, rating: StudyRating) => {
    if (ratingCardId) return;
    setRatingCardId(card.id);
    setRatingChoice(rating);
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
      setReviewedCount((n) => n + 1);
      setBreakdown((prev) => ({ ...prev, [rating]: prev[rating] + 1 }));
      setLocalStats(bumpLocalStudyStats());
      if (reviewMode === 'all') {
        setReviewIdx(safeIdx + 1);
      } else {
        // The rated card leaves the due deck; keep the next card in view.
        setReviewIdx((prev) => Math.max(0, Math.min(prev, dueCards.length - 2)));
      }
      onToast(
        rating === 'again'
          ? 'Scheduled for review again tomorrow'
          : `Next review in ${formatIntervalDays(nextInterval)}`
      );
    } catch {
      const msg = 'Network error while saving your review. Please try again.';
      setErrorMsg(msg);
      onToast(msg);
    } finally {
      setRatingCardId(null);
      setRatingChoice(null);
    }
  };

  const goCard = (delta: number) => {
    if (reviewMode !== 'all' || deck.length === 0) return;
    setFlipped(false);
    setReviewIdx((prev) => {
      const next = prev + delta;
      if (next < 0) return 0;
      if (next >= deck.length) return deck.length - 1;
      return next;
    });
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
      setCards((prev) => prev.filter((c) => c.id !== id));
      setReviewIdx(0);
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
    const epoch = noteEpochRef.current;
    setGeneratingCards(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/ai/study', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          noteId: selectedNote.id,
          action: 'flashcards',
          ...(model ? { model } : {}),
        }),
      });
      const data = await readJsonSafe<{ cards?: Array<{ front: string; back: string }> }>(res);
      if (noteEpochRef.current !== epoch) return;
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
      if (noteEpochRef.current !== epoch) return;
      if (!saveRes.ok || !Array.isArray(saved.cards)) {
        const msg = saved.error || 'Generated cards could not be saved.';
        setErrorMsg(msg);
        onToast(msg);
        return;
      }
      const withTitles = saved.cards.map((c) => ({
        ...c,
        ...(c.noteTitle ? {} : { noteTitle: selectedNote.title || 'Untitled' }),
      }));
      setCards((prev) => [...withTitles, ...prev]);
      onToast(
        `Created ${withTitles.length} flashcard${withTitles.length === 1 ? '' : 's'} from "${
          selectedNote.title || 'Untitled'
        }"`
      );
    } catch {
      if (noteEpochRef.current !== epoch) return;
      const msg = 'Network error while generating flashcards.';
      setErrorMsg(msg);
      onToast(msg);
    } finally {
      if (noteEpochRef.current === epoch) setGeneratingCards(false);
    }
  };

  const resetReviewSession = () => {
    setReviewedCount(0);
    setBreakdown({ ...EMPTY_BREAKDOWN });
    setReviewIdx(0);
    setFlipped(false);
  };

  // ---------- Quiz handlers ----------
  const handleGenerateQuiz = async () => {
    if (!selectedNote) {
      onToast('Select an unlocked note first.');
      return;
    }
    if (generatingQuiz) return;
    const epoch = noteEpochRef.current;
    setGeneratingQuiz(true);
    setErrorMsg(null);
    setAnswers({});
    setQuizIndex(0);
    try {
      const res = await fetch('/api/ai/study', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          noteId: selectedNote.id,
          action: 'quiz',
          count: quizCount,
          ...(model ? { model } : {}),
        }),
      });
      const data = await readJsonSafe<{ questions?: unknown }>(res);
      if (noteEpochRef.current !== epoch) return;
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
      if (noteEpochRef.current !== epoch) return;
      const msg = 'Network error while generating quiz.';
      setErrorMsg(msg);
      onToast(msg);
    } finally {
      if (noteEpochRef.current === epoch) setGeneratingQuiz(false);
    }
  };

  const selectQuizAnswer = (optionIdx: number) => {
    if (quizAnswered || !quizQuestion) return;
    setAnswers((prev) => ({ ...prev, [quizIndex]: optionIdx }));
  };

  const nextQuizQuestion = () => {
    if (!quizQuestion) return;
    if (quizIndex >= questions.length - 1) {
      setQuizIndex(questions.length);
    } else {
      setQuizIndex((i) => i + 1);
    }
  };

  const retakeMissedQuiz = () => {
    const missed = questions.filter((q, i) => answers[i] !== q.answerIndex);
    if (missed.length === 0) {
      onToast('You got every question right!');
      return;
    }
    setQuestions(missed);
    setAnswers({});
    setQuizIndex(0);
  };

  const askTutorAbout = (questionText: string) => {
    setTab('tutor');
    setTutorInput(questionText);
    requestAnimationFrame(() => tutorInputRef.current?.focus());
  };

  // ---------- Tutor handlers ----------
  const sendTutorQuestion = async (raw?: string) => {
    if (!selectedNote || tutorBusy) return;
    const text = (raw ?? tutorInput).trim() || 'Quiz me on the key idea from this note.';
    const epoch = noteEpochRef.current;
    const history = tutorMessages.slice(-20).map((m) => ({ role: m.role, text: m.text }));
    setTutorMessages((prev) => [...prev, { role: 'user', text }]);
    setTutorInput('');
    setTutorError(null);
    setErrorMsg(null);
    setTutorBusy(true);
    try {
      const res = await fetch('/api/ai/study', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'tutor',
          noteId: selectedNote.id,
          question: text,
          history,
          ...(model ? { model } : {}),
        }),
      });
      const data = await readJsonSafe<{ reply?: string }>(res);
      if (noteEpochRef.current !== epoch) return;
      if (!res.ok || !data.reply) {
        const msg = data.error || 'Could not reach study tutor.';
        setTutorError(msg);
        onToast(msg);
      } else {
        setTutorMessages((prev) => [...prev, { role: 'tutor', text: data.reply! }]);
      }
    } catch {
      if (noteEpochRef.current !== epoch) return;
      const msg = 'Network error while contacting the study tutor.';
      setTutorError(msg);
      onToast(msg);
    } finally {
      if (noteEpochRef.current === epoch) setTutorBusy(false);
    }
  };

  const copyTutorText = async (text: string) => {
    try {
      if (!navigator.clipboard) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(text);
      onToast('Copied to clipboard');
    } catch {
      onToast('Could not copy text');
    }
  };

  const resizeTutorInput = (el: HTMLTextAreaElement | null) => {
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(120, Math.max(38, el.scrollHeight))}px`;
  };

  // ---------- Audio generation ----------
  const handleGenerateAudio = async () => {
    if (!selectedNote) {
      onToast('Select an unlocked note first.');
      return;
    }
    if (generatingAudio) return;
    const epoch = noteEpochRef.current;
    setGeneratingAudio(true);
    setAudioStage('script');
    setErrorMsg(null);
    setAudioError(null);
    resetAudioPlayback();
    try {
      const res = await fetch('/api/ai/study', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          noteId: selectedNote.id,
          action: 'audio_overview',
          ...(model ? { model } : {}),
        }),
      });
      const data = await readJsonSafe<{ script?: string }>(res);
      if (noteEpochRef.current !== epoch) return;
      if (!res.ok || !data.script) {
        const msg = data.error || 'Could not generate spoken overview.';
        setAudioError(msg);
        setErrorMsg(msg);
        onToast(msg);
        return;
      }
      const script = data.script;
      stopSpeech(true);
      setAudioScript(script);
      setAudioStage('voice');

      // Synthesize Gemini TTS audio only (no browser speechSynthesis fallback).
      await synthesizeGeminiVoice(selectedNote.id, script, epoch);
    } catch {
      if (noteEpochRef.current !== epoch) return;
      const msg = 'Network error while generating audio overview.';
      setAudioError(msg);
      setErrorMsg(msg);
      onToast(msg);
    } finally {
      if (noteEpochRef.current === epoch) {
        setGeneratingAudio(false);
        setAudioStage(null);
      }
    }
  };

  const synthesizeGeminiVoice = async (noteId: string, script: string, epoch: number) => {
    let nextUrl: string | null = null;
    let lastRealErr = '';
    let attemptedCount = 0;
    let providers: ('gemini' | 'fish' | 'elevenlabs')[] = ['gemini', 'fish', 'elevenlabs'];

    // Fetch the admin's configured TTS provider priority order (no secrets returned).
    try {
      const orderRes = await fetch('/api/ai/study/tts', {
        method: 'GET',
        cache: 'no-store',
        credentials: 'same-origin',
      });
      if (noteEpochRef.current !== epoch) return;
      if (orderRes.ok) {
        const orderData = await readJsonSafe<{ order?: unknown }>(orderRes);
        if (Array.isArray(orderData.order)) {
          const valid = orderData.order.filter(
            (p): p is 'gemini' | 'fish' | 'elevenlabs' =>
              p === 'gemini' || p === 'fish' || p === 'elevenlabs'
          );
          if (valid.length === 0) {
            providers = [];
          } else {
            providers = valid;
          }
        }
      }
    } catch {
      // Fall back to default provider order on transient error
    }

    // Try every configured provider sequentially in the admin's chosen order,
    // each with its own fresh request budget so a slow/rate-limited primary
    // never prevents fallbacks from running, and never show an error until all
    // providers in the order have been tried.
    for (const provider of providers) {
      if (noteEpochRef.current !== epoch) return;
      try {
        const ttsRes = await fetch('/api/ai/study/tts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: script, noteId, provider }),
        });
        if (noteEpochRef.current !== epoch) return;
        if (ttsRes.ok) {
          const blob = await ttsRes.blob();
          if (noteEpochRef.current !== epoch) return;
          if (blob.size > 0) {
            nextUrl = URL.createObjectURL(blob);
            break;
          }
          attemptedCount += 1;
          lastRealErr = 'Voice provider returned empty audio.';
          continue;
        }
        const errData = await readJsonSafe<{ error?: string; skipped?: boolean }>(ttsRes);
        if (errData.skipped) {
          // Provider not configured — silently fall through to the next backup.
          continue;
        }
        attemptedCount += 1;
        lastRealErr = errData.error || 'Voice provider is unavailable right now.';
      } catch {
        attemptedCount += 1;
        lastRealErr = 'Network error while generating voice audio.';
      }
    }

    if (noteEpochRef.current !== epoch) {
      if (nextUrl) URL.revokeObjectURL(nextUrl);
      return;
    }
    if (nextUrl) {
      setAudioObjectUrl(nextUrl);
      setAudioSource('gemini');
      setAudioDuration(0);
      setAudioProgress(0);
      setActiveSegment(0);
      setAudioError(null);
    } else {
      setAudioObjectUrl(null);
      setAudioSource(null);
      setAudioError(
        attemptedCount === 0
          ? 'No voice provider is configured. Ask an admin to configure Gemini, Fish Audio, or ElevenLabs in Admin Console → Transcription.'
          : attemptedCount > 1
          ? 'All configured voice providers failed. Try again shortly.'
          : lastRealErr || 'Voice audio could not be generated.'
      );
    }
  };

  const handleRetryGeminiVoice = async () => {
    if (!selectedNote?.id || !audioScript.trim() || generatingAudio || loadingSavedAudio) return;
    const epoch = noteEpochRef.current;
    setGeneratingAudio(true);
    setAudioStage('voice');
    setAudioError(null);
    try {
      await synthesizeGeminiVoice(selectedNote.id, audioScript, epoch);
    } finally {
      if (noteEpochRef.current === epoch) {
        setGeneratingAudio(false);
        setAudioStage(null);
      }
    }
  };

  // ---------- Effects ----------
  // Reset note-scoped state when the selected note changes.
  useEffect(() => {
    noteEpochRef.current += 1;
    setQuestions([]);
    setAnswers({});
    setQuizIndex(0);
    setGeneratingQuiz(false);
    setTutorMessages([]);
    setTutorInput('');
    setTutorError(null);
    setTutorBusy(false);
    resetAudioPlayback();
    setAudioScript('');
    setAudioError(null);
    setGeneratingAudio(false);
    setAudioStage(null);
    setLoadingSavedAudio(false);
    setErrorMsg(null);
    resetReviewSession();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedNoteKey]);

  // Reset flashcard session position when mode/filter changes.
  useEffect(() => {
    resetReviewSession();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reviewMode, noteOnly]);

  // Load the saved audio overview (script + voice audio) for the selected note.
  useEffect(() => {
    if (!selectedNote?.id) {
      setLoadingSavedAudio(false);
      return;
    }
    const noteId = selectedNote.id;
    const epoch = noteEpochRef.current;
    setLoadingSavedAudio(true);
    void (async () => {
      try {
        const res = await fetch(`/api/notes/${noteId}/audio-overview`, { cache: 'no-store' });
        if (!res.ok) return;
        const data = await readJsonSafe<{
          overview?: {
            script?: string;
            voice?: string;
            hasAudio?: boolean;
            generatedAt?: number;
          } | null;
        }>(res);
        if (noteEpochRef.current !== epoch) return;
        const overview = data.overview;
        if (!overview || typeof overview.script !== 'string' || !overview.script.trim()) {
          return;
        }
        setAudioScript(overview.script);
        if (overview.hasAudio) {
          const versionParam = overview.generatedAt ? `&v=${overview.generatedAt}` : '';
          const audioRes = await fetch(
            `/api/notes/${noteId}/audio-overview?audio=1${versionParam}`,
            { credentials: 'same-origin' }
          );
          if (noteEpochRef.current !== epoch) return;
          if (audioRes.ok) {
            const blob = await audioRes.blob();
            if (noteEpochRef.current !== epoch) return;
            if (blob.size > 0) {
              setAudioObjectUrl(URL.createObjectURL(blob));
              setAudioSource('gemini');
              return;
            }
          }
        }
        // Saved script exists without Gemini audio yet — synthesize Gemini voice now.
        await synthesizeGeminiVoice(noteId, overview.script, epoch);
      } catch {
        // Saved overview could not be loaded; the tab stays usable.
      } finally {
        if (noteEpochRef.current === epoch) setLoadingSavedAudio(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedNoteKey]);

  // Clear stale errors when switching tabs.
  useEffect(() => {
    setErrorMsg(null);
  }, [tab]);

  // Stop audio, release object URLs, and close the audio analyser on unmount.
  useEffect(
    () => () => {
      if (audioRef.current) audioRef.current.pause();
      if (waveRafRef.current) cancelAnimationFrame(waveRafRef.current);
      try {
        sourceNodeRef.current?.source.disconnect();
      } catch {
        // ignore
      }
      try {
        void audioCtxRef.current?.close();
      } catch {
        // ignore
      }
      if (audioUrlRef.current) {
        URL.revokeObjectURL(audioUrlRef.current);
        audioUrlRef.current = null;
      }
    },
    []
  );

  // Animate the waveform while audio is playing: real frequency data for the
  // Gemini audio element, a gentle simulated wave for browser speech.
  useEffect(() => {
    const bars = waveBarsRef.current;
    const barCount = WAVE_HEIGHTS.length;
    const resetBars = () => {
      for (let i = 0; i < barCount; i += 1) {
        const el = bars[i];
        if (!el) continue;
        el.style.height = `${Math.max(4, Math.round(WAVE_HEIGHTS[i] * 0.75))}px`;
        el.style.opacity = '1';
      }
    };
    if (!speaking || paused) {
      resetBars();
      return;
    }

    const analyser = setupAnalyser();
    const data = analyser ? new Uint8Array(analyser.frequencyBinCount) : null;
    const startedAt = performance.now();
    let raf = 0;

    const tick = (now: number) => {
      const elapsed = (now - startedAt) / 1000;
      const center = (barCount - 1) / 2;
      if (analyser && data) {
        analyser.getByteFrequencyData(data);
        const bins = data.length;
        for (let i = 0; i < barCount; i += 1) {
          const el = bars[i];
          if (!el) continue;
          const dist = Math.abs(i - center) / Math.max(1, center);
          const bin = Math.min(bins - 1, Math.floor(Math.pow(dist, 1.35) * bins * 0.62));
          const level = data[bin] / 255;
          const envelope = 1 - 0.55 * dist * dist;
          const wobble = 0.8 + 0.2 * Math.sin(elapsed * 5.2 - dist * 6);
          const height = 4 + level * 30 * envelope * wobble;
          el.style.height = `${Math.max(4, Math.min(34, height))}px`;
          el.style.opacity = String(0.45 + level * 0.55 * envelope);
        }
      } else {
        for (let i = 0; i < barCount; i += 1) {
          const el = bars[i];
          if (!el) continue;
          const dist = Math.abs(i - center) / Math.max(1, center);
          const envelope = 1 - 0.55 * dist * dist;
          const base = WAVE_HEIGHTS[i];
          const wave = 0.5 + 0.5 * Math.abs(Math.sin(elapsed * 3.6 - dist * 5.2));
          el.style.height = `${Math.max(4, Math.min(34, (base * 0.4 + wave * 24) * envelope))}px`;
          el.style.opacity = String(0.55 + wave * 0.45 * envelope);
        }
      }
      raf = requestAnimationFrame(tick);
      waveRafRef.current = raf;
    };
    raf = requestAnimationFrame(tick);
    waveRafRef.current = raf;
    return () => {
      cancelAnimationFrame(raf);
      if (waveRafRef.current === raf) waveRafRef.current = null;
    };
  }, [speaking, paused, setupAnalyser]);

  // Keep the tutor conversation scrolled to the newest message only inside its panel.
  useEffect(() => {
    if (tab !== 'tutor') return;
    const el = tutorScrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [tutorMessages, tutorBusy, tab]);

  // Auto-scroll the transcript so the currently spoken sentence stays visible.
  useEffect(() => {
    if (!speaking || paused) return;
    const container = transcriptRef.current;
    if (!container) return;
    const active = container.querySelector<HTMLElement>(
      `[data-study-segment="${activeSegment}"]`
    );
    if (!active) return;
    const cRect = container.getBoundingClientRect();
    const aRect = active.getBoundingClientRect();
    const pad = 10;
    if (aRect.top < cRect.top + pad || aRect.bottom > cRect.bottom - pad) {
      const reduce =
        typeof window !== 'undefined' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const delta =
        aRect.top < cRect.top + pad
          ? aRect.top - cRect.top - pad
          : aRect.bottom - cRect.bottom + pad;
      container.scrollTo({
        top: container.scrollTop + delta,
        behavior: reduce ? 'auto' : 'smooth',
      });
    }
  }, [activeSegment, speaking, paused]);

  useEffect(() => {
    resizeTutorInput(tutorInputRef.current);
  }, [tutorInput, tab]);

  // Close shortcut sheet with Escape.
  useEffect(() => {
    if (!shortcutsOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setShortcutsOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [shortcutsOpen]);

  // Flashcard keyboard shortcuts.
  useEffect(() => {
    if (tab !== 'flashcards') return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      const typing =
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        Boolean(target?.isContentEditable);
      if (typing) return;
      if (e.key === '?') {
        e.preventDefault();
        setShortcutsOpen((v) => !v);
        return;
      }
      if (shortcutsOpen) return;
      if (!currentCard || sessionComplete) return;
      if (e.key === ' ' || e.key === 's' || e.key === 'S') {
        if (tag === 'BUTTON') return;
        e.preventDefault();
        setFlipped((f) => !f);
        return;
      }
      if (flipped && (e.key === '1' || e.key === '2' || e.key === '3')) {
        e.preventDefault();
        if (ratingCardId) return;
        const rating: StudyRating = e.key === '1' ? 'again' : e.key === '2' ? 'good' : 'easy';
        void handleRateCard(currentCard, rating);
        return;
      }
      if (reviewMode === 'all' && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
        e.preventDefault();
        goCard(e.key === 'ArrowRight' ? 1 : -1);
        return;
      }
      if (e.key === 'd' || e.key === 'D') {
        e.preventDefault();
        setPendingDeleteCard(currentCard);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, currentCard, sessionComplete, flipped, ratingCardId, reviewMode, shortcutsOpen]);

  // Quiz keyboard shortcuts.
  useEffect(() => {
    if (tab !== 'quiz' || questions.length === 0 || quizShowResults) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        Boolean(target?.isContentEditable)
      ) {
        return;
      }
      const q = questions[quizIndex];
      if (!q) return;
      if (!quizAnswered) {
        const map: Record<string, number> = {
          '1': 0,
          '2': 1,
          '3': 2,
          '4': 3,
          '5': 4,
          '6': 5,
          a: 0,
          b: 1,
          c: 2,
          d: 3,
          e: 4,
          f: 5,
        };
        const idx = map[e.key.toLowerCase()];
        if (idx !== undefined && idx < q.options.length) {
          e.preventDefault();
          selectQuizAnswer(idx);
        }
      } else if (e.key === 'Enter' || e.key === 'ArrowRight') {
        e.preventDefault();
        nextQuizQuestion();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, questions, quizIndex, answers, quizAnswered, quizShowResults]);

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const order: Array<'flashcards' | 'quiz' | 'tutor' | 'audio'> = [
      'flashcards',
      'quiz',
      'tutor',
      'audio',
    ];
    const current = order.indexOf(tab);
    let next = current;
    if (e.key === 'ArrowRight') next = (current + 1) % order.length;
    else if (e.key === 'ArrowLeft') next = (current - 1 + order.length) % order.length;
    else if (e.key === 'Home') next = 0;
    else next = order.length - 1;
    const key = order[next];
    setTab(key);
    requestAnimationFrame(() => tabRefs.current[key]?.focus());
  };

  const currentPreviews = currentCard
    ? {
        again: previewNextInterval(currentCard, 'again'),
        good: previewNextInterval(currentCard, 'good'),
        easy: previewNextInterval(currentCard, 'easy'),
      }
    : null;

  const progressPercent = deck.length > 0 ? Math.round(((safeIdx + 1) / deck.length) * 100) : 0;
  const dueRatio = cards.length > 0 ? totalDue / cards.length : 0;
  const maxForecast = Math.max(1, ...forecast.map((d) => d.count));
  const tutorStarters = [
    'Quiz me on the key idea',
    'Explain it simply',
    'Give me a real-world example',
    'Make a memory trick',
    'What should I review first?',
  ];

  return (
    <div
      className={`min-h-0 flex-1 bg-paper-50 dark:bg-ink-950 ${
        isMobile && tab === 'tutor' ? 'flex flex-col overflow-hidden' : 'overflow-y-auto'
      }`}
    >
      <div
        className={`mx-auto w-full max-w-5xl p-4 sm:p-6 lg:p-8 ${
          isMobile && tab === 'tutor' ? 'flex min-h-0 flex-1 flex-col gap-3' : 'space-y-3 sm:space-y-5'
        }`}
      >
        <header className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-accent-700 dark:text-emerald-400">
              Study Mode
            </p>
            <h1 className="mt-0.5 flex items-center gap-1.5 text-xl font-semibold tracking-tight text-ink-950 dark:text-paper-50 sm:mt-1 sm:gap-2 sm:text-2xl">
              <GraduationCap className="h-5 w-5 text-accent-600 dark:text-emerald-400 sm:h-6 sm:w-6" aria-hidden="true" />
              <span>Study desk</span>
            </h1>
            <p className="mt-1 hidden max-w-xl text-xs leading-relaxed text-ink-500 dark:text-ink-400 sm:block">
              Review flashcards with spaced repetition, take focused quizzes, practice with a
              tutor, or listen to a spoken overview.
            </p>
          </div>

          <div className="flex w-full items-center gap-2 sm:w-auto">
            <button
              type="button"
              onClick={() => setShortcutsOpen(true)}
              aria-label="Keyboard shortcuts"
              title="Keyboard shortcuts (?)"
              className="hidden h-9 w-9 shrink-0 r-control border border-paper-300 dark:border-ink-700 bg-white dark:bg-ink-900 text-ink-500 dark:text-ink-400 hover:text-ink-900 dark:hover:text-paper-100 hover:bg-paper-100 dark:hover:bg-ink-800 sm:inline-flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-600"
            >
              <Keyboard className="h-4 w-4" aria-hidden="true" />
            </button>
            <div className="min-w-0 flex-1 sm:w-64">
              <CustomSelect
                value={selectedNote?.id || ''}
                onChange={(v) => setSelectedNoteId(v)}
                size="md"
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
        </header>

        {/* Compact visual-only Study Desk overview bar */}
        <section className="rounded-2xl border border-paper-200 dark:border-ink-800 bg-white dark:bg-ink-900 shadow-sm px-3 py-2.5 sm:px-5 sm:py-3">
          <div className="flex items-center justify-between gap-2 sm:flex-wrap sm:gap-4">
            <div className="flex items-center gap-3 sm:flex-wrap sm:gap-4">
              <div className="flex items-baseline gap-1.5">
                <span className="tabular-nums text-2xl font-semibold leading-none tracking-tight text-ink-950 dark:text-paper-50 sm:text-3xl">
                  {totalDue}
                </span>
                <span className="text-xs font-medium text-ink-500 dark:text-ink-400">due</span>
                {totalDue > 0 && (
                  <span className="ml-0.5 inline-flex items-center gap-1 text-[11px] text-ink-400 dark:text-ink-400 sm:ml-1">
                    <Clock className="h-3 w-3" aria-hidden="true" />
                    ~{estimateReviewMinutes(totalDue)}m
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setTab('flashcards');
                    setReviewMode(totalDue > 0 ? 'due' : 'all');
                    resetReviewSession();
                  }}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-ink-900 px-3 text-xs font-semibold text-paper-50 shadow-sm transition-colors hover:bg-ink-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-600 dark:bg-paper-100 dark:text-ink-950 dark:hover:bg-white sm:px-3.5"
                >
                  <Play className="h-3 w-3 fill-current" aria-hidden="true" />
                  <span>{totalDue > 0 ? 'Start due review' : 'Open flashcards'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setTab('quiz')}
                  className="hidden h-8 items-center gap-1.5 rounded-lg border border-paper-300 bg-white px-3 text-xs font-medium text-ink-700 transition-colors hover:bg-paper-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-600 dark:border-ink-700 dark:bg-ink-950 dark:text-paper-200 dark:hover:bg-ink-800 sm:inline-flex"
                >
                  <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Quiz me</span>
                </button>
              </div>
            </div>

            <div className="hidden items-center gap-4 sm:flex">
              <ProgressRing value={dueRatio} size={62} stroke={6}>
                <span className="tabular-nums text-xs font-semibold leading-none text-ink-950 dark:text-paper-50">
                  {Math.round(dueRatio * 100)}%
                </span>
              </ProgressRing>

              <div className="relative hidden h-12 w-14 sm:block" aria-hidden="true">
                <div className="absolute left-3 top-2.5 h-9 w-11 -rotate-6 rounded-lg border border-paper-200 bg-paper-100 dark:border-ink-800 dark:bg-ink-800" />
                <div className="absolute left-1.5 top-1.5 h-9 w-11 rotate-3 rounded-lg border border-paper-200 bg-paper-50 dark:border-ink-700 dark:bg-ink-950" />
                <div className="absolute left-0.5 top-0.5 flex h-9 w-11 -rotate-2 flex-col justify-between rounded-lg border border-paper-200 bg-white p-1.5 shadow-sm dark:border-ink-700 dark:bg-ink-900">
                  <span className="h-1 w-4 rounded-full bg-accent-600/60 dark:bg-emerald-400/60" />
                  <span className="space-y-0.5">
                    <span className="block h-1 w-full rounded-full bg-paper-200 dark:bg-ink-700" />
                    <span className="block h-1 w-3/4 rounded-full bg-paper-200 dark:bg-ink-700" />
                  </span>
                </div>
              </div>

              <div className="flex h-10 w-32 items-end gap-1" aria-label="Next 7 days review forecast">
                {forecast.map((day, i) => (
                  <div
                    key={`${day.label}-${i}`}
                    className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-0.5"
                    title={`${day.label}: ${day.count} card${day.count === 1 ? '' : 's'}`}
                  >
                    <div
                      className={`w-full rounded-t-sm transition-all ${
                        day.count > 0
                          ? day.isToday
                            ? 'bg-accent-600 dark:bg-emerald-400'
                            : 'bg-accent-600/35 dark:bg-emerald-400/35'
                          : 'bg-paper-200/80 dark:bg-ink-800'
                      }`}
                      style={{ height: `${Math.max(3, Math.round((day.count / maxForecast) * 24))}px` }}
                    />
                    <span
                      className={`w-full truncate text-center text-[8px] ${
                        day.isToday
                          ? 'font-semibold text-accent-700 dark:text-emerald-400'
                          : 'text-ink-400'
                      }`}
                    >
                      {day.label.slice(0, 2)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        {errorMsg && (
          <div
            role="alert"
            className="flex items-center justify-between gap-3 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300"
          >
            <span>{errorMsg}</span>
            <button
              type="button"
              onClick={() => setErrorMsg(null)}
              className="shrink-0 text-[11px] underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-600"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Tabs */}
        <div
          role="tablist"
          aria-label="Study tools"
          onKeyDown={handleTabKeyDown}
          className="grid grid-cols-4 gap-1 border-b border-paper-200 pb-2 dark:border-ink-800 sm:flex sm:overflow-x-auto"
        >
          {(
            [
              ['flashcards', 'Flashcards', 'Cards', Layers, cards.length > 0 ? `${cards.length}` : ''],
              ['quiz', 'Auto Quiz', 'Quiz', HelpCircle, ''],
              ['tutor', 'Study Tutor', 'Tutor', BookOpen, ''],
              ['audio', 'Audio Overview', 'Audio', Headphones, ''],
            ] as const
          ).map(([key, label, shortLabel, Icon, badge]) => (
            <button
              key={key}
              ref={(el) => {
                tabRefs.current[key] = el;
              }}
              type="button"
              role="tab"
              id={`study-tab-${key}`}
              aria-selected={tab === key}
              aria-controls={`study-panel-${key}`}
              aria-label={label}
              tabIndex={tab === key ? 0 : -1}
              onClick={() => setTab(key)}
              className={`inline-flex min-w-0 shrink-0 flex-col items-center justify-center gap-0.5 rounded-lg px-1 py-1.5 text-[10px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-600 sm:flex-row sm:gap-1.5 sm:px-3 sm:py-2 sm:text-xs ${
                tab === key
                  ? 'bg-ink-900 text-paper-50 shadow-sm dark:bg-paper-100 dark:text-ink-950'
                  : 'text-ink-600 hover:bg-paper-200/70 dark:text-ink-400 dark:hover:bg-ink-800'
              }`}
            >
              <span className="flex items-center gap-1">
                <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="hidden sm:inline">{label}</span>
                {badge && (
                  <span
                    className={`rounded-full px-1 py-0.5 text-[9px] tabular-nums sm:px-1.5 ${
                      tab === key
                        ? 'bg-white/15 text-paper-50 dark:bg-ink-950/10 dark:text-ink-950'
                        : 'bg-paper-200 text-ink-600 dark:bg-ink-800 dark:text-ink-300'
                    }`}
                  >
                    {badge}
                  </span>
                )}
              </span>
              <span className="truncate sm:hidden">{shortLabel}</span>
            </button>
          ))}
        </div>

        {/* Flashcards panel */}
        {tab === 'flashcards' && (
          <div
            role="tabpanel"
            id="study-panel-flashcards"
            aria-labelledby="study-tab-flashcards"
            className="space-y-4 text-xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex rounded-lg border border-paper-200 bg-paper-100/70 p-0.5 dark:border-ink-800 dark:bg-ink-900" role="group" aria-label="Review scope">
                  {(['due', 'all'] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setReviewMode(mode)}
                      aria-pressed={reviewMode === mode}
                      className={`rounded-md px-2.5 py-1.5 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-600 ${
                        reviewMode === mode
                          ? 'bg-white text-ink-950 shadow-sm dark:bg-ink-700 dark:text-paper-50'
                          : 'text-ink-500 hover:text-ink-900 dark:text-ink-400 dark:hover:text-paper-100'
                      }`}
                    >
                      {mode === 'due' ? `Due (${dueCards.length})` : `All (${scopedCards.length})`}
                    </button>
                  ))}
                </div>
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-ink-600 dark:text-ink-400">
                  <input
                    type="checkbox"
                    checked={noteOnly}
                    onChange={(e) => setNoteOnly(e.target.checked)}
                    className="h-3.5 w-3.5 accent-[#2F5D50] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-600"
                  />
                  <span>This note only</span>
                </label>
                <span className="text-[11px] text-ink-500 dark:text-ink-400">
                  {dueCards.length} due · {scopedCards.length} in view · {cards.length} total
                </span>
              </div>
              <button
                type="button"
                disabled={generatingCards || !selectedNote}
                onClick={handleGenerateFlashcards}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-ink-900 px-3.5 text-[11px] font-medium text-paper-50 transition-colors hover:bg-ink-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-600 disabled:opacity-50 dark:bg-paper-100 dark:text-ink-950 dark:hover:bg-white max-sm:h-8 max-sm:px-2.5"
              >
                {generatingCards ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span className="sm:hidden">{generatingCards ? 'Generating...' : 'Generate'}</span>
                <span className="hidden sm:inline">{generatingCards ? 'Generating...' : 'Generate from note'}</span>
              </button>
            </div>

            {cardsError && cards.length > 0 && (
              <div
                role="alert"
                className="flex items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] text-amber-800 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-300"
              >
                <span>{cardsError}</span>
                <button type="button" onClick={() => void loadCards()} className="underline">
                  Retry
                </button>
              </div>
            )}

            {loadingCards ? (
              <div className="space-y-4 rounded-2xl border border-paper-200 bg-white p-6 dark:border-ink-800 dark:bg-ink-900">
                <div className="flex items-center justify-between">
                  <SkeletonLine className="h-3 w-28" />
                  <SkeletonLine className="h-6 w-6 rounded-md" />
                </div>
                <div className="space-y-3 py-6">
                  <SkeletonLine className="mx-auto h-3 w-20" />
                  <SkeletonLine className="mx-auto h-5 w-3/4" />
                  <SkeletonLine className="mx-auto h-4 w-1/2" />
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <SkeletonLine className="h-10" />
                  <SkeletonLine className="h-10" />
                  <SkeletonLine className="h-10" />
                </div>
              </div>
            ) : cardsError && cards.length === 0 ? (
              <div className="space-y-3 rounded-2xl border border-red-200 bg-red-50/60 p-8 text-center text-red-600 dark:border-red-900 dark:bg-red-950/20 dark:text-red-400">
                <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-red-100 dark:bg-red-950/50">
                  <XCircle className="h-5 w-5" aria-hidden="true" />
                </div>
                <div className="text-sm font-medium">{cardsError}</div>
                <button
                  type="button"
                  onClick={() => void loadCards()}
                  className="inline-flex h-8 items-center rounded-lg border border-paper-300 bg-white px-3 text-[11px] font-medium text-ink-700 dark:border-ink-700 dark:bg-ink-900 dark:text-paper-200"
                >
                  Retry
                </button>
              </div>
            ) : sessionComplete ? (
              <div className="study-fade-up space-y-5 rounded-2xl border border-accent-600/30 bg-white p-6 text-center shadow-sm dark:border-emerald-500/20 dark:bg-ink-900 sm:p-8">
                <ProgressRing value={1} size={96} stroke={8}>
                  <Trophy className="h-8 w-8 text-accent-600 dark:text-emerald-400" aria-hidden="true" />
                </ProgressRing>
                <div className="space-y-1.5">
                  <h3 className="text-lg font-semibold text-ink-950 dark:text-paper-50">
                    Session complete
                  </h3>
                  <p className="text-xs text-ink-500 dark:text-ink-400">
                    You reviewed {reviewedCount} card{reviewedCount === 1 ? '' : 's'} and kept your
                    streak alive.
                  </p>
                </div>
                <div className="mx-auto grid max-w-xs grid-cols-3 gap-2 text-center">
                  {(
                    [
                      ['Again', breakdown.again, 'text-red-600 dark:text-red-400'],
                      ['Good', breakdown.good, 'text-ink-700 dark:text-paper-200'],
                      ['Easy', breakdown.easy, 'text-accent-700 dark:text-emerald-400'],
                    ] as const
                  ).map(([label, count, cls]) => (
                    <div
                      key={label}
                      className="rounded-xl border border-paper-200 bg-paper-50 px-3 py-2 dark:border-ink-800 dark:bg-ink-950"
                    >
                      <div className={`tabular-nums text-lg font-semibold ${cls}`}>{count}</div>
                      <div className="text-[10px] uppercase tracking-wider text-ink-500 dark:text-ink-400">
                        {label}
                      </div>
                    </div>
                  ))}
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      resetReviewSession();
                      setReviewMode('all');
                    }}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-ink-900 px-4 text-xs font-medium text-paper-50 hover:bg-ink-800 dark:bg-paper-100 dark:text-ink-950"
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Review ahead</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      resetReviewSession();
                      setTab('quiz');
                    }}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-paper-300 px-3.5 text-xs font-medium text-ink-700 hover:bg-paper-100 dark:border-ink-700 dark:text-paper-200 dark:hover:bg-ink-800"
                  >
                    <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Take a quiz</span>
                  </button>
                </div>
              </div>
            ) : currentCard ? (
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-3 text-[11px] text-ink-500 dark:text-ink-400">
                  <span className="inline-flex items-center gap-1.5">
                    <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                    Card {safeIdx + 1} of {deck.length}
                    <span className="hidden text-ink-400 dark:text-ink-500 sm:inline">
                      · {reviewMode === 'all' ? 'reviewing all cards' : 'due today'}
                    </span>
                  </span>
                  <div className="flex items-center gap-1">
                    {reviewMode === 'all' && (
                      <>
                        <button
                          type="button"
                          onClick={() => goCard(-1)}
                          disabled={safeIdx <= 0}
                          aria-label="Previous card"
                          title="Previous card (←)"
                          className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-paper-200 bg-white text-ink-500 hover:bg-paper-100 disabled:opacity-40 dark:border-ink-800 dark:bg-ink-900 dark:text-ink-400 dark:hover:bg-ink-800"
                        >
                          <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => goCard(1)}
                          disabled={safeIdx >= deck.length - 1}
                          aria-label="Next card"
                          title="Next card (→)"
                          className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-paper-200 bg-white text-ink-500 hover:bg-paper-100 disabled:opacity-40 dark:border-ink-800 dark:bg-ink-900 dark:text-ink-400 dark:hover:bg-ink-800"
                        >
                          <ChevronRight className="h-4 w-4" aria-hidden="true" />
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      disabled={deletingCardId === currentCard.id}
                      onClick={() => setPendingDeleteCard(currentCard)}
                      aria-label="Delete flashcard"
                      title="Delete card (D)"
                      className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-400 transition-colors hover:bg-red-50 hover:text-red-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-600 dark:hover:bg-red-950/30"
                    >
                      {deletingCardId === currentCard.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                </div>

                <div className="h-1.5 w-full overflow-hidden rounded-full bg-paper-200 dark:bg-ink-800">
                  <div
                    className="h-full rounded-full bg-accent-600 transition-all duration-500 dark:bg-emerald-400"
                    style={{ width: `${progressPercent}%` }}
                  />
                </div>

                <div className="study-card-scene">
                  <div className="relative">
                    <div
                      className="absolute inset-x-5 -top-2 h-full rounded-2xl border border-paper-200 bg-paper-100/80 dark:border-ink-800 dark:bg-ink-900/70"
                      aria-hidden="true"
                    />
                    <div
                      className="absolute inset-x-2.5 -top-1 h-full rounded-2xl border border-paper-200 bg-paper-50 dark:border-ink-800 dark:bg-ink-900/90"
                      aria-hidden="true"
                    />
                    <div
                      role="button"
                      tabIndex={0}
                      aria-label={
                        flipped
                          ? 'Flashcard answer — press Space to show the prompt'
                          : 'Flashcard prompt — press Space to reveal the answer'
                      }
                      onClick={() => setFlipped((f) => !f)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setFlipped((f) => !f);
                        }
                      }}
                      className={`study-card-inner study-card-stack relative cursor-pointer rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-accent-600 ${
                        flipped ? 'is-flipped' : ''
                      }`}
                    >
                      <div
                        className="study-card-face flex min-h-[190px] flex-col rounded-2xl border border-paper-200 bg-white p-4 shadow-sm dark:border-ink-800 dark:bg-ink-900 sm:min-h-[260px] sm:p-8"
                        aria-hidden={flipped}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[10px] font-semibold uppercase tracking-[0.16em] text-ink-400 dark:text-ink-500">
                            Prompt
                          </span>
                          {currentCard.noteTitle && (
                            <span className="hidden max-w-[60%] items-center gap-1 truncate rounded-full border border-paper-200 bg-paper-50 px-2 py-0.5 text-[10px] text-ink-500 dark:border-ink-800 dark:bg-ink-950 dark:text-ink-400 sm:inline-flex">
                              <BookOpen className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                              <span className="truncate">{currentCard.noteTitle}</span>
                            </span>
                          )}
                        </div>
                        <div className="flex flex-1 items-center justify-center py-4 text-center sm:py-6">
                          <p className="whitespace-pre-wrap text-base font-medium leading-relaxed text-ink-950 dark:text-paper-50 sm:text-xl">
                            {currentCard.front}
                          </p>
                        </div>
                        <div className="hidden items-center justify-center gap-1.5 text-[10px] text-ink-400 dark:text-ink-500 sm:flex">
                          <KeyCap>Space</KeyCap>
                          <span>to reveal</span>
                        </div>
                      </div>
                      <div
                        className="study-card-face study-card-back flex min-h-[190px] flex-col rounded-2xl border border-accent-600/30 bg-accent-50/70 p-4 shadow-sm dark:border-emerald-500/20 dark:bg-accent-900/20 sm:min-h-[260px] sm:p-8"
                        aria-hidden={!flipped}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[10px] font-semibold uppercase tracking-[0.16em] text-accent-700 dark:text-emerald-400">
                            Answer
                          </span>
                          {currentCard.noteTitle && (
                            <span className="hidden max-w-[60%] items-center gap-1 truncate rounded-full border border-accent-600/20 bg-white/60 px-2 py-0.5 text-[10px] text-accent-700 dark:bg-ink-950/40 dark:text-emerald-300 sm:inline-flex">
                              <BookOpen className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                              <span className="truncate">{currentCard.noteTitle}</span>
                            </span>
                          )}
                        </div>
                        <div className="flex flex-1 items-center justify-center py-4 text-center sm:py-6">
                          <p className="whitespace-pre-wrap text-base font-medium leading-relaxed text-ink-950 dark:text-paper-50 sm:text-xl">
                            {currentCard.back}
                          </p>
                        </div>
                        <div className="hidden items-center justify-center gap-1.5 text-[10px] text-accent-700/70 dark:text-emerald-300/70 sm:flex">
                          <span>How well did you know it?</span>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                {flipped ? (
                  <div className="study-fade-up space-y-2">
                    <div className="grid grid-cols-3 gap-1.5 sm:gap-2">
                      {(
                        [
                          ['again', 'Again', '1', 'border-red-300 bg-red-50/60 text-red-700 hover:bg-red-50 dark:border-red-900 dark:bg-red-950/20 dark:text-red-300 dark:hover:bg-red-950/40'],
                          ['good', 'Good', '2', 'border-paper-300 bg-white text-ink-800 hover:bg-paper-100 dark:border-ink-700 dark:bg-ink-900 dark:text-paper-100 dark:hover:bg-ink-800'],
                          ['easy', 'Easy', '3', 'border-accent-600 bg-accent-600 text-paper-50 hover:bg-accent-700 dark:border-emerald-500 dark:bg-emerald-500 dark:text-ink-950 dark:hover:bg-emerald-400'],
                        ] as const
                      ).map(([rating, label, key, cls]) => {
                        const preview = currentPreviews?.[rating];
                        const isChosen = ratingChoice === rating;
                        return (
                          <button
                            key={rating}
                            type="button"
                            disabled={ratingCardId === currentCard.id}
                            onClick={() => void handleRateCard(currentCard, rating)}
                            className={`flex h-12 flex-col items-center justify-center gap-0 rounded-xl border px-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-600 disabled:opacity-60 sm:flex-row sm:justify-between sm:gap-2 sm:px-3.5 ${cls}`}
                          >
                            <span className="flex items-center gap-1.5 sm:gap-2">
                              <span className="hidden sm:inline-flex">
                                <KeyCap>{key}</KeyCap>
                              </span>
                              <span className="text-[11px] font-semibold sm:text-xs">{label}</span>
                            </span>
                            <span className="inline-flex items-center gap-1 text-[10px] opacity-80">
                              {isChosen && (
                                <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                              )}
                              {preview ? formatIntervalDays(preview.intervalDays) : ''}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                    <div className="hidden items-center justify-center gap-1.5 text-[10px] text-ink-400 dark:text-ink-500 sm:flex">
                      <span>Use</span>
                      <KeyCap>1</KeyCap>
                      <KeyCap>2</KeyCap>
                      <KeyCap>3</KeyCap>
                      <span>to rate ·</span>
                      <KeyCap>?</KeyCap>
                      <span>for shortcuts</span>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-col items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setFlipped(true)}
                      className="inline-flex h-10 items-center gap-2 rounded-xl bg-ink-900 px-5 text-xs font-semibold text-paper-50 shadow-sm transition-colors hover:bg-ink-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-600 dark:bg-paper-100 dark:text-ink-950 dark:hover:bg-white"
                    >
                      <span>Show answer</span>
                      <span className="hidden sm:inline-flex">
                        <KeyCap>Space</KeyCap>
                      </span>
                    </button>
                  </div>
                )}
              </div>
            ) : noDueCards ? (
              <div className="space-y-3 rounded-2xl border border-dashed border-paper-300 bg-white/70 p-8 text-center dark:border-ink-700 dark:bg-ink-900/50">
                <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-accent-50 text-accent-600 dark:bg-accent-900/30 dark:text-emerald-400">
                  <CheckCircle2 className="h-6 w-6" aria-hidden="true" />
                </div>
                <div className="space-y-1">
                  <div className="text-sm font-semibold text-ink-900 dark:text-paper-100">
                    You&apos;re all caught up
                  </div>
                  <div className="text-xs text-ink-500 dark:text-ink-400">
                    {scopedCards.length} card{scopedCards.length === 1 ? '' : 's'} scheduled for later
                    {nextDueAt ? ` · next review ${formatNextDue(nextDueAt)}` : ''}.
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setReviewMode('all')}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-ink-900 px-4 text-xs font-medium text-paper-50 hover:bg-ink-800 dark:bg-paper-100 dark:text-ink-950"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Review ahead</span>
                </button>
              </div>
            ) : (
              <div className="space-y-4 rounded-2xl border border-dashed border-paper-300 bg-white/70 p-8 text-center dark:border-ink-700 dark:bg-ink-900/50">
                <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-accent-50 text-accent-600 dark:bg-accent-900/30 dark:text-emerald-400">
                  <Layers className="h-6 w-6" aria-hidden="true" />
                </div>
                <div className="space-y-1">
                  <div className="text-sm font-semibold text-ink-900 dark:text-paper-100">
                    {noteOnly ? 'No cards for this note yet' : 'Build your first deck'}
                  </div>
                  <p className="mx-auto max-w-sm text-xs leading-relaxed text-ink-500 dark:text-ink-400">
                    {noteOnly
                      ? 'Generate flashcards from this note or turn off "This note only" to see your whole deck.'
                      : selectedNote
                      ? 'Turn your notes into review cards with AI, add one manually, or press Ctrl/Cmd+Shift+F on a bullet line in the editor.'
                      : 'Open a note to generate flashcards, or add a card manually below.'}
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    disabled={generatingCards || !selectedNote}
                    onClick={handleGenerateFlashcards}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-ink-900 px-4 text-xs font-medium text-paper-50 hover:bg-ink-800 disabled:opacity-50 dark:bg-paper-100 dark:text-ink-950"
                  >
                    {generatingCards ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span>Generate cards from note</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowAddForm(true)}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-paper-300 px-3.5 text-xs font-medium text-ink-700 hover:bg-paper-100 dark:border-ink-700 dark:text-paper-200 dark:hover:bg-ink-800"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Add manually</span>
                  </button>
                </div>
              </div>
            )}

            {/* Manual add card disclosure */}
            <div className="overflow-hidden rounded-xl border border-paper-200 bg-white dark:border-ink-800 dark:bg-ink-900">
              <button
                type="button"
                onClick={() => setShowAddForm((v) => !v)}
                aria-expanded={showAddForm}
                className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left text-xs font-medium text-ink-700 transition-colors hover:bg-paper-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-600 dark:text-paper-200 dark:hover:bg-ink-800/60"
              >
                <span className="inline-flex items-center gap-1.5">
                  <Plus className="h-3.5 w-3.5 text-accent-600 dark:text-emerald-400" aria-hidden="true" />
                  <span>Add a card manually</span>
                </span>
                <ChevronDown
                  className={`h-3.5 w-3.5 text-ink-400 transition-transform ${showAddForm ? 'rotate-180' : ''}`}
                  aria-hidden="true"
                />
              </button>
              {showAddForm && (
                <form
                  onSubmit={handleAddCard}
                  className="grid grid-cols-1 gap-2.5 border-t border-paper-200 p-4 dark:border-ink-800 sm:grid-cols-2"
                >
                  <input
                    type="text"
                    required
                    value={frontInput}
                    onChange={(e) => setFrontInput(e.target.value)}
                    placeholder="Front (question or term)"
                    aria-label="Flashcard front"
                    disabled={savingCard}
                    className="h-9 rounded-lg border border-paper-300 bg-paper-50 px-3 text-xs focus:border-accent-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-600 disabled:opacity-60 dark:border-ink-700 dark:bg-ink-950"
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
                      className="h-9 flex-1 rounded-lg border border-paper-300 bg-paper-50 px-3 text-xs focus:border-accent-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-600 disabled:opacity-60 dark:border-ink-700 dark:bg-ink-950"
                    />
                    <button
                      type="submit"
                      disabled={savingCard}
                      className="inline-flex h-9 shrink-0 items-center gap-1 rounded-lg bg-ink-900 px-3.5 text-xs font-medium text-paper-50 hover:bg-ink-800 disabled:opacity-50 dark:bg-paper-100 dark:text-ink-950"
                    >
                      {savingCard ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      <span>Add</span>
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>
        )}

        {/* Quiz panel */}
        {tab === 'quiz' && (
          <div
            role="tabpanel"
            id="study-panel-quiz"
            aria-labelledby="study-tab-quiz"
            className="space-y-4 text-xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="font-semibold text-sm text-ink-900 dark:text-paper-100">
                  Test your understanding
                </div>
                <div className="hidden text-[11px] text-ink-500 dark:text-ink-400 sm:block">
                  Questions are generated from &ldquo;{selectedNote?.title || 'selected note'}&rdquo;.
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex items-center gap-1 rounded-lg border border-paper-200 bg-paper-100/70 p-0.5 dark:border-ink-800 dark:bg-ink-900" role="group" aria-label="Quiz length">
                  {QUIZ_COUNTS.map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => setQuizCount(n)}
                      aria-pressed={quizCount === n}
                      className={`rounded-md px-2.5 py-1.5 text-[11px] font-medium tabular-nums transition-colors ${
                        quizCount === n
                          ? 'bg-white text-ink-950 shadow-sm dark:bg-ink-700 dark:text-paper-50'
                          : 'text-ink-500 hover:text-ink-900 dark:text-ink-400 dark:hover:text-paper-100'
                      }`}
                    >
                      {n} Qs
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  disabled={generatingQuiz || !selectedNote}
                  onClick={handleGenerateQuiz}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-ink-900 px-3.5 text-[11px] font-medium text-paper-50 transition-colors hover:bg-ink-800 disabled:opacity-50 dark:bg-paper-100 dark:text-ink-950 dark:hover:bg-white"
                >
                  {generatingQuiz ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span>{generatingQuiz ? 'Generating...' : questions.length > 0 ? 'New quiz' : 'Generate quiz'}</span>
                </button>
              </div>
            </div>

            {generatingQuiz ? (
              <div className="space-y-4 rounded-2xl border border-paper-200 bg-white p-6 dark:border-ink-800 dark:bg-ink-900">
                <div className="flex items-center justify-between">
                  <SkeletonLine className="h-3 w-24" />
                  <SkeletonLine className="h-3 w-12" />
                </div>
                <SkeletonLine className="h-2 w-full rounded-full" />
                <div className="space-y-2 py-2">
                  <SkeletonLine className="h-5 w-4/5" />
                  <SkeletonLine className="h-4 w-3/5" />
                </div>
                <div className="grid gap-2">
                  {[0, 1, 2, 3].map((i) => (
                    <SkeletonLine key={i} className="h-11 w-full rounded-xl" />
                  ))}
                </div>
                <div className="text-center text-[11px] text-ink-500 dark:text-ink-400">
                  Reading your note and drafting questions...
                </div>
              </div>
            ) : questions.length === 0 ? (
              <div className="space-y-3 rounded-2xl border border-dashed border-paper-300 bg-white/70 p-4 text-center dark:border-ink-700 dark:bg-ink-900/50 sm:space-y-4 sm:p-8">
                <div className="mx-auto hidden h-12 w-12 items-center justify-center rounded-full bg-accent-50 text-accent-600 dark:bg-accent-900/30 dark:text-emerald-400 sm:flex">
                  <HelpCircle className="h-6 w-6" aria-hidden="true" />
                </div>
                <div className="space-y-1">
                  <div className="text-sm font-semibold text-ink-900 dark:text-paper-100">
                    Turn this note into a quiz
                  </div>
                  <p className="mx-auto max-w-sm text-xs leading-relaxed text-ink-500 dark:text-ink-400">
                    Multiple-choice questions with explanations, built from the key ideas in
                    &ldquo;{selectedNote?.title || 'your note'}&rdquo;. Choose a length above and generate.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={generatingQuiz || !selectedNote}
                  onClick={handleGenerateQuiz}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-ink-900 px-4 text-xs font-medium text-paper-50 hover:bg-ink-800 disabled:opacity-50 dark:bg-paper-100 dark:text-ink-950"
                >
                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Generate {quizCount} questions</span>
                </button>
              </div>
            ) : quizShowResults ? (
              <div className="study-fade-up space-y-4 rounded-2xl border border-paper-200 bg-white p-5 shadow-sm dark:border-ink-800 dark:bg-ink-900 sm:p-6">
                <div className="flex flex-col items-center gap-4 text-center sm:flex-row sm:text-left">
                  <ProgressRing value={questions.length ? correctCount / questions.length : 0} size={104} stroke={9}>
                    <span className="tabular-nums text-2xl font-semibold leading-none text-ink-950 dark:text-paper-50">
                      {Math.round((correctCount / Math.max(1, questions.length)) * 100)}%
                    </span>
                  </ProgressRing>
                  <div className="space-y-1">
                    <div className="inline-flex items-center gap-1.5 rounded-full bg-accent-50 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-accent-700 dark:bg-accent-900/30 dark:text-emerald-300">
                      <Trophy className="h-3 w-3" aria-hidden="true" />
                      Quiz complete
                    </div>
                    <div className="text-lg font-semibold text-ink-950 dark:text-paper-50">
                      {correctCount} of {questions.length} correct
                    </div>
                    <p className="text-xs text-ink-500 dark:text-ink-400">
                      {correctCount === questions.length
                        ? 'Perfect score — you know this material cold.'
                        : correctCount >= Math.ceil(questions.length * 0.7)
                        ? 'Strong work. Review the misses below to lock them in.'
                        : 'Good effort — review the misses and try the missed questions again.'}
                    </p>
                  </div>
                </div>

                <div className="space-y-2">
                  {questions.map((q, qi) => {
                    const chosen = answers[qi];
                    const correct = chosen === q.answerIndex;
                    return (
                      <div
                        key={qi}
                        className={`rounded-xl border p-3.5 ${
                          correct
                            ? 'border-accent-600/25 bg-accent-50/50 dark:border-emerald-500/20 dark:bg-accent-900/15'
                            : 'border-red-200 bg-red-50/40 dark:border-red-900 dark:bg-red-950/20'
                        }`}
                      >
                        <div className="flex items-start gap-2">
                          {correct ? (
                            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-accent-600 dark:text-emerald-400" aria-hidden="true" />
                          ) : (
                            <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600 dark:text-red-400" aria-hidden="true" />
                          )}
                          <div className="min-w-0 flex-1 space-y-1.5">
                            <div className="text-xs font-semibold text-ink-900 dark:text-paper-100">
                              {qi + 1}. {q.question}
                            </div>
                            {!correct && (
                              <div className="text-[11px] leading-relaxed text-ink-600 dark:text-paper-300">
                                <span className="text-red-600 dark:text-red-400">
                                  Your answer: {chosen !== undefined ? q.options[chosen] : '—'}
                                </span>
                                <br />
                                <span className="text-accent-700 dark:text-emerald-400">
                                  Correct answer: {q.options[q.answerIndex]}
                                </span>
                              </div>
                            )}
                            {q.explanation && (
                              <div className="text-[11px] leading-relaxed text-ink-500 dark:text-ink-400">
                                {q.explanation}
                              </div>
                            )}
                            {!correct && (
                              <button
                                type="button"
                                onClick={() => askTutorAbout(`Explain why the answer to "${q.question}" is "${q.options[q.answerIndex]}".`)}
                                className="inline-flex items-center gap-1 text-[11px] font-medium text-accent-700 underline-offset-2 hover:underline dark:text-emerald-400"
                              >
                                <MessageCircle className="h-3 w-3" aria-hidden="true" />
                                Ask tutor why
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center justify-center gap-2">
                  {correctCount < questions.length && (
                    <button
                      type="button"
                      onClick={retakeMissedQuiz}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-ink-900 px-4 text-xs font-medium text-paper-50 hover:bg-ink-800 dark:bg-paper-100 dark:text-ink-950"
                    >
                      <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Retake missed ({questions.length - correctCount})</span>
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={generatingQuiz || !selectedNote}
                    onClick={handleGenerateQuiz}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-paper-300 px-3.5 text-xs font-medium text-ink-700 hover:bg-paper-100 disabled:opacity-50 dark:border-ink-700 dark:text-paper-200 dark:hover:bg-ink-800"
                  >
                    <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>New quiz</span>
                  </button>
                </div>
              </div>
            ) : quizQuestion ? (
              <div className="space-y-4 rounded-2xl border border-paper-200 bg-white p-5 shadow-sm dark:border-ink-800 dark:bg-ink-900 sm:p-6">
                <div className="flex items-center justify-between text-[11px] text-ink-500 dark:text-ink-400">
                  <span className="inline-flex items-center gap-1.5">
                    <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
                    Question {quizIndex + 1} of {questions.length}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span>Correct so far</span>
                    <span className="tabular-nums font-semibold text-ink-700 dark:text-paper-200">
                      {correctCount}/{questions.length}
                    </span>
                  </span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-paper-200 dark:bg-ink-800">
                  <div
                    className="h-full rounded-full bg-accent-600 transition-all duration-500 dark:bg-emerald-400"
                    style={{ width: `${Math.round(((quizIndex + 1) / questions.length) * 100)}%` }}
                  />
                </div>
                <h3 className="text-base font-semibold leading-snug text-ink-950 dark:text-paper-50 sm:text-lg">
                  {quizQuestion.question}
                </h3>
                <div className="grid gap-2" role="radiogroup" aria-label={`Question ${quizIndex + 1} options`}>
                  {quizQuestion.options.map((opt, oi) => {
                    const chosen = answers[quizIndex];
                    const answered = chosen !== undefined;
                    const isPicked = chosen === oi;
                    const isCorrect = oi === quizQuestion.answerIndex;
                    let cls =
                      'border-paper-200 bg-white hover:border-accent-600/50 hover:bg-paper-50 dark:border-ink-800 dark:bg-ink-950 dark:hover:bg-ink-800';
                    if (answered) {
                      if (isCorrect)
                        cls =
                          'border-accent-600 bg-accent-50 text-ink-950 dark:border-emerald-500/60 dark:bg-accent-900/30 dark:text-paper-50';
                      else if (isPicked)
                        cls =
                          'border-red-400 bg-red-50 text-red-800 dark:border-red-800 dark:bg-red-950/30 dark:text-red-200';
                      else cls = 'border-paper-200 bg-white opacity-60 dark:border-ink-800 dark:bg-ink-950';
                    }
                    return (
                      <button
                        key={oi}
                        type="button"
                        role="radio"
                        aria-checked={isPicked}
                        aria-disabled={answered}
                        onClick={() => selectQuizAnswer(oi)}
                        className={`flex w-full items-center gap-3 rounded-xl border p-3 text-left text-[13px] leading-snug transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-600 ${cls} ${
                          answered ? 'cursor-default' : 'cursor-pointer'
                        }`}
                      >
                        <span
                          className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md border text-[10px] font-semibold ${
                            answered && isCorrect
                              ? 'border-accent-600 bg-accent-600 text-paper-50'
                              : answered && isPicked
                              ? 'border-red-400 bg-red-500 text-white'
                              : 'border-paper-300 text-ink-500 dark:border-ink-700 dark:text-ink-400'
                          }`}
                        >
                          {answered && isCorrect ? (
                            <Check className="h-3.5 w-3.5" aria-hidden="true" />
                          ) : answered && isPicked ? (
                            <X className="h-3.5 w-3.5" aria-hidden="true" />
                          ) : (
                            String.fromCharCode(65 + oi)
                          )}
                        </span>
                        <span className="min-w-0 flex-1">{opt}</span>
                        {answered && isCorrect && (
                          <span className="shrink-0 text-[10px] font-semibold uppercase tracking-wider text-accent-700 dark:text-emerald-400">
                            Correct
                          </span>
                        )}
                        {answered && isPicked && !isCorrect && (
                          <span className="shrink-0 text-[10px] font-semibold uppercase tracking-wider text-red-600 dark:text-red-400">
                            Your pick
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>

                {quizAnswered ? (
                  <div className="study-fade-up space-y-3">
                    <div
                      className={`rounded-xl border p-3.5 ${
                        answers[quizIndex] === quizQuestion.answerIndex
                          ? 'border-accent-600/30 bg-accent-50/70 dark:border-emerald-500/20 dark:bg-accent-900/20'
                          : 'border-red-200 bg-red-50/60 dark:border-red-900 dark:bg-red-950/20'
                      }`}
                    >
                      <div className="flex items-start gap-2">
                        {answers[quizIndex] === quizQuestion.answerIndex ? (
                          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-accent-600 dark:text-emerald-400" aria-hidden="true" />
                        ) : (
                          <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600 dark:text-red-400" aria-hidden="true" />
                        )}
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="text-xs font-semibold text-ink-900 dark:text-paper-100">
                            {answers[quizIndex] === quizQuestion.answerIndex
                              ? 'Correct!'
                              : `Not quite — the answer is "${quizQuestion.options[quizQuestion.answerIndex]}".`}
                          </div>
                          {quizQuestion.explanation && (
                            <p className="text-[11px] leading-relaxed text-ink-600 dark:text-paper-300">
                              {quizQuestion.explanation}
                            </p>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              askTutorAbout(
                                `I got this quiz question wrong: "${quizQuestion.question}". Can you explain the answer "${quizQuestion.options[quizQuestion.answerIndex]}" simply?`
                              )
                            }
                            className="inline-flex items-center gap-1 pt-0.5 text-[11px] font-medium text-accent-700 underline-offset-2 hover:underline dark:text-emerald-400"
                          >
                            <MessageCircle className="h-3 w-3" aria-hidden="true" />
                            Ask tutor why
                          </button>
                        </div>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="hidden items-center gap-1 text-[10px] text-ink-400 dark:text-ink-500 sm:inline-flex">
                        <KeyCap>A</KeyCap>
                        <KeyCap>B</KeyCap>
                        <KeyCap>C</KeyCap>
                        <KeyCap>D</KeyCap>
                        <span>to answer ·</span>
                        <KeyCap>Enter</KeyCap>
                        <span>to continue</span>
                      </span>
                      <button
                        type="button"
                        onClick={nextQuizQuestion}
                        className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-ink-900 px-4 text-xs font-medium text-paper-50 hover:bg-ink-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-600 dark:bg-paper-100 dark:text-ink-950"
                      >
                        <span>
                          {quizIndex >= questions.length - 1 ? 'See results' : 'Next question'}
                        </span>
                        <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center gap-1.5 text-[10px] text-ink-400 dark:text-ink-500">
                    <KeyCap>A</KeyCap>
                    <KeyCap>B</KeyCap>
                    <KeyCap>C</KeyCap>
                    <KeyCap>D</KeyCap>
                    <span>or click an answer</span>
                  </div>
                )}
              </div>
            ) : null}
          </div>
        )}

        {/* Tutor panel */}
        {tab === 'tutor' && (
          <div
            role="tabpanel"
            id="study-panel-tutor"
            aria-labelledby="study-tab-tutor"
            className={`overflow-hidden rounded-2xl border border-paper-200 bg-white text-xs shadow-sm dark:border-ink-800 dark:bg-ink-900 ${
              isMobile ? 'flex min-h-0 flex-1 flex-col' : ''
            }`}
          >
            <div className="flex items-center justify-between gap-3 border-b border-paper-200 px-4 py-2.5 dark:border-ink-800 sm:py-3">
              <div className="flex min-w-0 items-center gap-2">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent-50 text-accent-600 dark:bg-accent-900/30 dark:text-emerald-400">
                  <GraduationCap className="h-4 w-4" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <div className="truncate text-xs font-semibold text-ink-900 dark:text-paper-100">
                    Study tutor
                  </div>
                  <div className="truncate text-[10px] text-ink-500 dark:text-ink-400">
                    Grounded in &ldquo;{selectedNote?.title || 'your note'}&rdquo;
                  </div>
                </div>
              </div>
              {tutorMessages.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setTutorMessages([]);
                    setTutorError(null);
                  }}
                  className="inline-flex h-7 items-center gap-1 rounded-lg border border-paper-200 px-2 text-[10px] font-medium text-ink-500 hover:bg-paper-100 hover:text-ink-900 dark:border-ink-800 dark:text-ink-400 dark:hover:bg-ink-800 dark:hover:text-paper-100"
                >
                  <RotateCcw className="h-3 w-3" aria-hidden="true" />
                  <span>Clear chat</span>
                </button>
              )}
            </div>

            <div
              ref={tutorScrollRef}
              className={`space-y-4 overflow-y-auto p-4 ${
                isMobile
                  ? 'min-h-0 flex-1'
                  : 'h-[min(520px,calc(100vh-360px))] min-h-[340px]'
              }`}
            >
              {tutorMessages.length === 0 ? (
                <div className="flex h-full flex-col items-center justify-center gap-3 text-center sm:gap-4">
                  <div className="hidden h-12 w-12 items-center justify-center rounded-full bg-accent-50 text-accent-600 dark:bg-accent-900/30 dark:text-emerald-400 sm:flex">
                    <MessageCircle className="h-6 w-6" aria-hidden="true" />
                  </div>
                  <div className="space-y-1">
                    <div className="text-sm font-semibold text-ink-900 dark:text-paper-100">
                      Ask your tutor anything
                    </div>
                    <p className="mx-auto max-w-sm text-xs leading-relaxed text-ink-500 dark:text-ink-400">
                      Get a concept explained, walk through a problem step by step, or be quizzed
                      Socratically on this note.
                    </p>
                  </div>
                  <div className="flex max-w-lg flex-wrap justify-center gap-2">
                    {tutorStarters.map((starter) => (
                      <button
                        key={starter}
                        type="button"
                        disabled={tutorBusy || !selectedNote}
                        onClick={() => void sendTutorQuestion(starter)}
                        className="inline-flex items-center gap-1.5 rounded-full border border-paper-200 bg-paper-50 px-3 py-1.5 text-[11px] font-medium text-ink-600 transition-colors hover:border-accent-600/40 hover:bg-paper-100 hover:text-ink-900 disabled:opacity-50 dark:border-ink-800 dark:bg-ink-950 dark:text-paper-300 dark:hover:bg-ink-800 dark:hover:text-paper-100"
                      >
                        <Lightbulb className="h-3 w-3 text-accent-600 dark:text-emerald-400" aria-hidden="true" />
                        <span>{starter}</span>
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                tutorMessages.map((m, i) => (
                  <div
                    key={i}
                    className={`study-fade-up flex gap-2.5 ${
                      m.role === 'user' ? 'justify-end' : 'justify-start'
                    }`}
                  >
                    {m.role === 'tutor' && (
                      <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent-50 text-accent-600 dark:bg-accent-900/30 dark:text-emerald-400">
                        <GraduationCap className="h-3.5 w-3.5" aria-hidden="true" />
                      </span>
                    )}
                    <div
                      className={`group relative max-w-[88%] rounded-2xl px-4 py-2.5 text-[13px] leading-relaxed ${
                        m.role === 'user'
                          ? 'rounded-br-md bg-ink-900 text-paper-50 dark:bg-paper-100 dark:text-ink-950'
                          : 'rounded-bl-md border border-paper-200 bg-paper-50 text-ink-700 dark:border-ink-800 dark:bg-ink-950 dark:text-paper-200'
                      }`}
                    >
                      {m.role === 'user' ? (
                        <span className="whitespace-pre-wrap">{m.text}</span>
                      ) : (
                        <>
                          <div className="markdown-body text-[13px] leading-relaxed">
                            <ReactMarkdown remarkPlugins={[remarkGfm]}>{m.text}</ReactMarkdown>
                          </div>
                          <button
                            type="button"
                            onClick={() => void copyTutorText(m.text)}
                            aria-label="Copy tutor reply"
                            title="Copy"
                            className="absolute right-2 top-2 inline-flex h-6 w-6 items-center justify-center rounded-md border border-paper-200 bg-white text-ink-400 opacity-0 transition-opacity hover:text-ink-900 focus-visible:opacity-100 group-hover:opacity-100 dark:border-ink-700 dark:bg-ink-900 dark:text-ink-400 dark:hover:text-paper-100"
                          >
                            <Check className="h-3 w-3" aria-hidden="true" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                ))
              )}
              {tutorBusy && (
                <div className="flex items-start gap-2.5">
                  <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent-50 text-accent-600 dark:bg-accent-900/30 dark:text-emerald-400">
                    <GraduationCap className="h-3.5 w-3.5" aria-hidden="true" />
                  </span>
                  <div className="inline-flex items-center gap-2 rounded-2xl rounded-bl-md border border-paper-200 bg-paper-50 px-4 py-3 text-[11px] text-ink-500 dark:border-ink-800 dark:bg-ink-950 dark:text-ink-400">
                    <span className="flex items-center gap-1" aria-hidden="true">
                      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent-600 dark:bg-emerald-400" />
                      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent-600 [animation-delay:150ms] dark:bg-emerald-400" />
                      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent-600 [animation-delay:300ms] dark:bg-emerald-400" />
                    </span>
                    <span>Tutor is thinking...</span>
                  </div>
                </div>
              )}
              {tutorError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-xl border border-red-300 bg-red-50 px-3 py-2.5 text-[11px] text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300"
                >
                  <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{tutorError}</span>
                </div>
              )}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void sendTutorQuestion();
              }}
              className="border-t border-paper-200 p-2.5 dark:border-ink-800 sm:p-3"
            >
              <div className="flex items-end gap-2 rounded-xl border border-paper-300 bg-paper-50 p-1.5 focus-within:border-accent-600 focus-within:ring-2 focus-within:ring-accent-600/20 dark:border-ink-700 dark:bg-ink-950">
                <textarea
                  ref={tutorInputRef}
                  rows={1}
                  value={tutorInput}
                  onChange={(e) => {
                    setTutorInput(e.target.value);
                    resizeTutorInput(e.currentTarget);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      if ((e.nativeEvent as KeyboardEvent).isComposing) return;
                      e.preventDefault();
                      void sendTutorQuestion();
                    }
                  }}
                  placeholder="Ask your tutor or type your answer..."
                  aria-label="Ask study tutor"
                  disabled={!selectedNote}
                  className="max-h-[120px] min-h-[38px] flex-1 resize-none bg-transparent px-2.5 py-2 text-[13px] leading-relaxed text-ink-900 placeholder:text-ink-400 focus:outline-none disabled:opacity-60 dark:text-paper-100"
                />
                <button
                  type="submit"
                  disabled={tutorBusy || !selectedNote}
                  aria-label="Send message to tutor"
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-ink-900 text-paper-50 transition-colors hover:bg-ink-800 disabled:opacity-50 dark:bg-paper-100 dark:text-ink-950 dark:hover:bg-white"
                >
                  {tutorBusy ? (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <Send className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                </button>
              </div>
              <div className="mt-1.5 hidden items-center justify-between px-1 text-[10px] text-ink-400 dark:text-ink-500 sm:flex">
                <span>Enter to send · Shift+Enter for a new line</span>
                <span>Grounded in your note</span>
              </div>
            </form>
          </div>
        )}

        {/* Audio panel */}
        {tab === 'audio' && (
          <div
            role="tabpanel"
            id="study-panel-audio"
            aria-labelledby="study-tab-audio"
            className="space-y-4 text-xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="hidden sm:block">
                <div className="font-semibold text-sm text-ink-900 dark:text-paper-100">
                  Spoken audio overview
                </div>
                <div className="text-[11px] text-ink-500 dark:text-ink-400">
                  A conversational recap you can listen to hands-free, with transcript and speed controls.
                </div>
              </div>
              <div className="sm:hidden">
                <div className="font-semibold text-sm text-ink-900 dark:text-paper-100">
                  Spoken audio overview
                </div>
              </div>
              {audioScript && (
                <button
                  type="button"
                  disabled={generatingAudio || !selectedNote}
                  onClick={handleGenerateAudio}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-paper-300 bg-white px-3.5 text-[11px] font-medium text-ink-700 transition-colors hover:bg-paper-100 disabled:opacity-50 dark:border-ink-700 dark:bg-ink-950 dark:text-paper-200 dark:hover:bg-ink-800"
                >
                  {generatingAudio ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span>{generatingAudio ? 'Generating...' : 'Regenerate overview'}</span>
                </button>
              )}
            </div>

            {audioError && (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-[11px] text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300"
              >
                <span>{audioError}</span>
                {audioScript && !audioReady && !audioLoading && (
                  <button
                    type="button"
                    onClick={() => void handleRetryGeminiVoice()}
                    className="rounded-md border border-red-300 bg-white px-2.5 py-1 text-[11px] font-medium text-red-700 hover:bg-red-100 dark:border-red-800 dark:bg-ink-900 dark:text-red-300 dark:hover:bg-red-950/60"
                  >
                    Retry voice
                  </button>
                )}
              </div>
            )}

            {(generatingAudio && !audioScript) || (loadingSavedAudio && !audioScript) ? (
              <div className="space-y-5 rounded-2xl border border-paper-200 bg-white p-6 dark:border-ink-800 dark:bg-ink-900">
                <div className="flex items-center gap-4">
                  <SkeletonLine className="h-12 w-12 rounded-full" />
                  <div className="flex-1 space-y-2">
                    <SkeletonLine className="h-3 w-32" />
                    <SkeletonLine className="h-2 w-full rounded-full" />
                  </div>
                </div>
                <div className="flex h-10 items-center justify-center gap-1">
                  {WAVE_HEIGHTS.slice(0, 28).map((h, i) => (
                    <span
                      key={i}
                      className="study-wave-bar w-1 rounded-full bg-accent-600/60 dark:bg-emerald-400/60"
                      style={{ height: `${h * 0.8}px`, animationDelay: `${i * 45}ms` }}
                    />
                  ))}
                </div>
                <div className="text-center text-[11px] text-ink-500 dark:text-ink-400">
                  {loadingSavedAudio && !generatingAudio
                    ? 'Loading saved overview...'
                    : audioStage === 'voice'
                    ? 'Creating studio voice...'
                    : 'Reading your note and writing narration...'}
                </div>
              </div>
            ) : audioScript ? (
              <div className="space-y-4 rounded-2xl border border-paper-200 bg-white p-5 shadow-sm dark:border-ink-800 dark:bg-ink-900 sm:p-6">
                {audioUrl && (
                  <audio
                    ref={audioRef}
                    src={audioUrl}
                    preload="metadata"
                    className="hidden"
                    onPlay={() => {
                      setupAnalyser();
                      setSpeaking(true);
                      setPaused(false);
                    }}
                    onPause={() => {
                      if (!audioRef.current?.ended) {
                        setSpeaking(false);
                        setPaused(true);
                      }
                    }}
                    onEnded={() => {
                      setSpeaking(false);
                      setPaused(false);
                      setAudioProgress(1);
                      setActiveSegment(Math.max(0, audioSegments.length - 1));
                    }}
                    onTimeUpdate={(e) => {
                      const el = e.currentTarget;
                      if (!Number.isFinite(el.duration) || el.duration <= 0) return;
                      const ratio = Math.max(0, Math.min(1, el.currentTime / el.duration));
                      setAudioProgress(ratio);
                      setActiveSegment(
                        segmentIndexAtOffset(audioSegments, ratio * audioScript.length)
                      );
                    }}
                    onLoadedMetadata={(e) => {
                      const d = e.currentTarget.duration;
                      if (Number.isFinite(d) && d > 0) setAudioDuration(d);
                      e.currentTarget.playbackRate = speechRate;
                    }}
                    onError={() => {
                      setSpeaking(false);
                      setPaused(false);
                    }}
                  />
                )}
                <div className="flex flex-wrap items-center gap-3 sm:gap-4">
                  <div className="flex shrink-0 items-center gap-2 sm:gap-4">
                  <button
                    type="button"
                    onClick={toggleSpeech}
                    disabled={!audioReady}
                    aria-busy={audioLoading}
                    aria-label={
                      audioLoading
                        ? 'Loading voice audio'
                        : !audioReady
                        ? 'Voice unavailable'
                        : speaking
                        ? paused
                          ? 'Resume playback'
                          : 'Pause playback'
                        : 'Play overview'
                    }
                    title={
                      audioLoading
                        ? 'Preparing voice overview...'
                        : !audioReady
                        ? 'Voice audio is not ready'
                        : undefined
                    }
                    className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-accent-600 text-paper-50 shadow-sm transition-colors hover:bg-accent-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-600 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-emerald-500 dark:text-ink-950 dark:hover:bg-emerald-400"
                  >
                    {audioLoading ? (
                      <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
                    ) : speaking && !paused ? (
                      <Pause className="h-5 w-5 fill-current" aria-hidden="true" />
                    ) : (
                      <Play className="h-5 w-5 fill-current" aria-hidden="true" />
                    )}
                  </button>
                  <button
                    type="button"
                    disabled={!audioReady}
                    onClick={() => {
                      if (!audioReady || !audioUrl || !audioRef.current) return;
                      const el = audioRef.current;
                      el.currentTime = 0;
                      setAudioProgress(0);
                      setActiveSegment(0);
                      setupAnalyser();
                      void el.play().catch(() => {});
                    }}
                    aria-label="Restart from beginning"
                    title="Restart"
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-paper-200 text-ink-500 transition-colors hover:bg-paper-100 hover:text-ink-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-600 disabled:cursor-not-allowed disabled:opacity-40 dark:border-ink-800 dark:text-ink-400 dark:hover:bg-ink-800 dark:hover:text-paper-100"
                  >
                    <SkipBack className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                  </button>
                  </div>
                  {/* Mobile: inline waveform fills the space beside play/restart */}
                  {isMobile && (
                    <div
                      className="flex h-10 min-w-0 flex-1 items-center justify-center gap-[2px] overflow-hidden"
                      aria-hidden="true"
                    >
                      {WAVE_HEIGHTS.map((h, i) => (
                        <span
                          key={`m-${i}`}
                          ref={(el) => {
                            waveBarsRef.current[i] = el;
                          }}
                          className={`max-w-[4px] min-w-0 flex-1 rounded-full ${
                            speaking && !paused
                              ? 'bg-accent-600/80 dark:bg-emerald-400/80'
                              : 'bg-paper-300 dark:bg-ink-700'
                          }`}
                          style={{
                            height: `${Math.max(4, Math.round(h * 0.75))}px`,
                          }}
                        />
                      ))}
                    </div>
                  )}
                  <div className="min-w-0 flex-1 basis-full sm:basis-auto">
                    <div className="flex items-center justify-between gap-2 text-[11px] text-ink-500 dark:text-ink-400">
                      <span className="inline-flex items-center gap-1.5">
                        <Volume2 className="h-3 w-3 shrink-0" aria-hidden="true" />
                        <span className="truncate">Spoken overview</span>
                      </span>
                      <span className="shrink-0 whitespace-nowrap tabular-nums">
                        {formatDurationSeconds(audioElapsedSeconds)} /{' '}
                        {formatDurationSeconds(audioDisplayDuration)}
                      </span>
                    </div>
                    <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-paper-200 dark:bg-ink-800">
                      <div
                        className="h-full rounded-full bg-accent-600 transition-[width] duration-300 dark:bg-emerald-400"
                        style={{ width: `${Math.round(audioProgress * 100)}%` }}
                      />
                    </div>
                  </div>
                  <div
                    className="inline-flex w-full items-center justify-between gap-0.5 rounded-lg bg-paper-100 p-0.5 dark:bg-ink-800 sm:w-auto sm:justify-start"
                    role="group"
                    aria-label="Playback speed"
                  >
                    {SPEEDS.map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => handleRateChange(r)}
                        aria-pressed={speechRate === r}
                        aria-label={`Playback speed ${r}x`}
                        className={`flex-1 rounded-md px-2 py-1 text-[11px] tabular-nums transition-colors sm:flex-none ${
                          speechRate === r
                            ? 'bg-white font-semibold text-ink-900 shadow-sm dark:bg-ink-900 dark:text-paper-50'
                            : 'text-ink-500 hover:text-ink-900 dark:text-ink-400 dark:hover:text-paper-100'
                        }`}
                      >
                        {r}x
                      </button>
                    ))}
                  </div>
                </div>

                {!isMobile && (
                  <div className="flex h-10 items-center justify-center gap-[3px] overflow-hidden" aria-hidden="true">
                    {WAVE_HEIGHTS.map((h, i) => (
                      <span
                        key={i}
                        ref={(el) => {
                          waveBarsRef.current[i] = el;
                        }}
                        className={`w-1 rounded-full ${
                          speaking && !paused
                            ? 'bg-accent-600/80 dark:bg-emerald-400/80'
                            : 'bg-paper-300 dark:bg-ink-700'
                        }`}
                        style={{
                          height: `${Math.max(4, Math.round(h * 0.75))}px`,
                        }}
                      />
                    ))}
                  </div>
                )}

                <div
                  ref={transcriptRef}
                  className="space-y-1 rounded-xl border border-paper-200 bg-paper-50 p-2.5 dark:border-ink-800 dark:bg-ink-950 sm:max-h-72 sm:overflow-y-auto"
                >
                  {audioSegments.map((segment, i) => (
                    <button
                      key={i}
                      type="button"
                      data-study-segment={i}
                      onClick={() => jumpToSegment(i)}
                      aria-current={i === activeSegment ? 'true' : undefined}
                      className={`block w-full rounded-lg px-2.5 py-2 text-left text-[13px] leading-relaxed transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-600 ${
                        i === activeSegment
                          ? 'bg-accent-50 font-medium text-ink-950 dark:bg-accent-900/30 dark:text-paper-50'
                          : 'text-ink-600 hover:bg-paper-100 dark:text-paper-300 dark:hover:bg-ink-900'
                      }`}
                    >
                      {segment.text}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="space-y-4 rounded-2xl border border-dashed border-paper-300 bg-white/70 p-8 text-center dark:border-ink-700 dark:bg-ink-900/50">
                <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-accent-50 text-accent-600 dark:bg-accent-900/30 dark:text-emerald-400">
                  <Headphones className="h-6 w-6" aria-hidden="true" />
                </div>
                <div className="space-y-1">
                  <div className="text-sm font-semibold text-ink-900 dark:text-paper-100">
                    Listen to this note
                  </div>
                  <p className="mx-auto max-w-sm text-xs leading-relaxed text-ink-500 dark:text-ink-400">
                    Generate a natural spoken recap of &ldquo;{selectedNote?.title || 'this note'}&rdquo;
                    with a transcript you can click to jump around.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={generatingAudio || !selectedNote}
                  onClick={handleGenerateAudio}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-ink-900 px-4 text-xs font-medium text-paper-50 hover:bg-ink-800 disabled:opacity-50 dark:bg-paper-100 dark:text-ink-950"
                >
                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Generate audio overview</span>
                </button>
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
        onConfirm={() =>
          pendingDeleteCard ? handleDeleteCard(pendingDeleteCard.id) : Promise.resolve()
        }
        onCancel={() => setPendingDeleteCard(null)}
      />

      {shortcutsOpen && (
        <div className="fixed inset-0 z-[150] flex items-center justify-center p-4">
          <button
            type="button"
            aria-label="Close keyboard shortcuts"
            onClick={() => setShortcutsOpen(false)}
            className="animate-backdrop-in absolute inset-0 bg-ink-950/50 backdrop-blur-[2px]"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Study keyboard shortcuts"
            className="animate-dialog-in relative w-full max-w-md rounded-2xl border border-paper-200 bg-white p-5 text-xs shadow-2xl dark:border-ink-800 dark:bg-ink-900"
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 font-semibold text-ink-950 dark:text-paper-50">
                <Keyboard className="h-4 w-4 text-accent-600 dark:text-emerald-400" aria-hidden="true" />
                <span>Keyboard shortcuts</span>
              </div>
              <button
                type="button"
                onClick={() => setShortcutsOpen(false)}
                aria-label="Close shortcuts"
                className="flex h-7 w-7 items-center justify-center rounded-lg text-ink-400 hover:bg-paper-100 hover:text-ink-900 dark:hover:bg-ink-800 dark:hover:text-paper-100"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <div className="mt-4 space-y-1.5">
              {[
                [['Space', 'S'], 'Flip the current flashcard'],
                [['1'], 'Rate Again'],
                [['2'], 'Rate Good'],
                [['3'], 'Rate Easy'],
                [['←', '→'], 'Previous / next card (All cards mode)'],
                [['D'], 'Delete the current card'],
                [['A', 'B', 'C', 'D'], 'Answer a quiz question'],
                [['Enter'], 'Next quiz question / see results'],
                [['?'], 'Toggle this shortcut sheet'],
              ].map(([keys, description]) => (
                <div
                  key={description as string}
                  className="flex items-center justify-between gap-4 rounded-lg px-2 py-1.5 odd:bg-paper-50 dark:odd:bg-ink-950"
                >
                  <span className="text-ink-600 dark:text-paper-300">{description}</span>
                  <span className="flex shrink-0 items-center gap-1">
                    {(keys as string[]).map((key) => (
                      <KeyCap key={key}>{key}</KeyCap>
                    ))}
                  </span>
                </div>
              ))}
            </div>
            <p className="mt-4 text-[10px] leading-relaxed text-ink-400 dark:text-ink-500">
              Shortcuts are disabled while typing in an input. Press <KeyCap>Esc</KeyCap> to close
              this sheet.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
