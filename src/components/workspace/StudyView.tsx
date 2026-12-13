'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  CheckCircle2,
  GraduationCap,
  Headphones,
  HelpCircle,
  Layers,
  Loader2,
  Pause,
  Play,
  Plus,
  Send,
  Sparkles,
  Square,
  Trash2,
} from 'lucide-react';
import { Flashcard, Note } from '@/lib/types';
import { CustomSelect } from '@/components/ui/CustomSelect';

interface Props {
  notes: Note[];
  activeNoteId: string | null;
  onToast: (msg: string) => void;
}

interface QuizQuestion {
  question: string;
  options: string[];
  answerIndex: number;
  explanation?: string;
}

export function StudyView({ notes, activeNoteId, onToast }: Props) {
  const [tab, setTab] = useState<'flashcards' | 'quiz' | 'tutor' | 'audio'>('flashcards');
  const [selectedNoteId, setSelectedNoteId] = useState<string>(
    activeNoteId || notes.find((n) => !n.archived)?.id || ''
  );

  // Flashcards state
  const [cards, setCards] = useState<Flashcard[]>([]);
  const [loadingCards, setLoadingCards] = useState(true);
  const [reviewIdx, setReviewIdx] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [frontInput, setFrontInput] = useState('');
  const [backInput, setBackInput] = useState('');
  const [generatingCards, setGeneratingCards] = useState(false);

  // Quiz state
  const [questions, setQuestions] = useState<QuizQuestion[]>([]);
  const [answers, setAnswers] = useState<Record<number, number>>({});
  const [generatingQuiz, setGeneratingQuiz] = useState(false);

  // Tutor state
  const [tutorInput, setTutorInput] = useState('');
  const [tutorMessages, setTutorMessages] = useState<Array<{ role: 'user' | 'tutor'; text: string }>>([]);
  const [tutorBusy, setTutorBusy] = useState(false);

  // Audio Overview state
  const [audioScript, setAudioScript] = useState('');
  const [generatingAudio, setGeneratingAudio] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [speechRate, setSpeechRate] = useState(1);

  const availableNotes = useMemo(
    () => notes.filter((n) => !n.archived && !n.isPrivate),
    [notes]
  );

  const selectedNote = useMemo(
    () => availableNotes.find((n) => n.id === selectedNoteId) || availableNotes[0] || null,
    [availableNotes, selectedNoteId]
  );

  const loadCards = useCallback(async () => {
    setLoadingCards(true);
    try {
      const res = await fetch('/api/flashcards', { cache: 'no-store' });
      if (res.ok) {
        const data = (await res.json()) as { cards: Flashcard[] };
        setCards(data.cards || []);
      }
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

  const dueCards = useMemo(
    () => cards.filter((c) => c.nextReviewAt <= Date.now() + 3600 * 1000),
    [cards]
  );
  const deck = dueCards.length > 0 ? dueCards : cards;
  const currentCard = deck[reviewIdx % Math.max(1, deck.length)] || null;

  const handleAddCard = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!frontInput.trim() || !backInput.trim()) return;
    const res = await fetch('/api/flashcards', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        noteId: selectedNote?.id || null,
        front: frontInput.trim(),
        back: backInput.trim(),
      }),
    });
    if (res.ok) {
      const data = (await res.json()) as { cards: Flashcard[] };
      setCards((prev) => [...data.cards, ...prev]);
      setFrontInput('');
      setBackInput('');
      onToast('Flashcard saved');
    } else {
      onToast('Could not save flashcard');
    }
  };

  const handleRateCard = async (card: Flashcard, rating: 'again' | 'good' | 'easy') => {
    const res = await fetch(`/api/flashcards/${card.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rating }),
    });
    if (res.ok) {
      const updated = (await res.json()) as {
        easeFactor: number;
        intervalDays: number;
        nextReviewAt: number;
      };
      setCards((prev) =>
        prev.map((c) => (c.id === card.id ? { ...c, ...updated } : c))
      );
      setFlipped(false);
      setReviewIdx((i) => i + 1);
      onToast(
        rating === 'again'
          ? 'Scheduled for review again tomorrow'
          : `Next review in ${updated.intervalDays} day(s)`
      );
    }
  };

  const handleDeleteCard = async (id: string) => {
    const res = await fetch(`/api/flashcards/${id}`, { method: 'DELETE' });
    if (res.ok) {
      setCards((prev) => prev.filter((c) => c.id !== id));
      onToast('Flashcard deleted');
    }
  };

  const handleGenerateFlashcards = async () => {
    if (!selectedNote) {
      onToast('Select an unlocked note first.');
      return;
    }
    setGeneratingCards(true);
    try {
      const res = await fetch('/api/ai/study', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'flashcards', note: selectedNote }),
      });
      const data = (await res.json()) as {
        cards?: Array<{ front: string; back: string }>;
        error?: string;
      };
      if (!res.ok || !data.cards?.length) {
        onToast(data.error || 'Could not generate flashcards.');
        return;
      }
      const saveRes = await fetch('/api/flashcards', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ noteId: selectedNote.id, cards: data.cards }),
      });
      if (saveRes.ok) {
        const saved = (await saveRes.json()) as { cards: Flashcard[] };
        setCards((prev) => [...saved.cards, ...prev]);
        onToast(`Created ${saved.cards.length} flashcard(s) from "${selectedNote.title || 'Untitled'}"`);
      }
    } finally {
      setGeneratingCards(false);
    }
  };

  const handleGenerateQuiz = async () => {
    if (!selectedNote) {
      onToast('Select an unlocked note first.');
      return;
    }
    setGeneratingQuiz(true);
    setAnswers({});
    try {
      const res = await fetch('/api/ai/study', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'quiz', note: selectedNote }),
      });
      const data = (await res.json()) as { questions?: QuizQuestion[]; error?: string };
      if (!res.ok || !data.questions?.length) {
        onToast(data.error || 'Could not generate quiz.');
      } else {
        setQuestions(data.questions);
      }
    } finally {
      setGeneratingQuiz(false);
    }
  };

  const handleAskTutor = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedNote || tutorBusy) return;
    const q = tutorInput.trim() || 'Quiz me on the key idea from this note.';
    setTutorMessages((prev) => [...prev, { role: 'user', text: q }]);
    setTutorInput('');
    setTutorBusy(true);
    try {
      const res = await fetch('/api/ai/study', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'tutor', note: selectedNote, question: q }),
      });
      const data = (await res.json()) as { reply?: string; error?: string };
      setTutorMessages((prev) => [
        ...prev,
        { role: 'tutor', text: data.reply || data.error || 'Could not reach study tutor.' },
      ]);
    } finally {
      setTutorBusy(false);
    }
  };

  const handleGenerateAudio = async () => {
    if (!selectedNote) {
      onToast('Select an unlocked note first.');
      return;
    }
    setGeneratingAudio(true);
    try {
      const res = await fetch('/api/ai/study', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'audio_overview', note: selectedNote }),
      });
      const data = (await res.json()) as { script?: string; error?: string };
      if (!res.ok || !data.script) {
        onToast(data.error || 'Could not generate spoken overview.');
      } else {
        setAudioScript(data.script);
      }
    } finally {
      setGeneratingAudio(false);
    }
  };

  const toggleSpeak = () => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      onToast('Spoken playback is not supported in this browser.');
      return;
    }
    if (speaking) {
      window.speechSynthesis.cancel();
      setSpeaking(false);
      return;
    }
    if (!audioScript.trim()) return;
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(audioScript);
    utter.rate = speechRate;
    utter.onend = () => setSpeaking(false);
    utter.onerror = () => setSpeaking(false);
    setSpeaking(true);
    window.speechSynthesis.speak(utter);
  };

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
              <span className="text-ink-500">
                {dueCards.length} due for review &middot; {cards.length} total cards
              </span>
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

            {loadingCards ? (
              <div className="p-8 text-center text-ink-400">Loading flashcards...</div>
            ) : currentCard ? (
              <div className="p-6 r-panel bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-800 shadow-sm space-y-4">
                <div className="flex items-center justify-between text-[11px] text-ink-400">
                  <span>
                    Card {(reviewIdx % deck.length) + 1} of {deck.length}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleDeleteCard(currentCard.id)}
                    className="p-1 r-control hover:text-red-600"
                    aria-label="Delete flashcard"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div
                  onClick={() => setFlipped((f) => !f)}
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
                      onClick={() => handleRateCard(currentCard, 'again')}
                      className="h-8 px-3 r-control border border-red-300 dark:border-red-900 text-red-600 dark:text-red-400 font-medium"
                    >
                      Again (1d)
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRateCard(currentCard, 'good')}
                      className="h-8 px-3 r-control border border-paper-300 dark:border-ink-700 font-medium hover:bg-paper-100 dark:hover:bg-ink-800"
                    >
                      Good
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRateCard(currentCard, 'easy')}
                      className="h-8 px-3 r-control bg-accent-600 text-paper-50 font-medium"
                    >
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
            ) : (
              <div className="p-6 r-panel border border-dashed border-paper-300 dark:border-ink-700 text-center text-ink-500">
                No flashcards yet. Generate cards from any note above, add one below, or press <kbd className="font-mono px-1 bg-paper-200 dark:bg-ink-800 r-tag">Ctrl/Cmd+Shift+F</kbd> on a bullet line in the editor.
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
                className="h-8 px-2.5 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none"
              />
              <div className="flex gap-2">
                <input
                  type="text"
                  required
                  value={backInput}
                  onChange={(e) => setBackInput(e.target.value)}
                  placeholder="Back (answer)"
                  className="flex-1 h-8 px-2.5 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none"
                />
                <button
                  type="submit"
                  className="h-8 px-3 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 font-medium inline-flex items-center gap-1 shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add</span>
                </button>
              </div>
            </form>
          </div>
        )}

        {tab === 'quiz' && (
          <div className="space-y-4 text-xs">
            <div className="flex items-center justify-between">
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
                Click &ldquo;Generate Quiz&rdquo; to build a multiple-choice quiz from your note.
              </div>
            ) : (
              <div className="space-y-3">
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
                              onClick={() => setAnswers((prev) => ({ ...prev, [qi]: oi }))}
                              className={`p-2.5 r-control border text-left transition-colors ${cls}`}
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
                className="flex-1 h-8 px-3 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 focus:outline-none"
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
                  <span>Generate Overview</span>
                </button>
              </div>
            </div>

            {audioScript ? (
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
                  <div className="inline-flex items-center gap-1 bg-paper-100 dark:bg-ink-800 p-0.5 r-control">
                    {[0.9, 1, 1.25, 1.5].map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => setSpeechRate(r)}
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
    </div>
  );
}
