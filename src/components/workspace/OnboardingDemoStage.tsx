'use client';

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  AudioLines,
  Check,
  CheckSquare,
  ChevronDown,
  FileText,
  Gauge,
  Mic,
  Monitor,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Shield,
  Sparkles,
  Square,
  X,
} from 'lucide-react';
import { ONBOARDING_MODEL_ICONS } from '@/lib/onboardingModelIcons';
import { sampleLiquidTransition, type PillRect } from '@/lib/liquidPillPath';

type TargetKey =
  | 'audioTab'
  | 'transcribeBtn'
  | 'modeSplit'
  | 'modelTrigger'
  | 'modelOption'
  | 'agentTrigger'
  | 'agentOption'
  | 'voiceInputBtn'
  | 'summarizeBtn';

interface DemoStep {
  id: string;
  label: string;
}

const DEMO_STEPS: DemoStep[] = [
  { id: 'audio', label: 'Audio Input' },
  { id: 'transcribe', label: 'Live Transcript' },
  { id: 'view', label: 'Editor Mode' },
  { id: 'model', label: 'Model Selector' },
  { id: 'voice', label: 'Voice & Agent' },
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

// True desktop display size (1320x800) scaled down cleanly in overview (~0.52x)
// so every UI component sits naturally without crowding, then zoomed in (~2.25x)
// to 1.15x+ native clarity centered on the cursor.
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
  const rawId = useId().replace(/:/g, '');
  const liquidFillId = `folio-liquid-fill-${rawId}`;
  const liquidSheenId = `folio-liquid-sheen-${rawId}`;

  const targetRefs = useRef<Record<TargetKey, HTMLElement | null>>({
    audioTab: null,
    transcribeBtn: null,
    modeSplit: null,
    modelTrigger: null,
    modelOption: null,
    agentTrigger: null,
    agentOption: null,
    voiceInputBtn: null,
    summarizeBtn: null,
  });

  const setTargetRef = useCallback(
    (key: TargetKey) => (el: HTMLElement | null) => {
      targetRefs.current[key] = el;
    },
    []
  );

  // Scripted UI states matching the real Folio workspace
  const [audioSource, setAudioSource] = useState<'mic' | 'meeting'>('mic');
  const [recording, setRecording] = useState(false);
  const [transcriptCount, setTranscriptCount] = useState(0);
  const [editorMode, setEditorMode] = useState<'write' | 'split' | 'read'>('write');
  const [modelOpen, setModelOpen] = useState(false);
  const [selectedModel, setSelectedModel] = useState<DemoModelOption>(DEMO_MODELS[0]);
  const [agentOpen, setAgentOpen] = useState(false);
  const [agentic, setAgentic] = useState(false);
  const [dictating, setDictating] = useState(false);
  const [composerText, setComposerText] = useState('');
  const [summarized, setSummarized] = useState(false);
  const [activeStepIdx, setActiveStepIdx] = useState(0);
  const [hoveredTarget, setHoveredTarget] = useState<TargetKey | null>(null);
  const [clicking, setClicking] = useState(false);
  const [clickSeq, setClickSeq] = useState(0);
  const [caption, setCaption] = useState('');
  const [cursorVisible, setCursorVisible] = useState(false);
  const [paused, setPaused] = useState(false);
  const [runSeed, setRunSeed] = useState(0);
  const [waveTick, setWaveTick] = useState(0);

  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  // Animate audio waves whenever live capture or voice dictation is active
  useEffect(() => {
    if ((!recording && !dictating) || paused) return;
    const id = setInterval(() => {
      setWaveTick((t) => t + 1);
    }, 95);
    return () => clearInterval(id);
  }, [recording, dictating, paused]);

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

    // Initial mount, reduced motion, or no meaningful travel → settle instantly.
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

  // Measure the outer 60% viewport so camera centering & base fit scale stay exact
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
      setAudioSource('meeting');
      setRecording(true);
      setTranscriptCount(2);
      setEditorMode('split');
      setSelectedModel(DEMO_MODELS[1]);
      setAgentic(true);
      setDictating(true);
      setComposerText('Extract action items');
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
          // Keep pointer + caption readable regardless of zoom level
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

    const glideTo = (getPoint: () => Point, dur = 640) =>
      new Promise<void>((resolve) => {
        const from = { x: goal.x, y: goal.y };
        const target = getPoint();
        const dx = target.x - from.x;
        const dy = target.y - from.y;
        const dist = Math.hypot(dx, dy) || 1;
        const arc = Math.min(dist * 0.14, 46) * (dx >= 0 ? -1 : 1);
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

    const clickTarget = async (key: TargetKey, fallback: Point, onPress: () => void) => {
      if (cancelled) return;
      await glideTo(() => pointFor(key, fallback), 140);
      if (cancelled) return;
      setHoveredTarget(key);
      await sleep(110);
      if (cancelled) return;
      setClicking(true);
      setClickSeq((s) => s + 1);
      await sleep(120);
      if (cancelled) return;
      onPress();
      await sleep(160);
      if (cancelled) return;
      setClicking(false);
      setHoveredTarget(null);
    };

    const resetScene = () => {
      setAudioSource('mic');
      setRecording(false);
      setTranscriptCount(0);
      setEditorMode('write');
      setModelOpen(false);
      setSelectedModel(DEMO_MODELS[0]);
      setAgentOpen(false);
      setAgentic(false);
      setDictating(false);
      setComposerText('');
      setSummarized(false);
      setHoveredTarget(null);
      setCaption('');
      setClickSeq(0);
      setCameraZoom(1);
    };

    const runTour = async () => {
      let firstRun = true;
      while (!cancelled) {
        resetScene();
        setActiveStepIdx(0);
        if (firstRun) {
          goal.x = shown.x = STAGE_WIDTH * 0.52;
          goal.y = shown.y = STAGE_HEIGHT * 0.5;
          firstRun = false;
        } else {
          // Glide cursor cleanly back to center on the full unzoomed UI (no fade/cut)
          await glideTo(() => ({ x: STAGE_WIDTH * 0.52, y: STAGE_HEIGHT * 0.5 }), 650);
        }
        setCursorVisible(true);
        // Hold full unzoomed UI cleanly at the start of every cycle
        await sleep(1300);
        if (cancelled) break;

        // 1. Audio Input Support: switch from Mic to Tab / Device Audio
        setActiveStepIdx(0);
        setCaption('Capture tab or device audio');
        setCameraZoom(2.25);
        await glideTo(() => pointFor('audioTab', { x: 420, y: 600 }), 700);
        await clickTarget('audioTab', { x: 420, y: 600 }, () => setAudioSource('meeting'));
        await sleep(550);
        if (cancelled) break;

        // 2. Live Transcription + live audio wave meter -> raw timestamped transcript
        setActiveStepIdx(1);
        setCaption('Live audio input & wave');
        await glideTo(() => pointFor('transcribeBtn', { x: 840, y: 26 }), 740);
        await clickTarget('transcribeBtn', { x: 840, y: 26 }, () => setRecording(true));
        await sleep(680);
        setCaption('Timestamped raw transcript');
        setCameraZoom(1.0);
        await sleep(380);
        setTranscriptCount(1);
        await sleep(800);
        setTranscriptCount(2);
        await sleep(650);
        if (cancelled) break;

        // 3. Editor Mode Selector: zoom & click Split
        setActiveStepIdx(2);
        setCaption('Switch editor mode');
        setCameraZoom(2.25);
        await glideTo(() => pointFor('modeSplit', { x: 740, y: 26 }), 620);
        await clickTarget('modeSplit', { x: 740, y: 26 }, () => setEditorMode('split'));
        await sleep(820);
        if (cancelled) break;

        // 4. Model Selector: open dropdown with real icons & pick Gemini 4 Hydrogen
        setActiveStepIdx(3);
        setCaption('Switch AI model');
        await glideTo(() => pointFor('modelTrigger', { x: 1060, y: 755 }), 760);
        await clickTarget('modelTrigger', { x: 1060, y: 755 }, () => setModelOpen(true));
        await sleep(340);
        await glideTo(() => pointFor('modelOption', { x: 1080, y: 625 }), 420);
        await clickTarget('modelOption', { x: 1080, y: 625 }, () => {
          setSelectedModel(DEMO_MODELS[1]);
          setModelOpen(false);
        });
        await sleep(580);
        if (cancelled) break;

        // 5. Assistant Mode Selector + Voice Audio Wave + Summarize
        setActiveStepIdx(4);
        setCaption('Enable Agent mode');
        await glideTo(() => pointFor('agentTrigger', { x: 1200, y: 755 }), 460);
        await clickTarget('agentTrigger', { x: 1200, y: 755 }, () => setAgentOpen(true));
        await sleep(320);
        await glideTo(() => pointFor('agentOption', { x: 1180, y: 650 }), 400);
        await clickTarget('agentOption', { x: 1180, y: 650 }, () => {
          setAgentic(true);
          setAgentOpen(false);
        });
        await sleep(380);

        setCaption('Voice input with live wave');
        await glideTo(() => pointFor('voiceInputBtn', { x: 1255, y: 755 }), 420);
        await clickTarget('voiceInputBtn', { x: 1255, y: 755 }, () => {
          setDictating(true);
        });
        await sleep(520);
        setComposerText('Extract action items');
        await sleep(850);
        setDictating(false);

        setCaption('Summarize when finished');
        await glideTo(() => pointFor('summarizeBtn', { x: 890, y: 600 }), 720);
        await clickTarget('summarizeBtn', { x: 890, y: 600 }, () => {
          setRecording(false);
          setSummarized(true);
        });
        await sleep(380);
        // Smoothly pull back to show the full unzoomed workspace at the end
        setCameraZoom(1.0);
        setCaption('Ready for your notes');
        await sleep(2200);
        setCaption('');
        await sleep(300);
      }
    };

    rafId = requestAnimationFrame(frame);
    void runTour();

    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
    };
  }, [runSeed]);

  return (
    <div className="hidden lg:flex flex-col justify-between h-full min-h-0 p-8 xl:p-10 bg-paper-100 dark:bg-ink-950 border-r border-paper-200 dark:border-ink-800 relative overflow-hidden select-none">
      {/* Subtle ambient glow (no dots) */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
        <div className="absolute -top-36 -left-24 h-[28rem] w-[28rem] rounded-full bg-accent-600/10 dark:bg-accent-600/15 blur-3xl" />
        <div className="absolute -bottom-36 -right-24 h-[28rem] w-[28rem] rounded-full bg-paper-300/60 dark:bg-accent-900/20 blur-3xl" />
      </div>

      {/* Top brand bar */}
      <div className="relative z-10 flex items-center justify-between">
        <div className="flex items-center gap-2.5">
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
          <span className="text-sm font-semibold tracking-tight text-ink-950 dark:text-paper-50">
            Folio
          </span>
        </div>

        <div className="flex items-center gap-1.5">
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
              setPaused(false);
              setRunSeed((s) => s + 1);
            }}
            aria-label="Replay walkthrough"
            className="h-7 w-7 r-control border border-paper-300/80 dark:border-ink-700 bg-white/90 dark:bg-ink-900/90 backdrop-blur-sm text-ink-700 dark:text-paper-200 hover:bg-white dark:hover:bg-ink-800 flex items-center justify-center transition-colors"
          >
            <RotateCcw className="w-3 h-3" />
          </button>
        </div>
      </div>

      {/* Full-column camera viewport */}
      <div
        ref={viewportRef}
        className="relative z-10 flex-1 min-h-0 -mx-8 xl:-mx-10 my-2 overflow-hidden"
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
            {/* Left sidebar (real w-56 width) */}
            <div className="w-56 shrink-0 border-r border-paper-200 dark:border-ink-800 bg-paper-100/70 dark:bg-ink-900/70 p-3 flex flex-col justify-between text-xs">
              <div className="space-y-3">
                <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-ink-500 dark:text-ink-400">
                  Workspace
                </div>
                <div className="space-y-1">
                  <div className="px-2.5 py-2 r-control bg-white dark:bg-ink-800 border border-paper-200 dark:border-ink-700 font-medium text-ink-950 dark:text-paper-50 shadow-sm truncate">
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
                  <div className="px-2.5 py-1.5 text-ink-600 dark:text-ink-400 truncate">
                    Weekly 1:1
                  </div>
                </div>
              </div>
              <div className="px-2.5 py-1.5 r-control bg-accent-50 dark:bg-accent-900/40 text-accent-700 dark:text-emerald-300 font-medium text-[11px] text-center">
                Workspace Sync
              </div>
            </div>

            {/* Center editor + transcript drawer */}
            <div className="flex-1 min-w-0 flex flex-col bg-white dark:bg-ink-900">
              {/* Top header */}
              <div className="h-12 px-4 border-b border-paper-200 dark:border-ink-800 flex items-center justify-between gap-2 shrink-0">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="text-xs font-medium text-ink-500">All Notes</span>
                  <span className="text-ink-400">/</span>
                  <span className="text-xs font-semibold truncate">Product Sync — Q4</span>
                </div>

                <div className="flex items-center gap-2">
                  {/* Editor Mode Selector */}
                  <div className="flex items-center p-0.5 r-control bg-paper-100 dark:bg-ink-900 border border-paper-200 dark:border-ink-800">
                    {(['write', 'split', 'read'] as const).map((m) => (
                      <span
                        key={m}
                        ref={m === 'split' ? setTargetRef('modeSplit') : undefined}
                        className={`px-2.5 py-1 r-tag text-[11px] font-medium capitalize transition-all ${
                          editorMode === m
                            ? 'bg-white dark:bg-ink-800 shadow-sm text-ink-950 dark:text-paper-50'
                            : hoveredTarget === 'modeSplit' && m === 'split'
                            ? 'text-ink-900 dark:text-paper-100 bg-paper-200/70 dark:bg-ink-700/70'
                            : 'text-ink-500'
                        }`}
                      >
                        {m}
                      </span>
                    ))}
                  </div>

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

                  <div className="p-1.5 r-control bg-paper-200 dark:bg-ink-800 text-ink-950 dark:text-paper-50">
                    <AudioLines className="w-4 h-4" />
                  </div>
                </div>
              </div>

              {/* Editor body */}
              <div
                className={`flex-1 min-h-0 p-6 text-sm leading-7 overflow-hidden ${
                  editorMode === 'split' ? 'grid grid-cols-2 gap-6' : ''
                }`}
              >
                <div className="space-y-2.5 font-mono text-xs leading-6 text-ink-700 dark:text-paper-200">
                  <div className="font-sans text-lg font-semibold text-ink-950 dark:text-paper-50 tracking-tight">
                    Product Sync — Q4
                  </div>
                  {transcriptCount === 0 && !summarized && (
                    <div className="text-ink-500 dark:text-ink-400">Ready to capture meeting notes...</div>
                  )}
                  {transcriptCount >= 1 && !summarized && (
                    <>
                      <div className="text-ink-500 font-semibold pt-2">## Transcript</div>
                      <div className="animate-panel-in">
                        <span className="text-ink-500 dark:text-ink-400">[00:02]</span> Ship mobile capture polish by Friday.
                      </div>
                    </>
                  )}
                  {transcriptCount >= 2 && !summarized && (
                    <div className="animate-panel-in">
                      <span className="text-ink-500 dark:text-ink-400">[00:07]</span> @Sarah to share Q4 metrics with design.
                    </div>
                  )}
                  {summarized && (
                    <div className="space-y-1.5 animate-panel-in pt-1">
                      <div className="text-accent-700 dark:text-emerald-300 font-semibold">
                        ## Summary
                      </div>
                      <div>- Ship mobile capture polish by Friday.</div>
                      <div>- [ ] Share Q4 metrics with design @Sarah</div>
                    </div>
                  )}
                </div>

                {editorMode === 'split' && (
                  <div className="border-l border-paper-200 dark:border-ink-800 pl-6 space-y-2.5 animate-panel-in">
                    <div className="text-lg font-semibold text-ink-950 dark:text-paper-50 tracking-tight">
                      Product Sync — Q4
                    </div>
                    {!summarized ? (
                      <div className="space-y-2 text-xs text-ink-600 dark:text-paper-200">
                        <div>
                          <span className="font-mono text-[11px] text-ink-500 dark:text-ink-400">[00:02]</span> Ship
                          mobile capture polish by Friday.
                        </div>
                        {transcriptCount >= 2 && (
                          <div>
                            <span className="font-mono text-[11px] text-ink-500 dark:text-ink-400">[00:07]</span>{' '}
                            @Sarah to share Q4 metrics with design.
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="space-y-2 text-xs text-ink-700 dark:text-paper-200">
                        <div className="font-semibold text-accent-700 dark:text-emerald-300 text-sm">
                          Summary
                        </div>
                        <div>• Ship mobile capture polish by Friday.</div>
                        <div className="flex items-center gap-2">
                          <CheckSquare className="w-3.5 h-3.5 text-accent-600 dark:text-emerald-400" />
                          <span>Share Q4 metrics with design @Sarah</span>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Bottom Transcript panel */}
              <div className="border-t border-paper-200 dark:border-ink-800 bg-paper-50 dark:bg-ink-900 shrink-0">
                <div className="px-4 py-2 flex items-center justify-between gap-2 border-b border-paper-200 dark:border-ink-800 text-xs">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold">Transcript ({transcriptCount})</span>
                    {/* Audio source selector */}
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
                    <span
                      ref={setTargetRef('summarizeBtn')}
                      className={`h-6 px-2 r-control font-medium inline-flex items-center gap-1 transition-all ${
                        hoveredTarget === 'summarizeBtn'
                          ? 'bg-accent-600 text-white shadow-sm'
                          : 'bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950'
                      }`}
                    >
                      <Sparkles className="w-3 h-3" />
                      Summarize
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

                {/* Live transcript row */}
                <div className="p-3 space-y-2 text-xs">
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

            {/* Right AI Assistant panel (spacious width so full model names fit cleanly) */}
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

              {/* Chat body */}
              <div className="flex-1 min-h-0 px-3 pt-3.5 pb-3 space-y-2.5 text-xs overflow-hidden">
                <div className="r-panel bg-white dark:bg-ink-950 border border-paper-200 dark:border-ink-800 p-3.5 text-ink-500 space-y-2">
                  <p className="leading-relaxed">
                    Ask anything about your notes—summarize meetings, pull out decisions, or search across your workspace.
                  </p>
                  <p className="text-[11px] text-ink-500 dark:text-ink-400 truncate">
                    Model: {selectedModel.name}
                  </p>
                </div>

                {agentic && (
                  <div className="flex justify-end pl-6 animate-panel-in">
                    <div className="w-fit max-w-full rounded-xl bg-ink-900 dark:bg-paper-100 text-paper-50 dark:text-ink-950 px-3.5 py-2.5 text-xs">
                      {composerText || 'Extract action items from this meeting'}
                    </div>
                  </div>
                )}
              </div>

              {/* Original ChatComposer layout */}
              <div className="px-2.5 pb-2.5 pt-1 shrink-0 relative">
                {/* Simulated Model Dropdown Menu (kept mounted with inline icons for 0ms render) */}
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

                {/* Simulated Agent Mode Dropdown Menu (kept mounted for 0ms render) */}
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

                {/* Outer composer container matching ChatComposer.tsx */}
                <div className="rounded-2xl border border-paper-200 dark:border-ink-800 bg-paper-100/70 dark:bg-ink-950/70 p-1.5">
                  {/* Top row: scope pill */}
                  <div className="flex items-center justify-between gap-2 px-0.5 pb-1.5">
                    <span className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium bg-paper-200/90 dark:bg-ink-800 text-ink-800 dark:text-paper-100">
                      <span>This note</span>
                      <ChevronDown className="w-3 h-3 opacity-70" />
                    </span>
                  </div>

                  {/* Inner bordered input box */}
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

                    {/* Bottom toolbar matching ChatComposer */}
                    <div className="mt-1 flex items-center justify-between gap-1 min-w-0">
                      <div className="flex items-center gap-0.5 min-w-0">
                        <span className="shrink-0 h-5 w-5 flex items-center justify-center r-control text-ink-600 dark:text-ink-400">
                          <Plus className="w-3.5 h-3.5" />
                        </span>

                        {/* Model selector trigger (compact, full display name shown) */}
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

                      {/* Mode selector (hidden when audio wave input is active) + Voice wave/mic + Send */}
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
              {/* Compact, centered click ring at exact cursor tip (0, 0) */}
              {clickSeq > 0 && (
                <span
                  key={clickSeq}
                  className="pointer-events-none absolute left-0 top-0 w-4 h-4 rounded-full border-[1.5px] border-accent-600 dark:border-emerald-400 animate-click-ring"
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

      {/* Step progress indicator: analytical vector liquid detach/merge + unified glass */}
      <div
        ref={stepBarRef}
        className="relative z-10 flex items-center justify-center gap-1.5 flex-wrap overflow-visible"
      >
        {/* Backdrop blur layer */}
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

        {/* Unified Liquid-Glass SVG (3 pre-allocated path slots: main + sheen) */}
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
              onClick={() => setActiveStepIdx(idx)}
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
