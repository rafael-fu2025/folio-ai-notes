'use client';

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowUp,
  AudioLines,
  Bold,
  BookOpen,
  Bug,
  Calendar,
  Check,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  Code2,
  Copy,
  Expand,
  ExternalLink,
  FileText,
  Folder,
  Gauge,
  GraduationCap,
  Heading2,
  Headphones,
  HelpCircle,
  History,
  ImagePlus,
  Italic,
  Layers,
  Lightbulb,
  Link2,
  List,
  ListTodo,
  Loader2,
  Maximize2,
  MessageSquarePlus,
  Mic,
  Minus,
  Monitor,
  MoreHorizontal,
  PanelLeft,
  Pause,
  Pencil,
  Pin,
  Play,
  Plus,
  Quote,
  Redo2,
  RotateCcw,
  Send,
  Shield,
  ShieldAlert,
  Shrink,
  SkipBack,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  Undo2,
  Unlock,
  Volume2,
  Wand2,
  X,
} from 'lucide-react';
import { ONBOARDING_MODEL_ICONS } from '@/lib/onboardingModelIcons';
import { sampleLiquidTransition, type PillRect } from '@/lib/liquidPillPath';
import { FOLIO_CHANGELOG, FOLIO_GITHUB_URL, type ChangelogTag } from '@/lib/changelog';
import { TurnstileWidget } from '@/components/auth/TurnstileWidget';

const CHANGELOG_TAG_STYLE: Record<ChangelogTag, { label: string; cls: string }> = {
  new: {
    label: 'New',
    cls: 'bg-accent-50 dark:bg-accent-900/40 text-accent-700 dark:text-emerald-300 border-accent-600/25',
  },
  improved: {
    label: 'Improved',
    cls: 'bg-paper-100 dark:bg-ink-800 text-ink-700 dark:text-paper-200 border-paper-300 dark:border-ink-700',
  },
  fix: {
    label: 'Fix',
    cls: 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-300/60 dark:border-amber-800',
  },
};

function GitHubMark({ className = 'w-3.5 h-3.5' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
      <path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.58.11.79-.25.79-.56 0-.28-.01-1.02-.02-2-3.2.7-3.88-1.54-3.88-1.54-.52-1.33-1.28-1.69-1.28-1.69-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.76 2.7 1.25 3.36.96.1-.75.4-1.25.73-1.54-2.56-.29-5.25-1.28-5.25-5.7 0-1.26.45-2.29 1.19-3.1-.12-.29-.52-1.47.11-3.06 0 0 .97-.31 3.18 1.18a11.05 11.05 0 0 1 5.79 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.77.11 3.06.74.81 1.19 1.84 1.19 3.1 0 4.43-2.7 5.41-5.27 5.69.41.36.78 1.06.78 2.14 0 1.55-.01 2.8-.01 3.18 0 .31.21.68.8.56A11.51 11.51 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z" />
    </svg>
  );
}

type TargetKey =
  | 'audioTab'
  | 'transcribeBtn'
  | 'highlightPhrase'
  | 'ctxBold'
  | 'noteImage'
  | 'imgShrink'
  | 'imgAlignCenter'
  | 'modelTrigger'
  | 'modelOption'
  | 'agentTrigger'
  | 'agentOption'
  | 'voiceInputBtn'
  | 'toolCard'
  | 'approveToolBtn'
  | 'navStudy'
  | 'flashcardCard'
  | 'flashcardEasy'
  | 'studyAudioTab'
  | 'audioPlayBtn';

interface DemoStep {
  id: string;
  label: string;
}

const DEMO_STEPS: DemoStep[] = [
  { id: 'audio', label: 'Audio & Live' },
  { id: 'format', label: 'Right-Click Format' },
  { id: 'image', label: 'Image Tools' },
  { id: 'model', label: 'Model & Voice' },
  { id: 'agent', label: 'Agent Tools' },
  { id: 'study', label: 'Study Mode' },
];

interface DemoModelOption {
  name: string;
  logo: string;
}

const DEMO_MODELS: DemoModelOption[] = [
  { name: 'DeepSeek V4.1 Flash', logo: ONBOARDING_MODEL_ICONS.deepseek },
  { name: 'Gemini 4 Hydrogen', logo: ONBOARDING_MODEL_ICONS.gemini },
  { name: 'GPT 6 Luna', logo: ONBOARDING_MODEL_ICONS.gpt },
  { name: 'GLM 5.3 Flash', logo: ONBOARDING_MODEL_ICONS.glm },
];

const AUDIO_WAVE_BASE = [
  8, 12, 16, 20, 14, 24, 30, 22, 34, 26, 38, 30, 42, 36, 44, 36, 42, 30, 38, 26, 34, 22, 30, 24,
  14, 20, 16, 12, 8,
];

const AUDIO_OVERVIEW_SEGMENTS = [
  'In Product Sync Q4, the team aligned on shipping mobile capture polish by Friday.',
  'Sarah will share the Q4 adoption metrics with design ahead of the Friday afternoon review.',
  'Both deliverables are tracked as action items with a follow-up review scheduled on your calendar.',
];

// True desktop display size (1320x800) scaled down cleanly in overview (~0.52x)
// so every UI component sits naturally without crowding, then zoomed in (~2.15x)
// to native clarity centered on the cursor.
const STAGE_WIDTH = 1320;
const STAGE_HEIGHT = 800;

interface Point {
  x: number;
  y: number;
}

function getTargetCenter(
  el: HTMLElement | null,
  stage: HTMLElement | null
): Point | null {
  if (!el || !stage) return null;
  let x = 0;
  let y = 0;
  let cur: HTMLElement | null = el;
  while (cur && cur !== stage) {
    x += cur.offsetLeft;
    y += cur.offsetTop;
    cur = cur.offsetParent as HTMLElement | null;
  }
  return {
    x: x + el.offsetWidth / 2,
    y: y + el.offsetHeight / 2,
  };
}

export function OnboardingDemoStage() {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const cameraPlaneRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const cursorRef = useRef<HTMLDivElement | null>(null);
  const cursorInnerRef = useRef<HTMLDivElement | null>(null);
  const vpSizeRef = useRef<{ w: number; h: number }>({ w: 760, h: 560 });
  const stepBarRef = useRef<HTMLDivElement | null>(null);
  const stepItemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const backdropPillRef = useRef<HTMLSpanElement | null>(null);
  const slotMainRefs = useRef<Array<SVGPathElement | null>>([null, null, null]);
  const slotSheenRefs = useRef<Array<SVGPathElement | null>>([null, null, null]);
  const prevPillRectRef = useRef<PillRect | null>(null);
  const currentPillRectRef = useRef<PillRect | null>(null);
  const animRafRef = useRef<number | null>(null);
  const startStepRef = useRef<number>(0);
  const rawId = useId().replace(/:/g, '');
  const liquidFillId = `folio-liquid-fill-${rawId}`;
  const liquidSheenId = `folio-liquid-sheen-${rawId}`;

  const targetRefs = useRef<Record<TargetKey, HTMLElement | null>>({
    audioTab: null,
    transcribeBtn: null,
    highlightPhrase: null,
    ctxBold: null,
    noteImage: null,
    imgShrink: null,
    imgAlignCenter: null,
    modelTrigger: null,
    modelOption: null,
    agentTrigger: null,
    agentOption: null,
    voiceInputBtn: null,
    toolCard: null,
    approveToolBtn: null,
    navStudy: null,
    flashcardCard: null,
    flashcardEasy: null,
    studyAudioTab: null,
    audioPlayBtn: null,
  });

  const setTargetRef = useCallback(
    (key: TargetKey) => (el: HTMLElement | null) => {
      targetRefs.current[key] = el;
    },
    []
  );

  // Scripted UI states matching the real Folio workspace
  const [workspaceView, setWorkspaceView] = useState<'notes' | 'study'>('notes');
  const [audioSource, setAudioSource] = useState<'mic' | 'meeting'>('mic');
  const [recording, setRecording] = useState(false);
  const [transcriptCount, setTranscriptCount] = useState(0);

  // Text highlight + right-click format states
  const [textHighlighted, setTextHighlighted] = useState(false);
  const [contextMenuOpen, setContextMenuOpen] = useState(false);
  const [boldOn, setBoldOn] = useState(false);

  // Embedded image formatting states
  const [imageSelected, setImageSelected] = useState(false);
  const [imageWidthPct, setImageWidthPct] = useState<100 | 70>(100);
  const [imageAlign, setImageAlign] = useState<'left' | 'center'>('left');

  // AI Assistant, model selector, voice dictation, and agentic tool calls
  const [modelOpen, setModelOpen] = useState(false);
  const [selectedModel, setSelectedModel] = useState<DemoModelOption>(DEMO_MODELS[0]);
  const [agentOpen, setAgentOpen] = useState(false);
  const [agentic, setAgentic] = useState(false);
  const [dictating, setDictating] = useState(false);
  const [composerText, setComposerText] = useState('');
  const [toolStage, setToolStage] = useState<'idle' | 'running' | 'approval' | 'approved'>('idle');
  const [summarized, setSummarized] = useState(false);

  // Study Mode (Flashcards + Audio Overview)
  const [studyTab, setStudyTab] = useState<'flashcards' | 'audio'>('flashcards');
  const [flashcardFlipped, setFlashcardFlipped] = useState(false);
  const [flashcardRated, setFlashcardRated] = useState(false);
  const [audioPlaying, setAudioPlaying] = useState(false);
  const [audioSegmentIdx, setAudioSegmentIdx] = useState(0);

  // Header panel switcher (Demo walkthrough / Changelog / Feedback & Requests)
  const [stageTab, setStageTab] = useState<'demo' | 'changelog' | 'feedback'>('demo');

  // Feedback form state
  const [fbKind, setFbKind] = useState<'feature' | 'feedback' | 'bug'>('feature');
  const [fbTitle, setFbTitle] = useState('');
  const [fbMessage, setFbMessage] = useState('');
  const [fbName, setFbName] = useState('');
  const [fbEmail, setFbEmail] = useState('');
  const [fbBusy, setFbBusy] = useState(false);
  const [fbErr, setFbErr] = useState<string | null>(null);
  const [fbSubmitted, setFbSubmitted] = useState(false);
  const [turnstileSiteKey, setTurnstileSiteKey] = useState<string | null>(null);
  const [fbTurnstileToken, setFbTurnstileToken] = useState('');
  const [fbTurnstileReset, setFbTurnstileReset] = useState(0);

  // Tour chrome
  const [activeStepIdx, setActiveStepIdx] = useState(0);
  const [hoveredTarget, setHoveredTarget] = useState<TargetKey | null>(null);
  const [clicking, setClicking] = useState(false);
  const [clickSeq, setClickSeq] = useState(0);
  const [clickKind, setClickKind] = useState<'left' | 'right'>('left');
  const [caption, setCaption] = useState('');
  const [cursorVisible, setCursorVisible] = useState(false);
  const [paused, setPaused] = useState(false);
  const [runSeed, setRunSeed] = useState(0);
  const [waveTick, setWaveTick] = useState(0);

  const effectivelyPaused = paused || stageTab !== 'demo';
  const pausedRef = useRef(effectivelyPaused);
  useEffect(() => {
    pausedRef.current = effectivelyPaused;
  }, [effectivelyPaused]);

  // Load Turnstile site key once when the Feedback tab is opened
  useEffect(() => {
    if (stageTab !== 'feedback' || turnstileSiteKey !== null) return;
    let cancelled = false;
    fetch('/api/auth/providers', { credentials: 'same-origin' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { turnstileSiteKey?: string | null } | null) => {
        if (!cancelled && data?.turnstileSiteKey) {
          setTurnstileSiteKey(data.turnstileSiteKey);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [stageTab, turnstileSiteKey]);

  const handleFeedbackSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFbErr(null);
    if (fbTitle.trim().length < 3) {
      setFbErr('Please enter a short summary (at least 3 characters).');
      return;
    }
    if (fbMessage.trim().length < 10) {
      setFbErr('Please share a bit more detail (at least 10 characters).');
      return;
    }
    if (turnstileSiteKey && !fbTurnstileToken) {
      setFbErr('Please complete the bot verification check before sending.');
      return;
    }
    setFbBusy(true);
    try {
      const res = await fetch('/api/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          kind: fbKind,
          title: fbTitle.trim(),
          message: fbMessage.trim(),
          name: fbName.trim(),
          email: fbEmail.trim(),
          turnstileToken: fbTurnstileToken || undefined,
        }),
      });
      const json = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      if (!res.ok || !json?.ok) {
        setFbErr(json?.error || 'Could not send your submission. Please try again.');
        if (turnstileSiteKey) {
          setFbTurnstileToken('');
          setFbTurnstileReset((k) => k + 1);
        }
        return;
      }
      setFbSubmitted(true);
      setFbTitle('');
      setFbMessage('');
      if (turnstileSiteKey) {
        setFbTurnstileToken('');
        setFbTurnstileReset((k) => k + 1);
      }
    } catch {
      setFbErr('Network error while submitting. Please try again.');
    } finally {
      setFbBusy(false);
    }
  };

  // Animate audio waves whenever live capture, voice dictation, or Audio Overview is active
  useEffect(() => {
    if ((!recording && !dictating && !audioPlaying) || effectivelyPaused) return;
    const id = setInterval(() => {
      setWaveTick((t) => t + 1);
    }, 95);
    return () => clearInterval(id);
  }, [recording, dictating, audioPlaying, effectivelyPaused]);

  const composerWaveLevels = [0, 1, 2, 3, 4, 5, 6].map((idx) => {
    if (!dictating) return 8;
    const phase = waveTick * 0.85 + idx * 0.9;
    return Math.round(28 + 64 * Math.abs(Math.sin(phase) * Math.cos(phase * 0.45 + idx)));
  });

  const transcriptWavePercent = recording
    ? Math.round(30 + 58 * Math.abs(Math.sin(waveTick * 0.65) * Math.cos(waveTick * 0.25)))
    : 4;

  // Analytical vector water-detach + unified liquid-glass choreography (direct DOM refs).
  useLayoutEffect(() => {
    const bar = stepBarRef.current;
    if (!bar) return;

    const measureActive = (): PillRect | null => {
      const item = stepItemRefs.current[activeStepIdx];
      if (!item) return null;
      const barRect = bar.getBoundingClientRect();
      const itemRect = item.getBoundingClientRect();
      return {
        x: itemRect.left - barRect.left,
        y: itemRect.top - barRect.top,
        width: itemRect.width,
        height: itemRect.height,
      };
    };

    const cancelAnim = () => {
      if (animRafRef.current !== null) {
        cancelAnimationFrame(animRafRef.current);
        animRafRef.current = null;
      }
    };

    const applyFrame = (frame: ReturnType<typeof sampleLiquidTransition>) => {
      const backdrop = backdropPillRef.current;
      if (backdrop) {
        backdrop.style.width = `${frame.backdropRect.width}px`;
        backdrop.style.height = `${frame.backdropRect.height}px`;
        backdrop.style.transform = `translate3d(${frame.backdropRect.x.toFixed(2)}px, ${frame.backdropRect.y.toFixed(2)}px, 0)`;
        backdrop.style.opacity = frame.backdropOpacity.toFixed(3);
      }

      for (let i = 0; i < 3; i += 1) {
        const main = slotMainRefs.current[i];
        const sheen = slotSheenRefs.current[i];
        const d = frame.paths[i];
        if (d) {
          if (main) {
            main.setAttribute('d', d);
            main.style.display = '';
          }
          if (sheen) {
            sheen.setAttribute('d', d);
            sheen.style.display = '';
          }
        } else {
          if (main) main.style.display = 'none';
          if (sheen) sheen.style.display = 'none';
        }
      }
    };

    const next = measureActive();
    if (!next) return;

    const reduceMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const prev = currentPillRectRef.current ?? prevPillRectRef.current;
    prevPillRectRef.current = next;

    const onResize = () => {
      if (animRafRef.current !== null) return;
      const rect = measureActive();
      if (!rect) return;
      applyFrame(sampleLiquidTransition(rect, rect, 1));
      currentPillRectRef.current = rect;
      prevPillRectRef.current = rect;
    };

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(onResize);
      ro.observe(bar);
    }
    window.addEventListener('resize', onResize);

    const cleanup = () => {
      cancelAnim();
      ro?.disconnect();
      window.removeEventListener('resize', onResize);
    };

    if (!prev || reduceMotion || Math.hypot(next.x - prev.x, next.y - prev.y) < 0.5) {
      cancelAnim();
      applyFrame(sampleLiquidTransition(next, next, 1));
      currentPillRectRef.current = next;
      return cleanup;
    }

    cancelAnim();

    const prevCx = prev.x + prev.width / 2;
    const prevCy = prev.y + prev.height / 2;
    const nextCx = next.x + next.width / 2;
    const nextCy = next.y + next.height / 2;
    const distance = Math.hypot(nextCx - prevCx, nextCy - prevCy);
    const duration = Math.min(980, Math.max(760, 680 + distance * 0.45));

    applyFrame(sampleLiquidTransition(prev, next, 0));
    const start = performance.now();

    const tick = (now: number) => {
      const t = Math.min(1, Math.max(0, (now - start) / duration));
      if (t >= 1) {
        animRafRef.current = null;
        applyFrame(sampleLiquidTransition(next, next, 1));
        currentPillRectRef.current = next;
        return;
      }
      const frame = sampleLiquidTransition(prev, next, t);
      applyFrame(frame);
      currentPillRectRef.current = frame.headRect;
      animRafRef.current = requestAnimationFrame(tick);
    };

    animRafRef.current = requestAnimationFrame(tick);
    return cleanup;
  }, [activeStepIdx]);

  // Measure the outer viewport so camera centering & base fit scale stay exact
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const update = () => {
      if (el.clientWidth > 0 && el.clientHeight > 0) {
        vpSizeRef.current = { w: el.clientWidth, h: el.clientHeight };
      }
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Unified rAF spring loop: cursor movement + cursor-centered camera zoom & pan
  useEffect(() => {
    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (reducedMotion) {
      setWorkspaceView('notes');
      setAudioSource('meeting');
      setRecording(false);
      setTranscriptCount(2);
      setBoldOn(true);
      setImageWidthPct(70);
      setImageAlign('center');
      setSelectedModel(DEMO_MODELS[1]);
      setAgentic(true);
      setToolStage('approved');
      setSummarized(true);
      setCursorVisible(false);
      const { w, h } = vpSizeRef.current;
      const baseScale = Math.min((w - 72) / STAGE_WIDTH, (h - 48) / STAGE_HEIGHT, 0.72);
      const tx = w / 2 - (STAGE_WIDTH / 2) * baseScale;
      const ty = h / 2 - (STAGE_HEIGHT / 2) * baseScale;
      if (cameraPlaneRef.current) {
        cameraPlaneRef.current.style.transform = `translate3d(${tx}px, ${ty}px, 0) scale(${baseScale})`;
      }
      return;
    }

    let cancelled = false;
    let rafId = 0;

    // Cursor spring state (in stage layout coordinates)
    const goal = { x: STAGE_WIDTH / 2, y: STAGE_HEIGHT / 2 };
    const shown = { x: goal.x, y: goal.y, vx: 0, vy: 0 };
    const CURSOR_SPRING = 210;
    const CURSOR_DAMPING = 2 * Math.sqrt(CURSOR_SPRING) * 0.84;

    // Camera spring state: camZoom (1.0 = overview, >1 = zoomed), followCursor (0..1)
    const cam = {
      zoom: 1,
      zoomV: 0,
      targetZoom: 1,
      follow: 0,
      followV: 0,
      targetFollow: 0,
      x: STAGE_WIDTH / 2,
      y: STAGE_HEIGHT / 2,
      vx: 0,
      vy: 0,
    };
    const CAM_SPRING = 95;
    const CAM_DAMPING = 2 * Math.sqrt(CAM_SPRING) * 0.92;

    interface ActiveMove {
      from: Point;
      to: () => Point;
      t0: number;
      dur: number;
      nx: number;
      ny: number;
      b1: number;
      b2: number;
      done: () => void;
    }
    let activeMove: ActiveMove | null = null;
    const waiters: Array<{ at: number; done: () => void }> = [];
    let clock = 0;
    let last = performance.now();

    const frame = (now: number) => {
      if (cancelled) return;
      const dt = Math.min(now - last, 48);
      last = now;

      if (!pausedRef.current) {
        clock += dt;

        if (activeMove) {
          const p = Math.min((clock - activeMove.t0) / activeMove.dur, 1);
          const u = Math.pow(p, 0.82);
          const e = u * u * u * (u * (u * 6 - 15) + 10);
          const to = activeMove.to();
          const side =
            3 * (1 - e) * (1 - e) * e * activeMove.b1 +
            3 * (1 - e) * e * e * activeMove.b2;
          goal.x = activeMove.from.x + (to.x - activeMove.from.x) * e + activeMove.nx * side;
          goal.y = activeMove.from.y + (to.y - activeMove.from.y) * e + activeMove.ny * side;
          if (p === 1) {
            const done = activeMove.done;
            activeMove = null;
            done();
          }
        }

        const hops = Math.ceil(dt / 12);
        const h = dt / hops / 1000;
        for (let i = 0; i < hops; i++) {
          shown.vx += (CURSOR_SPRING * (goal.x - shown.x) - CURSOR_DAMPING * shown.vx) * h;
          shown.vy += (CURSOR_SPRING * (goal.y - shown.y) - CURSOR_DAMPING * shown.vy) * h;
          shown.x += shown.vx * h;
          shown.y += shown.vy * h;

          cam.zoomV += (CAM_SPRING * (cam.targetZoom - cam.zoom) - CAM_DAMPING * cam.zoomV) * h;
          cam.zoom += cam.zoomV * h;
          cam.followV += (CAM_SPRING * (cam.targetFollow - cam.follow) - CAM_DAMPING * cam.followV) * h;
          cam.follow += cam.followV * h;

          const desiredCamX = STAGE_WIDTH / 2 + (shown.x - STAGE_WIDTH / 2) * cam.follow;
          const desiredCamY = STAGE_HEIGHT / 2 + (shown.y - STAGE_HEIGHT / 2) * cam.follow;
          cam.vx += (CAM_SPRING * (desiredCamX - cam.x) - CAM_DAMPING * cam.vx) * h;
          cam.vy += (CAM_SPRING * (desiredCamY - cam.y) - CAM_DAMPING * cam.vy) * h;
          cam.x += cam.vx * h;
          cam.y += cam.vy * h;
        }

        const tx =
          shown.x +
          Math.sin(clock / 830 + 1.1) * 0.9 +
          Math.sin(clock / 310 + 3.8) * 0.35;
        const ty =
          shown.y +
          Math.cos(clock / 980 + 0.5) * 0.85 +
          Math.sin(clock / 370 + 2.1) * 0.35;

        if (cursorRef.current) {
          cursorRef.current.style.transform = `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0)`;
        }
        if (cursorInnerRef.current) {
          const { w, h } = vpSizeRef.current;
          const baseScale = Math.max(
            0.32,
            Math.min((w - 72) / STAGE_WIDTH, (h - 48) / STAGE_HEIGHT, 0.72)
          );
          const totalScale = baseScale * cam.zoom;
          const invScale = 1 / Math.max(0.65, Math.pow(totalScale, 0.72));
          cursorInnerRef.current.style.transform = `scale(${invScale.toFixed(3)})`;
        }

        for (let i = waiters.length - 1; i >= 0; i--) {
          if (waiters[i].at <= clock) {
            waiters.splice(i, 1)[0].done();
          }
        }
      }

      if (cameraPlaneRef.current) {
        const { w, h } = vpSizeRef.current;
        const baseScale = Math.max(
          0.32,
          Math.min((w - 72) / STAGE_WIDTH, (h - 48) / STAGE_HEIGHT, 0.72)
        );
        const totalScale = baseScale * cam.zoom;
        const panX = w / 2 - cam.x * totalScale;
        const panY = h / 2 - cam.y * totalScale;
        cameraPlaneRef.current.style.transform = `translate3d(${panX.toFixed(2)}px, ${panY.toFixed(2)}px, 0) scale(${totalScale.toFixed(4)})`;
      }

      rafId = requestAnimationFrame(frame);
    };

    const sleep = (ms: number) =>
      new Promise<void>((resolve) => {
        waiters.push({ at: clock + ms, done: resolve });
      });

    const glideTo = (getPoint: () => Point, dur = 600) =>
      new Promise<void>((resolve) => {
        const from = { x: goal.x, y: goal.y };
        const target = getPoint();
        const dx = target.x - from.x;
        const dy = target.y - from.y;
        const dist = Math.hypot(dx, dy) || 1;
        const arc = Math.min(dist * 0.14, 44) * (dx >= 0 ? -1 : 1);
        activeMove = {
          from,
          to: getPoint,
          t0: clock,
          dur,
          nx: -dy / dist,
          ny: dx / dist,
          b1: arc,
          b2: arc * 0.55,
          done: resolve,
        };
      });

    const pointFor = (key: TargetKey, fallback: Point): Point =>
      getTargetCenter(targetRefs.current[key], stageRef.current) ?? fallback;

    const setCameraZoom = (zoom: number) => {
      cam.targetZoom = zoom;
      cam.targetFollow = zoom > 1.02 ? 1 : 0;
    };

    const clickTarget = async (
      key: TargetKey,
      fallback: Point,
      onPress: () => void,
      kind: 'left' | 'right' = 'left'
    ) => {
      if (cancelled) return;
      await glideTo(() => pointFor(key, fallback), 140);
      if (cancelled) return;
      setHoveredTarget(key);
      await sleep(110);
      if (cancelled) return;
      setClickKind(kind);
      setClicking(true);
      setClickSeq((s) => s + 1);
      await sleep(120);
      if (cancelled) return;
      onPress();
      await sleep(150);
      if (cancelled) return;
      setClicking(false);
      setHoveredTarget(null);
    };

    const seedStateForStep = (stepIdx: number) => {
      setWorkspaceView(stepIdx >= 5 ? 'notes' : 'notes');
      setAudioSource(stepIdx >= 1 ? 'meeting' : 'mic');
      setRecording(false);
      setTranscriptCount(stepIdx >= 1 ? 2 : 0);
      setTextHighlighted(false);
      setContextMenuOpen(false);
      setBoldOn(stepIdx >= 2);
      setImageSelected(false);
      setImageWidthPct(stepIdx >= 3 ? 70 : 100);
      setImageAlign(stepIdx >= 3 ? 'center' : 'left');
      setModelOpen(false);
      setSelectedModel(stepIdx >= 4 ? DEMO_MODELS[1] : DEMO_MODELS[0]);
      setAgentOpen(false);
      setAgentic(stepIdx >= 4);
      setDictating(false);
      setComposerText(stepIdx === 4 ? 'Extract action items & schedule review' : '');
      setToolStage(stepIdx >= 5 ? 'approved' : 'idle');
      setSummarized(stepIdx >= 5);
      setStudyTab('flashcards');
      setFlashcardFlipped(false);
      setFlashcardRated(false);
      setAudioPlaying(false);
      setAudioSegmentIdx(0);
      setHoveredTarget(null);
      setCaption('');
      setClickSeq(0);
      setCameraZoom(1);
    };

    const runTour = async () => {
      let firstRun = true;
      let startAt = startStepRef.current;
      startStepRef.current = 0;

      while (!cancelled) {
        seedStateForStep(startAt);
        setActiveStepIdx(startAt);
        if (firstRun) {
          goal.x = shown.x = STAGE_WIDTH * 0.5;
          goal.y = shown.y = STAGE_HEIGHT * 0.5;
          firstRun = false;
        } else {
          await glideTo(() => ({ x: STAGE_WIDTH * 0.5, y: STAGE_HEIGHT * 0.5 }), 620);
        }
        setCursorVisible(true);
        await sleep(startAt === 0 ? 1150 : 350);
        if (cancelled) break;

        // ── Step 0: Audio Input & Live Transcription ──────────────────────
        if (startAt <= 0) {
          setActiveStepIdx(0);
          setCaption('Capture tab or device audio');
          setCameraZoom(2.15);
          await glideTo(() => pointFor('audioTab', { x: 420, y: 635 }), 650);
          await clickTarget('audioTab', { x: 420, y: 635 }, () => setAudioSource('meeting'));
          await sleep(420);
          if (cancelled) break;

          setCaption('Live audio input & wave');
          await glideTo(() => pointFor('transcribeBtn', { x: 740, y: 24 }), 680);
          await clickTarget('transcribeBtn', { x: 740, y: 24 }, () => setRecording(true));
          await sleep(620);
          setCaption('Timestamped raw transcript');
          setCameraZoom(1.0);
          await sleep(340);
          setTranscriptCount(1);
          await sleep(650);
          setTranscriptCount(2);
          await sleep(520);
          setRecording(false);
          if (cancelled) break;
        }

        // ── Step 1: Highlight Text + Right-Click Context Menu Formatting ──
        if (startAt <= 1) {
          setActiveStepIdx(1);
          setCaption('Highlight text & right-click');
          setCameraZoom(2.15);
          await glideTo(() => pointFor('highlightPhrase', { x: 470, y: 215 }), 600);
          setTextHighlighted(true);
          await sleep(360);
          await clickTarget(
            'highlightPhrase',
            { x: 470, y: 215 },
            () => setContextMenuOpen(true),
            'right'
          );
          await sleep(420);
          if (cancelled) break;

          setCaption('Format directly from context menu');
          await glideTo(() => pointFor('ctxBold', { x: 540, y: 310 }), 420);
          await clickTarget('ctxBold', { x: 540, y: 310 }, () => {
            setBoldOn(true);
            setContextMenuOpen(false);
            setTextHighlighted(false);
          });
          await sleep(620);
          if (cancelled) break;
        }

        // ── Step 2: Format Inserted Images (Floating Image Toolbar) ───────
        if (startAt <= 2) {
          setActiveStepIdx(2);
          setCaption('Click any inserted image');
          setCameraZoom(2.0);
          await glideTo(() => pointFor('noteImage', { x: 560, y: 420 }), 620);
          await clickTarget('noteImage', { x: 560, y: 420 }, () => setImageSelected(true));
          await sleep(420);
          if (cancelled) break;

          setCaption('Resize & align inline');
          await glideTo(() => pointFor('imgShrink', { x: 455, y: 315 }), 460);
          await clickTarget('imgShrink', { x: 455, y: 315 }, () => setImageWidthPct(70));
          await sleep(420);
          if (cancelled) break;

          await glideTo(() => pointFor('imgAlignCenter', { x: 555, y: 315 }), 360);
          await clickTarget('imgAlignCenter', { x: 555, y: 315 }, () => setImageAlign('center'));
          await sleep(650);
          setImageSelected(false);
          if (cancelled) break;
        }

        // ── Step 3: Model Selector + Agent Mode + Voice Dictation ─────────
        if (startAt <= 3) {
          setActiveStepIdx(3);
          setCaption('Switch AI model');
          setCameraZoom(2.15);
          await glideTo(() => pointFor('modelTrigger', { x: 1060, y: 755 }), 720);
          await clickTarget('modelTrigger', { x: 1060, y: 755 }, () => setModelOpen(true));
          await sleep(320);
          await glideTo(() => pointFor('modelOption', { x: 1080, y: 625 }), 400);
          await clickTarget('modelOption', { x: 1080, y: 625 }, () => {
            setSelectedModel(DEMO_MODELS[1]);
            setModelOpen(false);
          });
          await sleep(420);
          if (cancelled) break;

          setCaption('Enable Agent mode');
          await glideTo(() => pointFor('agentTrigger', { x: 1200, y: 755 }), 420);
          await clickTarget('agentTrigger', { x: 1200, y: 755 }, () => setAgentOpen(true));
          await sleep(300);
          await glideTo(() => pointFor('agentOption', { x: 1180, y: 650 }), 380);
          await clickTarget('agentOption', { x: 1180, y: 650 }, () => {
            setAgentic(true);
            setAgentOpen(false);
          });
          await sleep(340);

          setCaption('Voice input with live wave');
          await glideTo(() => pointFor('voiceInputBtn', { x: 1255, y: 755 }), 380);
          await clickTarget('voiceInputBtn', { x: 1255, y: 755 }, () => setDictating(true));
          await sleep(480);
          setComposerText('Extract action items & schedule review');
          await sleep(760);
          setDictating(false);
          if (cancelled) break;
        }

        // ── Step 4: Agentic Tool Calls & Safe Write Approval ──────────────
        if (startAt <= 4) {
          setActiveStepIdx(4);
          setCaption('Agentic workspace tool calls');
          setCameraZoom(2.05);
          setToolStage('running');
          await sleep(120);
          await glideTo(() => pointFor('toolCard', { x: 1120, y: 390 }), 600);
          await sleep(520);
          if (cancelled) break;

          setToolStage('approval');
          setCaption('Review & approve write actions');
          await sleep(420);
          await glideTo(() => pointFor('approveToolBtn', { x: 1065, y: 485 }), 360);
          await clickTarget('approveToolBtn', { x: 1065, y: 485 }, () => {
            setToolStage('approved');
            setSummarized(true);
            setComposerText('');
          });
          await sleep(460);
          setCameraZoom(1.0);
          setCaption('Note & calendar updated');
          await sleep(980);
          if (cancelled) break;
        }

        // ── Step 5: Seamless Transition to Study Mode (Flashcards + Audio) ─
        if (startAt <= 5) {
          setActiveStepIdx(5);
          setCaption('Switch to Study Mode');
          setCameraZoom(2.0);
          await glideTo(() => pointFor('navStudy', { x: 112, y: 92 }), 640);
          await clickTarget('navStudy', { x: 112, y: 92 }, () => {
            setWorkspaceView('study');
            setStudyTab('flashcards');
          });
          await sleep(520);
          if (cancelled) break;

          // Flashcard flip & spaced-repetition rating
          setCaption('Flip & rate AI flashcards');
          setCameraZoom(1.75);
          await glideTo(() => pointFor('flashcardCard', { x: 590, y: 430 }), 620);
          await clickTarget('flashcardCard', { x: 590, y: 430 }, () => setFlashcardFlipped(true));
          await sleep(720);
          if (cancelled) break;

          await glideTo(() => pointFor('flashcardEasy', { x: 700, y: 560 }), 420);
          await clickTarget('flashcardEasy', { x: 700, y: 560 }, () => setFlashcardRated(true));
          await sleep(620);
          if (cancelled) break;

          // Audio Overview tab + centered waveform playback
          setCaption('Open Audio Overview');
          setCameraZoom(1.95);
          await glideTo(() => pointFor('studyAudioTab', { x: 730, y: 158 }), 580);
          await clickTarget('studyAudioTab', { x: 730, y: 158 }, () => setStudyTab('audio'));
          await sleep(420);
          if (cancelled) break;

          setCaption('Play Gemini Audio Overview');
          await glideTo(() => pointFor('audioPlayBtn', { x: 350, y: 280 }), 540);
          await clickTarget('audioPlayBtn', { x: 350, y: 280 }, () => {
            setAudioPlaying(true);
            setAudioSegmentIdx(0);
          });
          await sleep(560);
          setCameraZoom(1.0);
          setCaption('Spoken recap with synced transcript');
          await sleep(950);
          setAudioSegmentIdx(1);
          await sleep(1100);
          setAudioSegmentIdx(2);
          await sleep(1050);
          setAudioPlaying(false);
          setCaption('Ready for your notes');
          await sleep(750);
          setCaption('');
          // Seamlessly fade back to Notes before restarting loop
          setWorkspaceView('notes');
          await sleep(400);
        }

        startAt = 0;
      }
    };

    rafId = requestAnimationFrame(frame);
    void runTour();

    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
    };
  }, [runSeed]);

  const jumpToStep = (idx: number) => {
    startStepRef.current = idx;
    setActiveStepIdx(idx);
    setPaused(false);
    setRunSeed((s) => s + 1);
  };

  const audioProgressPct = !audioPlaying
    ? 0
    : audioSegmentIdx === 0
    ? 28
    : audioSegmentIdx === 1
    ? 64
    : 90;
  const audioElapsedText = !audioPlaying
    ? '0:00'
    : audioSegmentIdx === 0
    ? '0:36'
    : audioSegmentIdx === 1
    ? '1:22'
    : '1:55';

  return (
    <div className="hidden lg:flex flex-col justify-between h-full min-h-0 p-8 xl:p-10 bg-paper-100 dark:bg-ink-950 border-r border-paper-200 dark:border-ink-800 relative overflow-hidden select-none">
      {/* Subtle ambient glow (no dots) */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
        <div className="absolute -top-36 -left-24 h-[28rem] w-[28rem] rounded-full bg-accent-600/10 dark:bg-accent-600/15 blur-3xl" />
        <div className="absolute -bottom-36 -right-24 h-[28rem] w-[28rem] rounded-full bg-paper-300/60 dark:bg-accent-900/20 blur-3xl" />
      </div>

      {/* Top brand bar with creator subtitle, Changelog & Feedback tabs, GitHub link, and demo controls */}
      <div className="relative z-20 flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2.5 shrink-0">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/logo-light.png"
            alt="Folio logo"
            className="w-8 h-8 object-contain dark:hidden"
          />
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/logo-dark.png"
            alt=""
            aria-hidden="true"
            className="hidden dark:block w-8 h-8 object-contain"
          />
          <div className="leading-tight">
            <div className="text-sm font-semibold tracking-tight text-ink-950 dark:text-paper-50">
              Folio
            </div>
            <div className="text-[10.5px] text-ink-500 dark:text-ink-400">
              by Rafael Udtohan
            </div>
          </div>
        </div>

        {/* Center/Right Navigation Tabs + GitHub + Playback */}
        <div className="flex items-center gap-1.5 flex-wrap">
          <div
            role="tablist"
            aria-label="Folio overview tabs"
            className="inline-flex items-center p-0.5 r-control border border-paper-300/80 dark:border-ink-700 bg-white/80 dark:bg-ink-900/80 backdrop-blur-sm text-[11px]"
          >
            <button
              type="button"
              role="tab"
              aria-selected={stageTab === 'demo'}
              onClick={() => setStageTab('demo')}
              className={`h-6 px-2.5 r-tag inline-flex items-center gap-1 transition-colors ${
                stageTab === 'demo'
                  ? 'bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 font-medium shadow-sm'
                  : 'text-ink-600 dark:text-paper-300 hover:text-ink-950 dark:hover:text-paper-50'
              }`}
            >
              <Sparkles className="w-3 h-3" />
              <span>Preview</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={stageTab === 'changelog'}
              onClick={() => setStageTab('changelog')}
              className={`h-6 px-2.5 r-tag inline-flex items-center gap-1 transition-colors ${
                stageTab === 'changelog'
                  ? 'bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 font-medium shadow-sm'
                  : 'text-ink-600 dark:text-paper-300 hover:text-ink-950 dark:hover:text-paper-50'
              }`}
            >
              <History className="w-3 h-3" />
              <span>Changelog</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={stageTab === 'feedback'}
              onClick={() => {
                setStageTab('feedback');
                setFbErr(null);
              }}
              className={`h-6 px-2.5 r-tag inline-flex items-center gap-1 transition-colors ${
                stageTab === 'feedback'
                  ? 'bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 font-medium shadow-sm'
                  : 'text-ink-600 dark:text-paper-300 hover:text-ink-950 dark:hover:text-paper-50'
              }`}
            >
              <MessageSquarePlus className="w-3 h-3" />
              <span>Feedback</span>
            </button>
          </div>

          <a
            href={FOLIO_GITHUB_URL}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="View Folio on GitHub"
            title="View Folio on GitHub"
            className="h-7 w-7 r-control border border-paper-300/80 dark:border-ink-700 bg-white/90 dark:bg-ink-900/90 backdrop-blur-sm text-ink-700 dark:text-paper-200 hover:bg-white dark:hover:bg-ink-800 hover:text-ink-950 dark:hover:text-paper-50 flex items-center justify-center transition-colors"
          >
            <GitHubMark className="w-3.5 h-3.5" />
          </a>

          {stageTab === 'demo' && (
            <>
              <button
                type="button"
                onClick={() => setPaused((p) => !p)}
                aria-label={paused ? 'Play walkthrough' : 'Pause walkthrough'}
                className="h-7 px-2.5 r-control border border-paper-300/80 dark:border-ink-700 bg-white/90 dark:bg-ink-900/90 backdrop-blur-sm text-[11px] text-ink-700 dark:text-paper-200 hover:bg-white dark:hover:bg-ink-800 inline-flex items-center gap-1 transition-colors"
              >
                {paused ? <Play className="w-3 h-3" /> : <Pause className="w-3 h-3" />}
                <span>{paused ? 'Play' : 'Pause'}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  startStepRef.current = 0;
                  setPaused(false);
                  setRunSeed((s) => s + 1);
                }}
                aria-label="Replay walkthrough"
                className="h-7 w-7 r-control border border-paper-300/80 dark:border-ink-700 bg-white/90 dark:bg-ink-900/90 backdrop-blur-sm text-ink-700 dark:text-paper-200 hover:bg-white dark:hover:bg-ink-800 flex items-center justify-center transition-colors"
              >
                <RotateCcw className="w-3 h-3" />
              </button>
            </>
          )}
        </div>
      </div>

      {/* Main Content Area: seamlessly switches between Demo Stage, Changelog, and Feedback */}
      <div className="relative z-10 flex-1 min-h-0 -mx-8 xl:-mx-10 my-2 overflow-hidden">
      {/* Full-column camera viewport */}
      <div
        ref={viewportRef}
        aria-hidden={stageTab !== 'demo'}
        className={`absolute inset-0 overflow-hidden transition-opacity duration-250 ${
          stageTab === 'demo' ? 'opacity-100' : 'opacity-0 pointer-events-none'
        }`}
      >
        <div
          ref={cameraPlaneRef}
          style={{
            width: STAGE_WIDTH,
            height: STAGE_HEIGHT,
            transformOrigin: '0 0',
            willChange: 'transform',
          }}
          className="absolute left-0 top-0"
        >
          {/* Full-proportion Folio Workspace Replica */}
          <div
            ref={stageRef}
            style={{ width: STAGE_WIDTH, height: STAGE_HEIGHT }}
            className="relative flex rounded-2xl border border-paper-300/90 dark:border-ink-700/90 bg-paper-50 dark:bg-ink-950 text-ink-900 dark:text-paper-100 shadow-2xl shadow-ink-900/12 dark:shadow-black/60 overflow-hidden"
          >
            {/* Left sidebar (real w-56 width with Views + Notebooks) */}
            <div className="w-56 shrink-0 border-r border-paper-200 dark:border-ink-800 bg-paper-100/70 dark:bg-ink-900/70 p-3 flex flex-col justify-between text-xs">
              <div className="space-y-4">
                <div className="space-y-1">
                  <div className="px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-ink-500 dark:text-ink-400">
                    Workspace
                  </div>
                  <div
                    className={`px-2.5 py-1.5 r-control flex items-center gap-2 transition-colors ${
                      workspaceView === 'notes'
                        ? 'bg-white dark:bg-ink-800 border border-paper-200 dark:border-ink-700 font-medium text-ink-950 dark:text-paper-50 shadow-sm'
                        : 'text-ink-600 dark:text-ink-400'
                    }`}
                  >
                    <FileText className="w-3.5 h-3.5 shrink-0" />
                    <span>All Notes</span>
                  </div>
                  <div
                    ref={setTargetRef('navStudy')}
                    className={`px-2.5 py-1.5 r-control flex items-center justify-between gap-2 transition-colors ${
                      workspaceView === 'study'
                        ? 'bg-white dark:bg-ink-800 border border-paper-200 dark:border-ink-700 font-medium text-accent-700 dark:text-emerald-300 shadow-sm'
                        : hoveredTarget === 'navStudy'
                        ? 'bg-white/80 dark:bg-ink-800/80 text-ink-950 dark:text-paper-50 font-medium'
                        : 'text-ink-600 dark:text-ink-400'
                    }`}
                  >
                    <span className="inline-flex items-center gap-2">
                      <GraduationCap className="w-3.5 h-3.5 shrink-0" />
                      <span>Study</span>
                    </span>
                    <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-accent-50 dark:bg-accent-900/40 text-accent-700 dark:text-emerald-300 font-medium">
                      {flashcardRated ? '3' : '4'}
                    </span>
                  </div>
                  <div className="px-2.5 py-1.5 r-control flex items-center gap-2 text-ink-600 dark:text-ink-400">
                    <CheckSquare className="w-3.5 h-3.5 shrink-0" />
                    <span>Tasks</span>
                  </div>
                  <div className="px-2.5 py-1.5 r-control flex items-center gap-2 text-ink-600 dark:text-ink-400">
                    <Calendar className="w-3.5 h-3.5 shrink-0" />
                    <span>Calendar</span>
                  </div>
                </div>

                <div className="space-y-1">
                  <div className="px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-ink-500 dark:text-ink-400">
                    Recent Notes
                  </div>
                  <div
                    className={`px-2.5 py-2 r-control truncate transition-colors ${
                      workspaceView === 'notes'
                        ? 'bg-paper-200/70 dark:bg-ink-800/80 font-medium text-ink-950 dark:text-paper-50'
                        : 'text-ink-600 dark:text-ink-400'
                    }`}
                  >
                    Product Sync — Q4
                  </div>
                  <div className="px-2.5 py-1.5 text-ink-600 dark:text-ink-400 truncate">
                    Design Review
                  </div>
                  <div className="px-2.5 py-1.5 text-ink-600 dark:text-ink-400 truncate">
                    Sprint Retro Notes
                  </div>
                  <div className="px-2.5 py-1.5 text-ink-600 dark:text-ink-400 truncate">
                    Architecture RFC
                  </div>
                </div>
              </div>

              <div className="px-2.5 py-1.5 r-control bg-accent-50 dark:bg-accent-900/40 text-accent-700 dark:text-emerald-300 font-medium text-[11px] text-center">
                Workspace Sync
              </div>
            </div>

            {/* Center workspace pane: seamlessly cross-fades between Notes & Study Mode */}
            <div className="flex-1 min-w-0 relative bg-white dark:bg-ink-900 overflow-hidden">
              {/* ── NOTES VIEW LAYER ───────────────────────────────────────── */}
              <div
                aria-hidden={workspaceView !== 'notes'}
                className={`absolute inset-0 flex flex-col transition-all duration-300 ease-out ${
                  workspaceView === 'notes'
                    ? 'opacity-100 translate-y-0'
                    : 'opacity-0 translate-y-1.5 pointer-events-none'
                }`}
              >
                {/* ROW 1: Real Note Header (matches FolioWorkspace header — NO format pills here) */}
                <div className="h-12 px-4 border-b border-paper-200 dark:border-ink-800 flex items-center justify-between gap-2 shrink-0 bg-white dark:bg-ink-950">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="p-1.5 r-control text-ink-500">
                      <PanelLeft className="w-4 h-4" />
                    </span>
                    <span className="h-7 px-2 r-control inline-flex items-center gap-1.5 text-xs font-medium text-ink-700 dark:text-paper-200 hover:bg-paper-100 dark:hover:bg-ink-800">
                      <Folder className="w-3.5 h-3.5 text-ink-500" />
                      <span>Product Sync</span>
                      <ChevronDown className="w-3 h-3 opacity-60" />
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {/* Transcribe Button */}
                    <div
                      ref={setTargetRef('transcribeBtn')}
                      className={`h-8 px-2.5 r-control border text-xs font-medium inline-flex items-center gap-1.5 transition-all ${
                        recording
                          ? 'bg-red-50 dark:bg-red-950/40 border-red-300 dark:border-red-800 text-red-700 dark:text-red-300'
                          : hoveredTarget === 'transcribeBtn'
                          ? 'bg-paper-100 dark:bg-ink-800 border-accent-600/50 text-ink-950 dark:text-paper-50'
                          : 'bg-white dark:bg-ink-900 border-paper-200 dark:border-ink-800 text-ink-700 dark:text-paper-200'
                      }`}
                    >
                      {recording ? (
                        <>
                          <Square className="w-3 h-3 fill-current" />
                          <span className="font-mono tabular-nums">00:08</span>
                        </>
                      ) : (
                        <>
                          <Mic className="w-3.5 h-3.5" />
                          <span>Transcribe</span>
                        </>
                      )}
                    </div>

                    <span className="p-1.5 r-control bg-paper-200 dark:bg-ink-800 text-ink-950 dark:text-paper-50">
                      <AudioLines className="w-4 h-4" />
                    </span>
                    <span className="p-1.5 r-control text-ink-500">
                      <Unlock className="w-4 h-4" />
                    </span>
                    <span className="p-1.5 r-control text-ink-500">
                      <Pin className="w-4 h-4" />
                    </span>
                    <span className="p-1.5 r-control text-ink-500">
                      <Maximize2 className="w-4 h-4" />
                    </span>
                    <span className="p-1.5 r-control text-ink-500">
                      <MoreHorizontal className="w-4 h-4" />
                    </span>
                    <span className="p-1.5 r-control text-ink-600 dark:text-paper-200">
                      <PanelLeft className="w-4 h-4 -scale-x-100" />
                    </span>
                  </div>
                </div>

                {/* ROW 2: Real EditorToolbar (matches src/components/workspace/EditorToolbar.tsx) */}
                <div className="min-h-[38px] px-3.5 py-1 flex items-center justify-between gap-2 border-b border-paper-200 dark:border-ink-800 bg-white dark:bg-ink-950 shrink-0">
                  <div className="flex items-center gap-0.5">
                    <span className="h-6 w-6 flex items-center justify-center r-control text-ink-400">
                      <Undo2 className="w-3.5 h-3.5" />
                    </span>
                    <span className="h-6 w-6 flex items-center justify-center r-control text-ink-400">
                      <Redo2 className="w-3.5 h-3.5" />
                    </span>
                    <span className="mx-1 h-3.5 w-px bg-paper-200 dark:bg-ink-800" />
                    <span className="h-6 w-6 flex items-center justify-center r-control text-ink-600 dark:text-paper-200">
                      <Heading2 className="w-3.5 h-3.5" />
                    </span>
                    <span
                      className={`h-6 w-6 flex items-center justify-center r-control transition-colors ${
                        boldOn
                          ? 'bg-accent-50 dark:bg-accent-900/40 text-accent-700 dark:text-emerald-300'
                          : 'text-ink-600 dark:text-paper-200'
                      }`}
                    >
                      <Bold className="w-3.5 h-3.5" />
                    </span>
                    <span className="h-6 w-6 flex items-center justify-center r-control text-ink-600 dark:text-paper-200">
                      <Italic className="w-3.5 h-3.5" />
                    </span>
                    <span className="mx-1 h-3.5 w-px bg-paper-200 dark:bg-ink-800" />
                    <span className="h-6 w-6 flex items-center justify-center r-control text-ink-600 dark:text-paper-200">
                      <List className="w-3.5 h-3.5" />
                    </span>
                    <span className="h-6 w-6 flex items-center justify-center r-control text-ink-600 dark:text-paper-200">
                      <ListTodo className="w-3.5 h-3.5" />
                    </span>
                    <span className="h-6 w-6 flex items-center justify-center r-control text-ink-600 dark:text-paper-200">
                      <Link2 className="w-3.5 h-3.5" />
                    </span>
                    <span className="h-6 w-6 flex items-center justify-center r-control text-ink-600 dark:text-paper-200">
                      <Quote className="w-3.5 h-3.5" />
                    </span>
                    <span className="h-6 w-6 flex items-center justify-center r-control text-ink-600 dark:text-paper-200">
                      <Code2 className="w-3.5 h-3.5" />
                    </span>
                    <span className="h-6 w-6 flex items-center justify-center r-control text-ink-600 dark:text-paper-200">
                      <Minus className="w-3.5 h-3.5" />
                    </span>
                    <span className="h-6 w-6 flex items-center justify-center r-control text-ink-600 dark:text-paper-200">
                      <ImagePlus className="w-3.5 h-3.5" />
                    </span>
                  </div>

                  <div className="flex items-center gap-1">
                    <span className="h-6 px-2 r-control bg-accent-50 dark:bg-accent-900/50 text-accent-700 dark:text-emerald-300 border border-accent-600/25 text-[11px] font-medium inline-flex items-center gap-1">
                      <Sparkles className="w-3 h-3" />
                      <span>Enhance</span>
                    </span>
                    {(['Summarize', 'Tasks', 'Tighten'] as const).map((label) => (
                      <span
                        key={label}
                        className="h-6 px-2 r-control bg-paper-50 dark:bg-ink-900 border border-paper-200 dark:border-ink-800 text-[11px] font-medium text-ink-700 dark:text-paper-200 inline-flex items-center"
                      >
                        {label}
                      </span>
                    ))}
                    <span className="h-6 px-2 r-control bg-paper-50 dark:bg-ink-900 border border-paper-200 dark:border-ink-800 text-[11px] font-medium text-ink-700 dark:text-paper-200 inline-flex items-center gap-1">
                      <Wand2 className="w-3 h-3" />
                      <span>Tools</span>
                      <ChevronDown className="w-2.5 h-2.5 opacity-60" />
                    </span>
                  </div>
                </div>

                {/* Editor body: text highlight + right-click context menu + inline image formatting */}
                <div className="flex-1 min-h-0 px-7 py-5 text-sm leading-7 overflow-hidden relative">
                  <div className="space-y-3 text-ink-700 dark:text-paper-200">
                    <div>
                      <div className="text-xl font-semibold text-ink-950 dark:text-paper-50 tracking-tight">
                        Product Sync — Q4
                      </div>
                      <div className="text-[11px] text-ink-400">Updated Just now · 142 words</div>
                    </div>

                    {/* Editable note paragraph with highlight + right-click target */}
                    <div className="space-y-1.5 text-[13.5px] leading-6">
                      <p>
                        <span className="text-ink-400 font-mono text-xs mr-1.5">[00:02]</span>
                        <span
                          ref={setTargetRef('highlightPhrase')}
                          className={`inline-block rounded px-0.5 transition-all duration-200 ${
                            textHighlighted
                              ? 'bg-accent-600/20 dark:bg-emerald-400/25 ring-1 ring-accent-600/35 text-ink-950 dark:text-paper-50'
                              : ''
                          } ${boldOn ? 'font-bold text-ink-950 dark:text-paper-50' : ''}`}
                        >
                          Ship mobile capture polish by Friday.
                        </span>
                      </p>
                      {transcriptCount >= 2 && (
                        <p className="animate-panel-in">
                          <span className="text-ink-400 font-mono text-xs mr-1.5">[00:07]</span>
                          @Sarah to share Q4 metrics with design before review.
                        </p>
                      )}
                    </div>

                    {/* Real Right-Click Context Menu (matches openEditorMenu in FolioWorkspace.tsx) */}
                    <div
                      aria-hidden={!contextMenuOpen}
                      className={`absolute left-[188px] top-[118px] z-30 w-52 rounded-xl border border-paper-200 dark:border-ink-700 bg-white dark:bg-ink-900 shadow-2xl p-1 text-[11px] origin-top-left transition-all duration-150 ease-out ${
                        contextMenuOpen
                          ? 'opacity-100 scale-100 translate-y-0'
                          : 'opacity-0 scale-95 -translate-y-1 pointer-events-none'
                      }`}
                    >
                      <div className="px-2 py-1 r-control flex items-center justify-between text-ink-500">
                        <span className="inline-flex items-center gap-2">
                          <Copy className="w-3 h-3" />
                          <span>Copy Selection</span>
                        </span>
                        <span className="text-[9.5px] font-mono text-ink-400">Ctrl+C</span>
                      </div>
                      <div className="my-1 border-t border-paper-200 dark:border-ink-800" />
                      <div
                        ref={setTargetRef('ctxBold')}
                        className={`px-2 py-1.5 r-control flex items-center justify-between transition-colors ${
                          hoveredTarget === 'ctxBold'
                            ? 'bg-accent-50 dark:bg-accent-900/40 text-accent-700 dark:text-emerald-300 font-medium'
                            : 'text-ink-800 dark:text-paper-100'
                        }`}
                      >
                        <span className="inline-flex items-center gap-2">
                          <Bold className="w-3 h-3" />
                          <span>Bold</span>
                        </span>
                        <span className="text-[9.5px] font-mono opacity-70">Ctrl+B</span>
                      </div>
                      <div className="px-2 py-1 r-control flex items-center justify-between text-ink-700 dark:text-paper-200">
                        <span className="inline-flex items-center gap-2">
                          <Italic className="w-3 h-3" />
                          <span>Italic</span>
                        </span>
                        <span className="text-[9.5px] font-mono text-ink-400">Ctrl+I</span>
                      </div>
                      <div className="px-2 py-1 r-control flex items-center gap-2 text-ink-700 dark:text-paper-200">
                        <Heading2 className="w-3 h-3" />
                        <span>Heading 2</span>
                      </div>
                      <div className="px-2 py-1 r-control flex items-center gap-2 text-ink-700 dark:text-paper-200">
                        <ListTodo className="w-3 h-3" />
                        <span>Insert Checklist</span>
                      </div>
                      <div className="my-1 border-t border-paper-200 dark:border-ink-800" />
                      <div className="px-2 py-1 r-control flex items-center gap-2 text-accent-700 dark:text-emerald-300">
                        <Sparkles className="w-3 h-3" />
                        <span>AI Tighten Selection</span>
                      </div>
                    </div>

                    {/* Inserted Image Node + Real FloatingImageToolbar */}
                    <div className="pt-8 relative">
                      {/* FloatingImageToolbar matching src/components/workspace/FloatingImageToolbar.tsx */}
                      <div
                        aria-hidden={!imageSelected}
                        className={`absolute -top-2 left-1/2 -translate-x-1/2 z-20 h-9 px-1.5 flex items-center gap-0.5 rounded-xl bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-700 shadow-xl text-[11px] origin-bottom transition-all duration-200 ease-out ${
                          imageSelected
                            ? 'opacity-100 scale-100 translate-y-0'
                            : 'opacity-0 scale-95 translate-y-1 pointer-events-none'
                        }`}
                      >
                        <span
                          ref={setTargetRef('imgShrink')}
                          className={`h-6 w-6 inline-flex items-center justify-center r-control transition-colors ${
                            hoveredTarget === 'imgShrink'
                              ? 'bg-accent-50 dark:bg-accent-900/40 text-accent-700 dark:text-emerald-300'
                              : 'text-ink-600 dark:text-paper-200'
                          }`}
                        >
                          <Shrink className="w-3.5 h-3.5" />
                        </span>
                        <span className="h-6 px-1.5 inline-flex items-center justify-center font-mono text-[10.5px] font-medium text-ink-700 dark:text-paper-200 tabular-nums min-w-[38px]">
                          {imageWidthPct}%
                        </span>
                        <span className="h-6 w-6 inline-flex items-center justify-center r-control text-ink-600 dark:text-paper-200">
                          <Expand className="w-3.5 h-3.5" />
                        </span>
                        <span className="mx-0.5 h-3.5 w-px bg-paper-200 dark:bg-ink-800" />
                        <span
                          className={`h-6 w-6 inline-flex items-center justify-center r-control ${
                            imageAlign === 'left'
                              ? 'bg-accent-50 dark:bg-accent-900/40 text-accent-700 dark:text-emerald-300'
                              : 'text-ink-600 dark:text-paper-200'
                          }`}
                        >
                          <AlignLeft className="w-3.5 h-3.5" />
                        </span>
                        <span
                          ref={setTargetRef('imgAlignCenter')}
                          className={`h-6 w-6 inline-flex items-center justify-center r-control transition-colors ${
                            imageAlign === 'center' || hoveredTarget === 'imgAlignCenter'
                              ? 'bg-accent-50 dark:bg-accent-900/40 text-accent-700 dark:text-emerald-300'
                              : 'text-ink-600 dark:text-paper-200'
                          }`}
                        >
                          <AlignCenter className="w-3.5 h-3.5" />
                        </span>
                        <span className="h-6 w-6 inline-flex items-center justify-center r-control text-ink-600 dark:text-paper-200">
                          <AlignRight className="w-3.5 h-3.5" />
                        </span>
                        <span className="mx-0.5 h-3.5 w-px bg-paper-200 dark:bg-ink-800" />
                        <span className="h-6 w-6 inline-flex items-center justify-center r-control text-ink-600 dark:text-paper-200">
                          <Link2 className="w-3.5 h-3.5" />
                        </span>
                        <span className="h-6 w-6 inline-flex items-center justify-center r-control text-ink-600 dark:text-paper-200">
                          <SlidersHorizontal className="w-3.5 h-3.5" />
                        </span>
                        <span className="h-6 w-6 inline-flex items-center justify-center r-control text-ink-600 dark:text-paper-200">
                          <Pencil className="w-3.5 h-3.5" />
                        </span>
                        <span className="h-6 w-6 inline-flex items-center justify-center r-control text-red-500">
                          <Trash2 className="w-3.5 h-3.5" />
                        </span>
                      </div>

                      {/* Image figure wrapper with smooth width & center-alignment transition */}
                      <div
                        className={`flex transition-all duration-300 ease-out ${
                          imageAlign === 'center' ? 'justify-center' : 'justify-start'
                        }`}
                      >
                        <div
                          ref={setTargetRef('noteImage')}
                          style={{ width: `${imageWidthPct}%` }}
                          className={`relative rounded-xl border p-3.5 bg-gradient-to-br from-paper-50 via-white to-accent-50/50 dark:from-ink-950 dark:via-ink-900 dark:to-accent-900/20 transition-all duration-300 ease-out ${
                            imageSelected
                              ? 'border-accent-600 dark:border-emerald-400 ring-2 ring-accent-600/25 dark:ring-emerald-400/25 shadow-md'
                              : hoveredTarget === 'noteImage'
                              ? 'border-accent-600/50 dark:border-emerald-400/50'
                              : 'border-paper-200 dark:border-ink-800'
                          }`}
                        >
                          {/* Corner resize handles when selected */}
                          {imageSelected && (
                            <>
                              <span className="absolute -top-1 -left-1 w-2 h-2 rounded-full bg-accent-600 dark:bg-emerald-400 border border-white dark:border-ink-950" />
                              <span className="absolute -top-1 -right-1 w-2 h-2 rounded-full bg-accent-600 dark:bg-emerald-400 border border-white dark:border-ink-950" />
                              <span className="absolute -bottom-1 -left-1 w-2 h-2 rounded-full bg-accent-600 dark:bg-emerald-400 border border-white dark:border-ink-950" />
                              <span className="absolute -bottom-1 -right-1 w-2 h-2 rounded-full bg-accent-600 dark:bg-emerald-400 border border-white dark:border-ink-950" />
                            </>
                          )}

                          {/* Embedded diagram visual (lightweight inline wireframe, zero flicker) */}
                          <div className="flex items-center justify-between gap-3 mb-2">
                            <span className="text-[10px] font-semibold uppercase tracking-wider text-accent-700 dark:text-emerald-300">
                              Q4 Mobile Capture Flow
                            </span>
                            <span className="text-[10px] font-mono text-ink-400">diagram.png</span>
                          </div>
                          <div className="grid grid-cols-3 gap-2 text-[10px]">
                            <div className="rounded-lg bg-white dark:bg-ink-950 border border-paper-200 dark:border-ink-800 p-2">
                              <div className="font-semibold text-ink-900 dark:text-paper-50">1. Capture</div>
                              <div className="text-ink-500 mt-0.5">Live mic / tab</div>
                            </div>
                            <div className="rounded-lg bg-accent-50/70 dark:bg-accent-900/30 border border-accent-600/25 p-2">
                              <div className="font-semibold text-accent-700 dark:text-emerald-300">2. Structure</div>
                              <div className="text-ink-600 dark:text-paper-300 mt-0.5">AI summary</div>
                            </div>
                            <div className="rounded-lg bg-white dark:bg-ink-950 border border-paper-200 dark:border-ink-800 p-2">
                              <div className="font-semibold text-ink-900 dark:text-paper-50">3. Study</div>
                              <div className="text-ink-500 mt-0.5">Cards & audio</div>
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Agent-inserted action items */}
                    {summarized && (
                      <div className="space-y-1.5 pt-2 border-t border-paper-200/80 dark:border-ink-800 animate-panel-in text-[13px]">
                        <div className="text-accent-700 dark:text-emerald-300 font-semibold text-xs uppercase tracking-wider">
                          Action Items (Added by Agent)
                        </div>
                        <div className="flex items-center gap-2">
                          <CheckSquare className="w-3.5 h-3.5 text-accent-600 dark:text-emerald-400 shrink-0" />
                          <span>Ship mobile capture polish by Friday</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <CheckSquare className="w-3.5 h-3.5 text-accent-600 dark:text-emerald-400 shrink-0" />
                          <span>Share Q4 metrics with design (@Sarah) · Review Fri 2:00 PM</span>
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                {/* Bottom Transcript panel */}
                <div className="border-t border-paper-200 dark:border-ink-800 bg-paper-50 dark:bg-ink-900 shrink-0">
                  <div className="px-4 py-2 flex items-center justify-between gap-2 border-b border-paper-200 dark:border-ink-800 text-xs">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold">Transcript ({transcriptCount})</span>
                      <div className="inline-flex items-center bg-paper-200/70 dark:bg-ink-800 p-0.5 r-control text-[10px]">
                        <span
                          className={`px-1.5 py-0.5 r-tag inline-flex items-center gap-1 ${
                            audioSource === 'mic'
                              ? 'bg-white dark:bg-ink-900 font-semibold shadow-sm'
                              : 'text-ink-500'
                          }`}
                        >
                          <Mic className="w-2.5 h-2.5" />
                          Mic
                        </span>
                        <span
                          ref={setTargetRef('audioTab')}
                          className={`px-1.5 py-0.5 r-tag inline-flex items-center gap-1 transition-all ${
                            audioSource === 'meeting'
                              ? 'bg-white dark:bg-ink-900 font-semibold shadow-sm text-accent-700 dark:text-emerald-300'
                              : hoveredTarget === 'audioTab'
                              ? 'bg-white/70 dark:bg-ink-700 text-ink-900 dark:text-paper-50'
                              : 'text-ink-500'
                          }`}
                        >
                          <Monitor className="w-2.5 h-2.5" />
                          Tab / Device Audio
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 text-[11px]">
                      <span className="h-6 px-2 r-tag bg-accent-50 dark:bg-accent-900/40 text-accent-700 dark:text-emerald-300 border border-accent-600/30 font-medium inline-flex items-center gap-1">
                        <FileText className="w-3 h-3" />
                        Raw transcript
                      </span>
                    </div>
                  </div>

                  {/* Live Audio Input & Waveform bar */}
                  {recording && (
                    <div className="px-4 py-1.5 border-b border-accent-600/20 bg-accent-50/70 dark:bg-accent-900/30 flex items-center justify-between gap-3 text-[11px] animate-panel-in">
                      <div className="flex items-center gap-2 text-accent-700 dark:text-emerald-300 font-medium min-w-0">
                        <span className="w-2 h-2 rounded-full bg-red-500 animate-pulse shrink-0" />
                        <span className="truncate">
                          {audioSource === 'meeting' ? 'Live tab audio' : 'Live mic'} (00:08) · Gemini Live
                        </span>
                      </div>
                      <div className="flex items-center gap-2 flex-1 max-w-[180px]">
                        <div className="flex-1 h-1.5 rounded-full bg-paper-200 dark:bg-ink-800 overflow-hidden">
                          <div
                            className="h-full bg-accent-600 dark:bg-emerald-400 transition-[width] duration-75"
                            style={{ width: `${transcriptWavePercent}%` }}
                          />
                        </div>
                        <span className="text-[10px] text-ink-500 dark:text-ink-400 shrink-0">
                          Hearing you
                        </span>
                      </div>
                    </div>
                  )}

                  <div className="p-2.5 text-xs">
                    <div className="p-2 r-control bg-white dark:bg-ink-950 border border-paper-200 dark:border-ink-800">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-[10px] text-ink-500 dark:text-ink-400">[00:02]</span>
                        <span className="font-semibold text-ink-900 dark:text-paper-50">You</span>
                      </div>
                      <p className="text-ink-600 dark:text-paper-200 mt-0.5">
                        {transcriptCount >= 1
                          ? 'Ship mobile capture polish by Friday.'
                          : 'Waiting for audio input…'}
                      </p>
                    </div>
                  </div>
                </div>
              </div>

              {/* ── STUDY MODE VIEW LAYER (Flashcards + Audio Overview) ───── */}
              <div
                aria-hidden={workspaceView !== 'study'}
                className={`absolute inset-0 flex flex-col bg-paper-50/60 dark:bg-ink-950 transition-all duration-300 ease-out ${
                  workspaceView === 'study'
                    ? 'opacity-100 translate-y-0'
                    : 'opacity-0 translate-y-2 pointer-events-none'
                }`}
              >
                {/* Study Header */}
                <div className="px-6 pt-5 pb-3 border-b border-paper-200 dark:border-ink-800 bg-white dark:bg-ink-900 shrink-0 space-y-3">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                      <div className="w-8 h-8 rounded-lg bg-accent-50 dark:bg-accent-900/40 text-accent-600 dark:text-emerald-400 flex items-center justify-center">
                        <GraduationCap className="w-4 h-4" />
                      </div>
                      <div>
                        <div className="text-sm font-semibold text-ink-950 dark:text-paper-50">
                          Study Mode
                        </div>
                        <div className="text-[11px] text-ink-500">
                          Source: Product Sync — Q4
                        </div>
                      </div>
                    </div>
                    <span className="h-8 px-2.5 rounded-lg border border-paper-200 dark:border-ink-700 bg-paper-50 dark:bg-ink-950 text-[11px] font-medium inline-flex items-center gap-1.5 text-ink-700 dark:text-paper-200">
                      <FileText className="w-3.5 h-3.5 text-ink-500" />
                      <span>Product Sync — Q4</span>
                      <ChevronDown className="w-3 h-3 opacity-60" />
                    </span>
                  </div>

                  {/* Study Tabs matching StudyView.tsx */}
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                        studyTab === 'flashcards'
                          ? 'bg-ink-900 text-paper-50 shadow-sm dark:bg-paper-100 dark:text-ink-950'
                          : 'text-ink-600 dark:text-ink-400'
                      }`}
                    >
                      <Layers className="w-3.5 h-3.5" />
                      <span>Flashcards</span>
                      <span className="rounded-full px-1.5 py-0.5 text-[9px] bg-white/15">
                        {flashcardRated ? '3' : '4'}
                      </span>
                    </span>
                    <span className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-ink-500">
                      <HelpCircle className="w-3.5 h-3.5" />
                      <span>Auto Quiz</span>
                    </span>
                    <span className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-ink-500">
                      <BookOpen className="w-3.5 h-3.5" />
                      <span>Study Tutor</span>
                    </span>
                    <span
                      ref={setTargetRef('studyAudioTab')}
                      className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                        studyTab === 'audio'
                          ? 'bg-ink-900 text-paper-50 shadow-sm dark:bg-paper-100 dark:text-ink-950'
                          : hoveredTarget === 'studyAudioTab'
                          ? 'bg-paper-200/80 dark:bg-ink-800 text-ink-950 dark:text-paper-50'
                          : 'text-ink-600 dark:text-ink-400'
                      }`}
                    >
                      <Headphones className="w-3.5 h-3.5" />
                      <span>Audio Overview</span>
                    </span>
                  </div>
                </div>

                {/* Study Body: Cross-fades smoothly between Flashcards and Audio Overview */}
                <div className="flex-1 min-h-0 relative p-6 overflow-hidden">
                  {/* Flashcards Panel */}
                  <div
                    aria-hidden={studyTab !== 'flashcards'}
                    className={`absolute inset-6 flex flex-col gap-4 transition-all duration-300 ease-out ${
                      studyTab === 'flashcards'
                        ? 'opacity-100 translate-y-0'
                        : 'opacity-0 -translate-y-1.5 pointer-events-none'
                    }`}
                  >
                    {/* Compact visual focus strip (clean, horizontal, no dotted bg) */}
                    <div className="rounded-xl border border-paper-200 dark:border-ink-800 bg-white dark:bg-ink-900 px-4 py-3 flex items-center justify-between gap-4">
                      <div className="flex items-baseline gap-2">
                        <span className="text-xl font-bold tabular-nums text-ink-950 dark:text-paper-50">
                          {flashcardRated ? 3 : 4}
                        </span>
                        <span className="text-xs text-ink-500">cards due</span>
                      </div>
                      <div className="flex items-center gap-4">
                        <div className="flex items-center gap-2">
                          <div className="w-9 h-9 rounded-full border-[3.5px] border-accent-600 dark:border-emerald-400 flex items-center justify-center text-[10px] font-semibold tabular-nums text-ink-900 dark:text-paper-50">
                            {flashcardRated ? '25%' : '0%'}
                          </div>
                        </div>
                        <div className="flex items-end gap-1 h-7">
                          {[24, 14, 10, 18, 8, 6, 12].map((barH, i) => (
                            <span
                              key={i}
                              className={`w-2 rounded-t-sm ${
                                i === 0
                                  ? 'bg-accent-600 dark:bg-emerald-400'
                                  : 'bg-paper-200 dark:bg-ink-800'
                              }`}
                              style={{ height: `${barH}px` }}
                            />
                          ))}
                        </div>
                      </div>
                    </div>

                    {/* Interactive Flashcard */}
                    <div
                      ref={setTargetRef('flashcardCard')}
                      className={`flex-1 rounded-2xl border p-6 bg-white dark:bg-ink-900 shadow-sm flex flex-col justify-between transition-all duration-300 ${
                        hoveredTarget === 'flashcardCard'
                          ? 'border-accent-600/60 dark:border-emerald-400/60 shadow-md'
                          : 'border-paper-200 dark:border-ink-800'
                      }`}
                    >
                      <div className="flex items-center justify-between text-[11px] text-ink-400">
                        <span className="uppercase tracking-wider font-semibold text-accent-700 dark:text-emerald-300">
                          {flashcardFlipped ? 'Answer' : 'Question · Card 1 of 4'}
                        </span>
                        <span>Product Sync — Q4</span>
                      </div>

                      <div className="my-auto text-center space-y-3 px-4">
                        <div className="text-base font-semibold text-ink-950 dark:text-paper-50 leading-snug">
                          What are the two Friday deliverables from Product Sync — Q4?
                        </div>
                        {flashcardFlipped ? (
                          <div className="pt-3 border-t border-paper-200 dark:border-ink-800 text-sm text-accent-700 dark:text-emerald-300 font-medium animate-panel-in">
                            1. Ship mobile capture polish by Friday. · 2. Share Q4 adoption metrics with design (@Sarah).
                          </div>
                        ) : (
                          <div className="text-xs text-ink-400">
                            Click card or press Space to reveal answer
                          </div>
                        )}
                      </div>

                      <div className="pt-3 border-t border-paper-200 dark:border-ink-800">
                        {flashcardRated ? (
                          <div className="h-9 rounded-lg bg-accent-50 dark:bg-accent-900/40 text-accent-700 dark:text-emerald-300 text-xs font-medium flex items-center justify-center gap-1.5 animate-panel-in">
                            <Check className="w-3.5 h-3.5" />
                            <span>Rated Easy · Next review in 4 days</span>
                          </div>
                        ) : (
                          <div className="grid grid-cols-3 gap-2 text-xs">
                            <div className="h-9 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50/50 dark:bg-red-950/20 text-red-700 dark:text-red-300 font-medium flex items-center justify-center">
                              Again · 1d
                            </div>
                            <div className="h-9 rounded-lg border border-paper-200 dark:border-ink-700 bg-paper-50 dark:bg-ink-950 text-ink-700 dark:text-paper-200 font-medium flex items-center justify-center">
                              Good · 2d
                            </div>
                            <div
                              ref={setTargetRef('flashcardEasy')}
                              className={`h-9 rounded-lg border font-medium flex items-center justify-center transition-colors ${
                                hoveredTarget === 'flashcardEasy'
                                  ? 'border-accent-600 bg-accent-600 text-white shadow-sm'
                                  : 'border-accent-600/35 bg-accent-50 dark:bg-accent-900/30 text-accent-700 dark:text-emerald-300'
                              }`}
                            >
                              Easy · 4d
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Audio Overview Panel (matches our polished StudyView Audio Overview) */}
                  <div
                    aria-hidden={studyTab !== 'audio'}
                    className={`absolute inset-6 flex flex-col gap-4 transition-all duration-300 ease-out ${
                      studyTab === 'audio'
                        ? 'opacity-100 translate-y-0'
                        : 'opacity-0 translate-y-1.5 pointer-events-none'
                    }`}
                  >
                    <div className="rounded-2xl border border-paper-200 dark:border-ink-800 bg-white dark:bg-ink-900 p-5 space-y-5 shadow-sm">
                      {/* Player Controls Row */}
                      <div className="flex items-center gap-3.5">
                        <div
                          ref={setTargetRef('audioPlayBtn')}
                          className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-accent-600 text-paper-50 shadow-sm transition-transform dark:bg-emerald-500 dark:text-ink-950 ${
                            hoveredTarget === 'audioPlayBtn' ? 'scale-105' : ''
                          }`}
                        >
                          {audioPlaying ? (
                            <Pause className="w-5 h-5 fill-current" />
                          ) : (
                            <Play className="w-5 h-5 fill-current ml-0.5" />
                          )}
                        </div>
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-paper-200 dark:border-ink-800 text-ink-500">
                          <SkipBack className="w-3.5 h-3.5 fill-current" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between text-[11px] text-ink-500">
                            <span className="inline-flex items-center gap-1.5">
                              <Volume2 className="w-3 h-3" />
                              <span>Spoken overview</span>
                            </span>
                            <span className="tabular-nums">{audioElapsedText} / 2:08</span>
                          </div>
                          <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-paper-200 dark:bg-ink-800">
                            <div
                              className="h-full rounded-full bg-accent-600 dark:bg-emerald-400 transition-[width] duration-500"
                              style={{ width: `${audioProgressPct}%` }}
                            />
                          </div>
                        </div>
                        <div className="inline-flex items-center gap-0.5 rounded-lg bg-paper-100 dark:bg-ink-800 p-0.5 text-[11px]">
                          {(['0.75x', '1x', '1.25x', '1.5x'] as const).map((spd) => (
                            <span
                              key={spd}
                              className={`rounded-md px-2 py-1 tabular-nums ${
                                spd === '1x'
                                  ? 'bg-white dark:bg-ink-900 font-semibold text-ink-900 dark:text-paper-50 shadow-sm'
                                  : 'text-ink-500'
                              }`}
                            >
                              {spd}
                            </span>
                          ))}
                        </div>
                      </div>

                      {/* Centered Balanced Audio Waveform */}
                      <div className="flex h-11 items-center justify-center gap-[3px]" aria-hidden="true">
                        {AUDIO_WAVE_BASE.map((baseH, idx) => {
                          const center = (AUDIO_WAVE_BASE.length - 1) / 2;
                          const dist = Math.abs(idx - center) / center;
                          const env = 1 - 0.55 * dist * dist;
                          const dynamicH = audioPlaying
                            ? Math.max(
                                5,
                                Math.round(
                                  (baseH * 0.35 +
                                    26 * Math.abs(Math.sin(waveTick * 0.42 - dist * 4.5))) *
                                    env
                                )
                              )
                            : Math.max(4, Math.round(baseH * 0.42));
                          return (
                            <span
                              key={idx}
                              className={`w-1 rounded-full transition-[height,background-color] duration-100 ${
                                audioPlaying
                                  ? 'bg-accent-600/85 dark:bg-emerald-400/85'
                                  : 'bg-paper-300 dark:bg-ink-700'
                              }`}
                              style={{ height: `${dynamicH}px` }}
                            />
                          );
                        })}
                      </div>

                      {/* Synced Transcript Sentences */}
                      <div className="space-y-1.5 rounded-xl border border-paper-200 dark:border-ink-800 bg-paper-50 dark:bg-ink-950 p-2.5">
                        {AUDIO_OVERVIEW_SEGMENTS.map((line, i) => (
                          <div
                            key={i}
                            className={`rounded-lg px-2.5 py-2 text-xs leading-relaxed transition-colors duration-300 ${
                              audioPlaying && i === audioSegmentIdx
                                ? 'bg-accent-50 dark:bg-accent-900/35 font-medium text-ink-950 dark:text-paper-50'
                                : 'text-ink-600 dark:text-paper-300'
                            }`}
                          >
                            {line}
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* Right AI Assistant panel (with real AgentToolSteps & ChatComposer) */}
            <aside className="w-[356px] shrink-0 border-l border-paper-200 dark:border-ink-800 bg-paper-50 dark:bg-ink-900 flex flex-col">
              {/* Assistant Header */}
              <div className="h-12 px-3.5 border-b border-paper-200 dark:border-ink-800 flex items-center justify-between shrink-0">
                <div className="flex items-center gap-1.5 font-semibold text-xs">
                  <Sparkles className="w-3.5 h-3.5 text-accent-600 dark:text-emerald-400" />
                  <span>AI Assistant</span>
                </div>
                <X className="w-4 h-4 text-ink-500 dark:text-ink-400" />
              </div>

              {/* Tabs: Ask / Brief / Actions / Outline */}
              <div className="p-2 border-b border-paper-200 dark:border-ink-800 shrink-0">
                <div className="grid grid-cols-4 gap-1 p-0.5 r-control bg-paper-200/70 dark:bg-ink-950 text-[11px] font-medium">
                  {(['ask', 'brief', 'actions', 'outline'] as const).map((t) => (
                    <span
                      key={t}
                      className={`py-1.5 r-tag capitalize text-center ${
                        t === 'ask' ? 'bg-white dark:bg-ink-800 shadow-sm' : 'text-ink-500'
                      }`}
                    >
                      {t}
                    </span>
                  ))}
                </div>
              </div>

              {/* Chat body with Agentic Tool Calls */}
              <div className="flex-1 min-h-0 px-3 pt-3 pb-3 space-y-2.5 text-xs overflow-hidden">
                <div className="r-panel bg-white dark:bg-ink-950 border border-paper-200 dark:border-ink-800 p-3 text-ink-500 space-y-1.5">
                  <p className="leading-relaxed text-[11.5px]">
                    Ask anything about your notes—or enable Agent mode to run workspace tools safely.
                  </p>
                  <p className="text-[10.5px] text-ink-400 truncate">
                    Model: {selectedModel.name}
                  </p>
                </div>

                {(agentic && (toolStage !== 'idle' || composerText)) && (
                  <div className="flex justify-end pl-6 animate-panel-in">
                    <div className="w-fit max-w-full rounded-xl bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 px-3 py-2 text-[11.5px]">
                      Extract action items &amp; schedule review
                    </div>
                  </div>
                )}

                {/* Real AgentToolSteps Card Replica */}
                {toolStage !== 'idle' && (
                  <div
                    ref={setTargetRef('toolCard')}
                    className="rounded-xl border border-paper-200 dark:border-ink-800 bg-white dark:bg-ink-950 overflow-hidden text-[10.5px] animate-panel-in"
                  >
                    <div className="px-2.5 py-1.5 flex items-center gap-1.5 bg-paper-50 dark:bg-ink-900/80 border-b border-paper-200 dark:border-ink-800">
                      <ChevronDown className="w-3 h-3 text-ink-400" />
                      <span className="font-medium text-ink-800 dark:text-paper-100">2 tool calls</span>
                      {toolStage === 'running' && (
                        <span className="inline-flex items-center gap-1 text-[10px] text-accent-600 dark:text-emerald-400 ml-auto">
                          <Loader2 className="w-2.5 h-2.5 animate-spin" />
                          <span>1 running</span>
                        </span>
                      )}
                      {toolStage === 'approval' && (
                        <span className="inline-flex items-center gap-1 text-[10px] text-amber-700 dark:text-amber-300 ml-auto">
                          <ShieldAlert className="w-2.5 h-2.5" />
                          <span>1 awaiting approval</span>
                        </span>
                      )}
                      {toolStage === 'approved' && (
                        <span className="inline-flex items-center gap-1 text-[10px] text-emerald-600 dark:text-emerald-400 ml-auto">
                          <Check className="w-2.5 h-2.5" />
                          <span>Done</span>
                        </span>
                      )}
                    </div>

                    {/* Tool Step 1: update_note */}
                    <div className="px-2.5 py-1.5 flex items-center gap-1.5 border-b border-paper-200/70 dark:border-ink-800/70">
                      {toolStage === 'running' ? (
                        <Loader2 className="w-3 h-3 animate-spin text-accent-600 dark:text-emerald-400 shrink-0" />
                      ) : (
                        <Check className="w-3 h-3 text-emerald-600 dark:text-emerald-400 shrink-0" />
                      )}
                      <span className="font-mono text-[10px] text-ink-800 dark:text-paper-100">
                        update_note
                      </span>
                      <span className="px-1 py-0.5 r-tag text-[8.5px] font-mono uppercase bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-200 border border-amber-300/60 dark:border-amber-800">
                        write
                      </span>
                      <span className="ml-auto font-mono text-[9.5px] text-ink-400 tabular-nums">
                        {toolStage === 'running' ? '...' : '140 ms'}
                      </span>
                    </div>

                    {/* Tool Step 2: create_calendar_event */}
                    <div
                      className={`px-2.5 py-1.5 space-y-1.5 transition-colors ${
                        toolStage === 'approval' ? 'bg-amber-50/70 dark:bg-amber-950/20' : ''
                      }`}
                    >
                      <div className="flex items-center gap-1.5">
                        {toolStage === 'approved' ? (
                          <Check className="w-3 h-3 text-emerald-600 dark:text-emerald-400 shrink-0" />
                        ) : toolStage === 'approval' ? (
                          <ShieldAlert className="w-3 h-3 text-amber-600 dark:text-amber-400 shrink-0" />
                        ) : (
                          <Loader2 className="w-3 h-3 animate-spin text-ink-400 shrink-0" />
                        )}
                        <span className="font-mono text-[10px] text-ink-800 dark:text-paper-100 truncate">
                          create_calendar_event
                        </span>
                        {toolStage === 'approval' && (
                          <span className="shrink-0 px-1 py-0.5 r-tag text-[8.5px] font-mono uppercase bg-amber-200/80 dark:bg-amber-900/60 text-amber-900 dark:text-amber-100">
                            approval
                          </span>
                        )}
                        {toolStage === 'approved' && (
                          <span className="ml-auto font-mono text-[9.5px] text-ink-400 tabular-nums">
                            95 ms
                          </span>
                        )}
                      </div>

                      {toolStage === 'approval' && (
                        <div className="space-y-1.5 pt-0.5 animate-panel-in">
                          <div className="rounded-lg border border-paper-200 dark:border-ink-800 bg-white dark:bg-ink-950 p-2 flex items-start gap-1.5">
                            <Calendar className="w-3 h-3 mt-0.5 text-ink-500 shrink-0" />
                            <div>
                              <div className="font-semibold text-ink-900 dark:text-paper-50">
                                Design Review · Q4 Metrics
                              </div>
                              <div className="text-[9.5px] text-ink-500">Friday · 2:00 PM – 2:30 PM</div>
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <span
                              ref={setTargetRef('approveToolBtn')}
                              className={`h-6 px-2.5 r-control text-[10px] font-medium inline-flex items-center gap-1 transition-all ${
                                hoveredTarget === 'approveToolBtn'
                                  ? 'bg-emerald-700 text-white shadow-sm'
                                  : 'bg-emerald-600 text-white'
                              }`}
                            >
                              <Check className="w-3 h-3" />
                              <span>Approve</span>
                            </span>
                            <span className="h-6 px-2.5 r-control text-[10px] font-medium border border-paper-300 dark:border-ink-700 text-ink-600 dark:text-paper-200 inline-flex items-center gap-1">
                              <X className="w-3 h-3" />
                              <span>Reject</span>
                            </span>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {toolStage === 'approved' && (
                  <div className="r-panel bg-white dark:bg-ink-950 border border-paper-200 dark:border-ink-800 p-2.5 text-[11px] text-ink-700 dark:text-paper-200 leading-relaxed animate-panel-in">
                    Added 2 action items to <strong>Product Sync — Q4</strong> and scheduled{' '}
                    <strong>Design Review</strong> for Friday at 2:00 PM.
                  </div>
                )}
              </div>

              {/* ChatComposer replica */}
              <div className="px-2.5 pb-2.5 pt-1 shrink-0 relative">
                {/* Model Dropdown Menu */}
                <div
                  aria-hidden={!modelOpen}
                  className={`absolute left-8 w-52 bottom-[50px] z-20 rounded-xl bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-700 shadow-xl py-1 px-1 text-[11px] space-y-0.5 origin-bottom transition-[opacity,transform] duration-150 ease-out ${
                    modelOpen
                      ? 'opacity-100 scale-100 translate-y-0'
                      : 'opacity-0 scale-95 translate-y-1 pointer-events-none'
                  }`}
                >
                  {DEMO_MODELS.map((m) => (
                    <div
                      key={m.name}
                      ref={m.name === 'Gemini 4 Hydrogen' ? setTargetRef('modelOption') : undefined}
                      className={`px-2 py-1.5 r-control flex items-center justify-between gap-2 ${
                        hoveredTarget === 'modelOption' && m.name === 'Gemini 4 Hydrogen'
                          ? 'bg-paper-100 dark:bg-ink-800 text-ink-950 dark:text-paper-50 font-medium'
                          : selectedModel.name === m.name
                          ? 'bg-paper-100/70 dark:bg-ink-800/70 font-medium text-ink-900 dark:text-paper-100'
                          : 'text-ink-700 dark:text-paper-200'
                      }`}
                    >
                      <span className="inline-flex items-center gap-2 min-w-0">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={m.logo}
                          alt=""
                          width={14}
                          height={14}
                          decoding="sync"
                          className="w-3.5 h-3.5 rounded object-cover border border-paper-200 dark:border-ink-700 bg-white shrink-0"
                        />
                        <span className="truncate">{m.name}</span>
                      </span>
                      {selectedModel.name === m.name && (
                        <Check className="w-3 h-3 text-ink-500 shrink-0" />
                      )}
                    </div>
                  ))}
                  <div className="my-0.5 border-t border-paper-200 dark:border-ink-800" />
                  <div className="px-2 py-1.5 text-[11px] text-ink-700 dark:text-paper-200">
                    Configure in Admin Console
                  </div>
                </div>

                {/* Agent Mode Dropdown Menu */}
                <div
                  aria-hidden={!agentOpen}
                  className={`absolute right-8 w-56 bottom-[50px] z-20 rounded-xl bg-white dark:bg-ink-900 border border-paper-200 dark:border-ink-700 shadow-xl py-1 px-1 text-[11px] space-y-0.5 origin-bottom transition-[opacity,transform] duration-150 ease-out ${
                    agentOpen
                      ? 'opacity-100 scale-100 translate-y-0'
                      : 'opacity-0 scale-95 translate-y-1 pointer-events-none'
                  }`}
                >
                  <div
                    ref={setTargetRef('agentOption')}
                    className={`px-2 py-1.5 r-control flex items-start justify-between gap-2 ${
                      hoveredTarget === 'agentOption'
                        ? 'bg-accent-50 dark:bg-accent-900/50 text-accent-700 dark:text-emerald-300'
                        : 'text-ink-700 dark:text-paper-200'
                    }`}
                  >
                    <div className="flex items-start gap-2">
                      <Shield className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                      <div>
                        <div className="font-medium leading-tight">Agent mode</div>
                        <div className="text-[10px] text-ink-500 dark:text-ink-400">
                          Use workspace tools to read and update notes.
                        </div>
                      </div>
                    </div>
                    {agentic && <Check className="w-3 h-3 text-accent-600 shrink-0 mt-0.5" />}
                  </div>
                  <div className="px-2 py-1.5 r-control flex items-start justify-between gap-2 text-ink-600 dark:text-paper-200">
                    <div className="flex items-start gap-2">
                      <Gauge className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                      <div>
                        <div className="font-medium leading-tight">Quick answer</div>
                        <div className="text-[10px] text-ink-500 dark:text-ink-400">
                          Answer directly without using tools.
                        </div>
                      </div>
                    </div>
                    {!agentic && <Check className="w-3 h-3 text-accent-600 shrink-0 mt-0.5" />}
                  </div>
                </div>

                {/* Outer composer container */}
                <div className="rounded-2xl border border-paper-200 dark:border-ink-800 bg-paper-100/70 dark:bg-ink-950/70 p-1.5">
                  <div className="flex items-center justify-between gap-2 px-0.5 pb-1.5">
                    <span className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium bg-paper-200/90 dark:bg-ink-800 text-ink-800 dark:text-paper-100">
                      <span>This note</span>
                      <ChevronDown className="w-3 h-3 opacity-70" />
                    </span>
                  </div>

                  <div
                    className={`rounded-xl border bg-white dark:bg-ink-900/80 px-2.5 pt-2 pb-1.5 transition-colors ${
                      dictating
                        ? 'border-red-400 dark:border-red-700 ring-1 ring-red-500/20'
                        : 'border-paper-300 dark:border-ink-700'
                    }`}
                  >
                    <div className="text-xs leading-relaxed min-h-[34px] text-ink-900 dark:text-paper-50">
                      {composerText ? (
                        <span className="animate-panel-in">{composerText}</span>
                      ) : (
                        <span className="text-ink-500 dark:text-ink-400">
                          {dictating ? 'Listening… speak to type' : 'Ask anything about your notes...'}
                        </span>
                      )}
                    </div>

                    <div className="mt-1 flex items-center justify-between gap-1 min-w-0">
                      <div className="flex items-center gap-0.5 min-w-0">
                        <span className="shrink-0 h-5 w-5 flex items-center justify-center r-control text-ink-600 dark:text-ink-400">
                          <Plus className="w-3.5 h-3.5" />
                        </span>

                        <div
                          ref={setTargetRef('modelTrigger')}
                          className={`inline-flex items-center gap-1 px-1 py-0.5 r-control text-[10.5px] font-medium whitespace-nowrap transition-colors ${
                            hoveredTarget === 'modelTrigger' || modelOpen
                              ? 'bg-paper-100 dark:bg-ink-800 text-ink-900 dark:text-paper-50'
                              : 'text-ink-600 dark:text-paper-200'
                          }`}
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={selectedModel.logo}
                            alt=""
                            width={14}
                            height={14}
                            decoding="sync"
                            className="w-3.5 h-3.5 rounded object-cover shrink-0 border border-paper-200 dark:border-ink-700 bg-white"
                          />
                          <span>{selectedModel.name}</span>
                          <ChevronDown className="w-2.5 h-2.5 shrink-0 opacity-60" />
                        </div>
                      </div>

                      <div className="flex items-center gap-0.5 shrink-0">
                        {!dictating && (
                          <div
                            ref={setTargetRef('agentTrigger')}
                            className={`inline-flex items-center gap-0.5 px-1 py-0.5 r-control text-[10.5px] font-medium transition-colors ${
                              hoveredTarget === 'agentTrigger' || agentOpen
                                ? 'bg-paper-100 dark:bg-ink-800 text-ink-900 dark:text-paper-50'
                                : 'text-ink-600 dark:text-paper-200'
                            }`}
                          >
                            {agentic ? (
                              <Shield className="w-2.5 h-2.5 shrink-0" />
                            ) : (
                              <Gauge className="w-2.5 h-2.5 shrink-0" />
                            )}
                            <span>{agentic ? 'Agent' : 'Quick'}</span>
                            <ChevronDown className="w-2.5 h-2.5 shrink-0 opacity-60" />
                          </div>
                        )}

                        {dictating ? (
                          <div
                            ref={setTargetRef('voiceInputBtn')}
                            className="inline-flex items-center gap-1.5 rounded-full bg-ink-900 dark:bg-accent-900/80 pl-2 pr-1 py-0.5 shrink-0"
                          >
                            <span className="flex items-center gap-[2px] h-4" aria-hidden="true">
                              {composerWaveLevels.map((level, idx) => {
                                const clamped = Math.min(100, Math.max(0, level));
                                const h = 3 + Math.round((clamped / 100) * 11);
                                return (
                                  <span
                                    key={idx}
                                    className="w-[2px] rounded-full bg-paper-50 dark:bg-emerald-200 transition-[height] duration-75 ease-out"
                                    style={{ height: `${h}px` }}
                                  />
                                );
                              })}
                            </span>
                            <span className="h-4 w-4 rounded-full bg-paper-50/15 text-paper-50 flex items-center justify-center">
                              <Square className="w-2 h-2 fill-current" />
                            </span>
                          </div>
                        ) : (
                          <div
                            ref={setTargetRef('voiceInputBtn')}
                            className={`relative shrink-0 h-5 w-5 flex items-center justify-center r-control transition-colors ${
                              hoveredTarget === 'voiceInputBtn'
                                ? 'bg-paper-100 dark:bg-ink-800 text-ink-900 dark:text-paper-100'
                                : 'text-ink-600 dark:text-ink-400'
                            }`}
                          >
                            <Mic className="w-3 h-3" />
                          </div>
                        )}

                        <div
                          className={`shrink-0 h-6 w-6 rounded-full flex items-center justify-center transition-colors ${
                            composerText
                              ? 'bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950'
                              : 'bg-ink-400/50 dark:bg-ink-700 text-paper-50 dark:text-ink-400'
                          }`}
                        >
                          <ArrowUp className="w-3 h-3" />
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </aside>
          </div>

          {/* Cursor lives on the camera plane; tip is aligned to exact (0, 0) */}
          <div
            ref={cursorRef}
            aria-hidden="true"
            className={`pointer-events-none absolute left-0 top-0 z-40 transition-opacity duration-300 ${
              cursorVisible ? 'opacity-100' : 'opacity-0'
            }`}
          >
            <div ref={cursorInnerRef} style={{ transformOrigin: '0 0' }} className="relative">
              {clickSeq > 0 && (
                <span
                  key={clickSeq}
                  className={`pointer-events-none absolute left-0 top-0 w-4 h-4 rounded-full border-[1.5px] animate-click-ring ${
                    clickKind === 'right'
                      ? 'border-amber-500 dark:border-amber-300'
                      : 'border-accent-600 dark:border-emerald-400'
                  }`}
                />
              )}

              <svg
                viewBox="0 0 24 24"
                fill="none"
                className={`w-5 h-5 -translate-x-[4.5px] -translate-y-[4.5px] drop-shadow-md transition-transform duration-100 ${
                  clicking ? 'scale-75' : 'scale-100'
                }`}
              >
                <path
                  d="M5.5 5.5l3.9 11.7 2.2-5.6 5.6-2.2-11.7-3.9z"
                  className="stroke-white dark:stroke-ink-950"
                  strokeWidth="5.5"
                  strokeLinejoin="round"
                />
                <path
                  d="M5.5 5.5l3.9 11.7 2.2-5.6 5.6-2.2-11.7-3.9z"
                  className="fill-ink-950 stroke-ink-950 dark:fill-paper-50 dark:stroke-paper-50"
                  strokeWidth="3"
                  strokeLinejoin="round"
                />
              </svg>
              {caption && (
                <div className="mt-0.5 ml-3 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-ink-950/90 dark:bg-paper-50/95 text-paper-50 dark:text-ink-950 text-[10px] font-medium whitespace-nowrap shadow-lg">
                  <span>{caption}</span>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Changelog Panel (in-pane overlay) */}
      {stageTab === 'changelog' && (
        <div className="absolute inset-0 z-20 px-8 xl:px-10 py-3 overflow-y-auto select-text animate-panel-in">
          <div className="max-w-2xl mx-auto rounded-2xl border border-paper-200 dark:border-ink-800 bg-white/95 dark:bg-ink-900/95 backdrop-blur-sm shadow-xl p-6 space-y-5">
            <div className="flex items-start justify-between gap-3 border-b border-paper-200 dark:border-ink-800 pb-4">
              <div>
                <h2 className="text-base font-semibold text-ink-950 dark:text-paper-50">
                  What&apos;s New in Folio
                </h2>
                <p className="text-xs text-ink-500 dark:text-ink-400 mt-0.5">
                  Recent feature releases and workspace improvements.
                </p>
              </div>
              <a
                href={FOLIO_GITHUB_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="h-7 px-2.5 r-control border border-paper-300 dark:border-ink-700 bg-paper-50 dark:bg-ink-950 text-[11px] font-medium text-ink-700 dark:text-paper-200 hover:bg-paper-100 dark:hover:bg-ink-800 inline-flex items-center gap-1.5 shrink-0 transition-colors"
              >
                <GitHubMark className="w-3.5 h-3.5" />
                <span>GitHub</span>
                <ExternalLink className="w-3 h-3 opacity-60" />
              </a>
            </div>

            <div className="space-y-5">
              {FOLIO_CHANGELOG.map((release) => (
                <div
                  key={release.date}
                  className="relative pl-4 border-l-2 border-accent-600/35 dark:border-emerald-400/35 space-y-2"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="px-2 py-0.5 rounded-full text-[10.5px] font-mono font-medium bg-accent-50 dark:bg-accent-900/40 text-accent-700 dark:text-emerald-300">
                      {release.date}
                    </span>
                    <h3 className="text-xs font-semibold text-ink-950 dark:text-paper-50">
                      {release.title}
                    </h3>
                  </div>
                  <ul className="space-y-1.5">
                    {release.items.map((item, idx) => {
                      const style = CHANGELOG_TAG_STYLE[item.tag];
                      return (
                        <li
                          key={idx}
                          className="flex items-start gap-2 text-xs text-ink-700 dark:text-paper-200 leading-relaxed"
                        >
                          <span
                            className={`mt-0.5 shrink-0 px-1.5 py-0.5 r-tag text-[9.5px] font-medium border ${style.cls}`}
                          >
                            {style.label}
                          </span>
                          <span>{item.text}</span>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Feedback & Feature Request Panel (in-pane overlay) */}
      {stageTab === 'feedback' && (
        <div className="absolute inset-0 z-20 px-8 xl:px-10 py-3 overflow-y-auto select-text animate-panel-in flex items-start justify-center">
          <div className="w-full max-w-xl my-auto rounded-2xl border border-paper-200 dark:border-ink-800 bg-white/95 dark:bg-ink-900/95 backdrop-blur-sm shadow-xl p-6 space-y-4">
            <div className="border-b border-paper-200 dark:border-ink-800 pb-3">
              <h2 className="text-base font-semibold text-ink-950 dark:text-paper-50">
                Send Feedback or Request a Feature
              </h2>
              <p className="text-xs text-ink-500 dark:text-ink-400 mt-0.5">
                Have an idea for Folio or spotted something to improve? Your note goes straight to the team.
              </p>
            </div>

            {fbSubmitted ? (
              <div className="py-6 text-center space-y-3">
                <div className="w-11 h-11 mx-auto rounded-full bg-accent-50 dark:bg-accent-900/40 text-accent-600 dark:text-emerald-400 flex items-center justify-center">
                  <CheckCircle2 className="w-6 h-6" />
                </div>
                <div className="space-y-1">
                  <div className="text-sm font-semibold text-ink-950 dark:text-paper-50">
                    Thanks for sharing!
                  </div>
                  <p className="text-xs text-ink-500 dark:text-ink-400 max-w-sm mx-auto">
                    Your submission has been recorded and will be reviewed in the Folio Admin Console.
                  </p>
                </div>
                <div className="flex items-center justify-center gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setFbSubmitted(false)}
                    className="h-8 px-3 r-control text-xs font-medium bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 hover:opacity-90"
                  >
                    Send Another
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setFbSubmitted(false);
                      setStageTab('demo');
                    }}
                    className="h-8 px-3 r-control text-xs border border-paper-300 dark:border-ink-700 text-ink-700 dark:text-paper-200 hover:bg-paper-100 dark:hover:bg-ink-800"
                  >
                    Back to Preview
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={handleFeedbackSubmit} className="space-y-3 text-xs">
                {/* Category pills */}
                <div className="grid grid-cols-3 gap-1.5">
                  {(
                    [
                      ['feature', 'Feature Request', Lightbulb],
                      ['feedback', 'General Feedback', MessageSquarePlus],
                      ['bug', 'Bug Report', Bug],
                    ] as const
                  ).map(([val, label, Icon]) => {
                    const active = fbKind === val;
                    return (
                      <button
                        key={val}
                        type="button"
                        onClick={() => setFbKind(val)}
                        className={`h-8 px-2.5 r-control border font-medium inline-flex items-center justify-center gap-1.5 transition-colors ${
                          active
                            ? 'border-accent-600/50 bg-accent-50 dark:bg-accent-900/40 text-accent-700 dark:text-emerald-300'
                            : 'border-paper-200 dark:border-ink-700 bg-paper-50 dark:bg-ink-950 text-ink-600 dark:text-paper-300 hover:bg-paper-100 dark:hover:bg-ink-800'
                        }`}
                      >
                        <Icon className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">{label}</span>
                      </button>
                    );
                  })}
                </div>

                <div>
                  <label htmlFor="fb-title" className="block font-medium text-ink-700 dark:text-paper-200 mb-1">
                    Summary <span className="text-red-500">*</span>
                  </label>
                  <input
                    id="fb-title"
                    type="text"
                    required
                    maxLength={140}
                    value={fbTitle}
                    onChange={(e) => setFbTitle(e.target.value)}
                    placeholder={
                      fbKind === 'feature'
                        ? 'e.g., Export flashcards to Anki format'
                        : fbKind === 'bug'
                        ? 'e.g., Audio playback pauses on Safari'
                        : 'e.g., Love the new Study Mode audio overview'
                    }
                    className="w-full h-9 px-3 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 text-ink-900 dark:text-paper-50 focus:outline-none focus:border-accent-600"
                  />
                </div>

                <div>
                  <label htmlFor="fb-message" className="block font-medium text-ink-700 dark:text-paper-200 mb-1">
                    Details <span className="text-red-500">*</span>
                  </label>
                  <textarea
                    id="fb-message"
                    required
                    rows={4}
                    maxLength={2000}
                    value={fbMessage}
                    onChange={(e) => setFbMessage(e.target.value)}
                    placeholder="Share how this would help your workflow or steps to reproduce..."
                    className="w-full p-3 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 text-ink-900 dark:text-paper-50 focus:outline-none focus:border-accent-600 resize-none"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div>
                    <label htmlFor="fb-name" className="block font-medium text-ink-700 dark:text-paper-200 mb-1">
                      Your Name <span className="text-ink-400 font-normal">(optional)</span>
                    </label>
                    <input
                      id="fb-name"
                      type="text"
                      maxLength={100}
                      value={fbName}
                      onChange={(e) => setFbName(e.target.value)}
                      placeholder="Alex Rivera"
                      className="w-full h-8 px-2.5 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 text-ink-900 dark:text-paper-50 focus:outline-none focus:border-accent-600"
                    />
                  </div>
                  <div>
                    <label htmlFor="fb-email" className="block font-medium text-ink-700 dark:text-paper-200 mb-1">
                      Email <span className="text-ink-400 font-normal">(optional, for follow-up)</span>
                    </label>
                    <input
                      id="fb-email"
                      type="email"
                      maxLength={160}
                      value={fbEmail}
                      onChange={(e) => setFbEmail(e.target.value)}
                      placeholder="you@example.com"
                      className="w-full h-8 px-2.5 r-control bg-paper-50 dark:bg-ink-950 border border-paper-300 dark:border-ink-700 text-ink-900 dark:text-paper-50 focus:outline-none focus:border-accent-600"
                    />
                  </div>
                </div>

                {turnstileSiteKey && (
                  <div className="pt-1 flex justify-center">
                    <TurnstileWidget
                      siteKey={turnstileSiteKey}
                      darkMode={
                        typeof document !== 'undefined' &&
                        document.documentElement.classList.contains('dark')
                      }
                      resetKey={fbTurnstileReset}
                      onToken={setFbTurnstileToken}
                      onExpire={() => setFbTurnstileToken('')}
                    />
                  </div>
                )}

                {fbErr && (
                  <div
                    role="alert"
                    className="p-2.5 r-control border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300 text-[11px]"
                  >
                    {fbErr}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={fbBusy || (Boolean(turnstileSiteKey) && !fbTurnstileToken)}
                  className="w-full h-9 r-control bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 font-medium inline-flex items-center justify-center gap-1.5 hover:opacity-95 disabled:opacity-55 transition-opacity"
                >
                  {fbBusy ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Send className="w-3.5 h-3.5" />
                  )}
                  <span>{fbBusy ? 'Sending...' : 'Submit Feedback'}</span>
                </button>
              </form>
            )}
          </div>
        </div>
      )}
      </div>

      {/* Step progress indicator: analytical vector liquid detach/merge + unified glass */}
      <div
        ref={stepBarRef}
        className={`relative z-10 flex items-center justify-center gap-1 flex-wrap overflow-visible transition-opacity duration-200 ${
          stageTab === 'demo' ? 'opacity-100' : 'opacity-0 pointer-events-none'
        }`}
      >
        <span
          ref={backdropPillRef}
          aria-hidden="true"
          className="pointer-events-none absolute left-0 top-0 z-0 rounded-full backdrop-blur-md"
          style={{
            width: 0,
            height: 0,
            opacity: 0,
            transform: 'translate3d(0px, 0px, 0)',
          }}
        />

        <svg
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-[1] w-full h-full overflow-visible drop-shadow-[0_5px_14px_rgba(47,93,80,0.28)] dark:drop-shadow-[0_6px_18px_rgba(0,0,0,0.65)]"
        >
          <defs>
            <linearGradient id={liquidFillId} x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="currentColor" stopOpacity="0.94" className="text-white dark:text-ink-800" />
              <stop offset="52%" stopColor="currentColor" stopOpacity="0.82" className="text-[#f4faf7] dark:text-ink-900" />
              <stop offset="100%" stopColor="currentColor" stopOpacity="0.9" className="text-[#d5e8e0] dark:text-[#17332b]" />
            </linearGradient>
            <linearGradient id={liquidSheenId} x1="0%" y1="0%" x2="0%" y2="52%">
              <stop offset="0%" stopColor="#ffffff" className="[stop-opacity:0.82] dark:[stop-opacity:0.24]" />
              <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
            </linearGradient>
          </defs>

          {[0, 1, 2].map((idx) => (
            <g key={idx}>
              <path
                ref={(el) => {
                  slotMainRefs.current[idx] = el;
                }}
                fill={`url(#${liquidFillId})`}
                className="stroke-accent-600/50 dark:stroke-emerald-400/45"
                strokeWidth={1.35}
                style={{ display: 'none' }}
              />
              <path
                ref={(el) => {
                  slotSheenRefs.current[idx] = el;
                }}
                fill={`url(#${liquidSheenId})`}
                stroke="none"
                style={{ display: 'none' }}
              />
            </g>
          ))}
        </svg>

        {DEMO_STEPS.map((step, idx) => {
          const active = idx === activeStepIdx;
          return (
            <button
              key={step.id}
              type="button"
              onClick={() => jumpToStep(idx)}
              ref={(el) => {
                stepItemRefs.current[idx] = el;
              }}
              className={`relative z-10 cursor-pointer inline-flex items-center px-2.5 py-1 rounded-full text-[11px] border border-transparent transition-colors duration-300 ${
                active
                  ? 'text-ink-950 dark:text-paper-50 font-medium'
                  : 'text-ink-600 dark:text-paper-300 hover:text-ink-950 dark:hover:text-paper-50'
              }`}
            >
              <span>{step.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
