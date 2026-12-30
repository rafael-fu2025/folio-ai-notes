import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAdminUser } from '@/lib/auth';
import { apiError, assertSameOrigin, readJson } from '@/lib/api';
import {
  DEFAULT_GEMINI_TRANSCRIBE_MODEL,
  getElevenLabsApiKeys,
  getFishApiKeys,
  getGeminiApiKeys,
  getTranscriptionConfig,
} from '@/lib/transcriptionConfig';
import { DEFAULT_GEMINI_TTS_MODEL } from '@/lib/geminiTts';
import { FISH_TTS_MODEL_OPTIONS } from '@/lib/backupTts';

export const dynamic = 'force-dynamic';

const FETCH_TIMEOUT_MS = 12_000;

const fetchProviderModelsSchema = z.object({
  provider: z.enum(['gemini', 'fish', 'elevenlabs']),
  apiKey: z.string().max(4000).optional(),
  apiKeys: z.array(z.string().max(4000)).max(20).optional(),
});

export interface ProviderOptionItem {
  value: string;
  label: string;
  description?: string;
}

function dedupeKeys(primary: string | undefined, backups: string[] | undefined): string[] {
  const out: string[] = [];
  for (const raw of [primary, ...(backups || [])]) {
    const k = (raw || '').trim();
    if (k && !out.includes(k)) out.push(k);
  }
  return out;
}

async function fetchJsonWithTimeout(
  url: string,
  headers: Record<string, string>
): Promise<{ ok: boolean; status: number; data: unknown; errorText: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    const text = await res.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    return {
      ok: res.ok,
      status: res.status,
      data,
      errorText: !res.ok ? text.replace(/\s+/g, ' ').trim().slice(0, 200) : '',
    };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return { ok: false, status: 504, data: null, errorText: 'Request timed out.' };
    }
    return {
      ok: false,
      status: 502,
      data: null,
      errorText: err instanceof Error ? err.message : 'Network error.',
    };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchGeminiCatalog(keys: string[]) {
  let lastStatus = 0;
  let lastErr = '';
  for (const key of keys) {
    const res = await fetchJsonWithTimeout(
      'https://generativelanguage.googleapis.com/v1beta/models?pageSize=200',
      { 'x-goog-api-key': key, Accept: 'application/json' }
    );
    if (!res.ok) {
      lastStatus = res.status;
      lastErr = res.errorText;
      if (res.status === 401 || res.status === 403 || res.status === 429) continue;
      break;
    }

    const rawModels = Array.isArray((res.data as { models?: unknown })?.models)
      ? ((res.data as { models: Array<Record<string, unknown>> }).models)
      : [];

    const liveModels: ProviderOptionItem[] = [];
    const ttsModels: ProviderOptionItem[] = [];
    const seenLive = new Set<string>();
    const seenTts = new Set<string>();

    const pushLive = (item: ProviderOptionItem) => {
      if (!seenLive.has(item.value)) {
        seenLive.add(item.value);
        liveModels.push(item);
      }
    };
    const pushTts = (item: ProviderOptionItem) => {
      if (!seenTts.has(item.value)) {
        seenTts.add(item.value);
        ttsModels.push(item);
      }
    };

    for (const m of rawModels) {
      const fullName = typeof m.name === 'string' ? m.name.trim() : '';
      const id = fullName.replace(/^models\//, '');
      if (!id || !/^gemini-/i.test(id)) continue;
      const displayName =
        typeof m.displayName === 'string' && m.displayName.trim() ? m.displayName.trim() : id;
      const methods = Array.isArray(m.supportedGenerationMethods)
        ? m.supportedGenerationMethods.filter((x): x is string => typeof x === 'string')
        : [];
      const isTts = /tts/i.test(id);
      const isLive =
        methods.includes('bidiGenerateContent') ||
        /live|transcribe|native-audio/i.test(id);

      if (isTts) {
        pushTts({ value: id, label: displayName, description: id });
      }
      if (isLive) {
        pushLive({ value: id, label: displayName, description: id });
      }
    }

    // Ensure built-in defaults are always selectable even if not listed under v1beta/models
    pushLive({
      value: DEFAULT_GEMINI_TRANSCRIBE_MODEL,
      label: DEFAULT_GEMINI_TRANSCRIBE_MODEL,
      description: 'Default Gemini Live transcription model',
    });
    pushTts({
      value: DEFAULT_GEMINI_TTS_MODEL,
      label: DEFAULT_GEMINI_TTS_MODEL,
      description: 'Default Gemini TTS model',
    });

    // If no explicit TTS models came back, also include Gemini 2.5/3 generateContent models
    if (ttsModels.length <= 1) {
      for (const m of rawModels) {
        const id = (typeof m.name === 'string' ? m.name : '').replace(/^models\//, '').trim();
        if (!/^gemini-(2\.5|3)/i.test(id)) continue;
        const displayName =
          typeof m.displayName === 'string' && m.displayName.trim() ? m.displayName.trim() : id;
        pushTts({ value: id, label: displayName, description: id });
      }
    }

    return {
      ok: true as const,
      liveModels,
      ttsModels,
      message: `Fetched ${liveModels.length} Live model${liveModels.length === 1 ? '' : 's'} and ${ttsModels.length} TTS model${ttsModels.length === 1 ? '' : 's'} from Gemini.`,
    };
  }

  return {
    ok: false as const,
    status: lastStatus || 502,
    message:
      lastStatus === 401 || lastStatus === 403
        ? 'Gemini rejected the API key. Check your Gemini key in Google AI Studio.'
        : lastStatus === 429
        ? 'Gemini rate limit reached while fetching models.'
        : `Could not fetch Gemini models (${lastStatus ? `HTTP ${lastStatus}` : lastErr || 'network error'}).`,
  };
}

async function fetchFishCatalog(keys: string[]) {
  let lastStatus = 0;
  let lastErr = '';
  for (const key of keys) {
    const headers = {
      Authorization: `Bearer ${key}`,
      Accept: 'application/json',
    };
    const [selfRes, publicRes] = await Promise.all([
      fetchJsonWithTimeout('https://api.fish.audio/model?self=true&page_size=30', headers),
      fetchJsonWithTimeout('https://api.fish.audio/model?page_size=40&sort_by=score', headers),
    ]);

    const primaryOk = selfRes.ok || publicRes.ok;
    if (!primaryOk) {
      lastStatus = publicRes.status || selfRes.status;
      lastErr = publicRes.errorText || selfRes.errorText;
      if (
        lastStatus === 401 ||
        lastStatus === 402 ||
        lastStatus === 403 ||
        lastStatus === 429
      ) {
        continue;
      }
      break;
    }

    const voices: ProviderOptionItem[] = [
      { value: '', label: 'Default Fish Voice', description: 'System default (no reference ID)' },
    ];
    const seen = new Set<string>(['']);

    const extractItems = (payload: unknown): Array<Record<string, unknown>> => {
      if (!payload || typeof payload !== 'object') return [];
      const items = (payload as { items?: unknown }).items;
      return Array.isArray(items) ? (items as Array<Record<string, unknown>>) : [];
    };

    const addItems = (items: Array<Record<string, unknown>>, sourceLabel: string) => {
      for (const item of items) {
        const id = typeof item._id === 'string' ? item._id.trim() : '';
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const title =
          typeof item.title === 'string' && item.title.trim() ? item.title.trim().slice(0, 80) : id;
        const langs = Array.isArray(item.languages)
          ? item.languages.filter((l): l is string => typeof l === 'string').slice(0, 3).join(', ')
          : '';
        voices.push({
          value: id,
          label: title,
          description: [sourceLabel, langs, id.slice(0, 10)].filter(Boolean).join(' · '),
        });
      }
    };

    if (selfRes.ok) addItems(extractItems(selfRes.data), 'Your voice');
    if (publicRes.ok) addItems(extractItems(publicRes.data), 'Public');

    const models: ProviderOptionItem[] = FISH_TTS_MODEL_OPTIONS.map((m) => ({
      value: m.value,
      label: m.label,
      description: m.description,
    }));

    return {
      ok: true as const,
      models,
      voices,
      message: `Fetched ${Math.max(0, voices.length - 1)} Fish Audio voice${voices.length - 1 === 1 ? '' : 's'} and ${models.length} TTS engines.`,
    };
  }

  return {
    ok: false as const,
    status: lastStatus || 502,
    message:
      lastStatus === 401 || lastStatus === 403
        ? 'Fish Audio rejected the API key. Check your key at fish.audio.'
        : lastStatus === 402
        ? 'Fish Audio account has insufficient credits (HTTP 402).'
        : lastStatus === 429
        ? 'Fish Audio rate limit reached while fetching voices.'
        : `Could not fetch Fish Audio voices (${lastStatus ? `HTTP ${lastStatus}` : lastErr || 'network error'}).`,
  };
}

async function fetchElevenLabsCatalog(keys: string[]) {
  let lastStatus = 0;
  let lastErr = '';
  for (const key of keys) {
    const headers = {
      'xi-api-key': key,
      Accept: 'application/json',
    };
    const [modelsRes, voicesRes] = await Promise.all([
      fetchJsonWithTimeout('https://api.elevenlabs.io/v1/models', headers),
      fetchJsonWithTimeout('https://api.elevenlabs.io/v1/voices', headers),
    ]);

    if (!modelsRes.ok && !voicesRes.ok) {
      lastStatus = modelsRes.status || voicesRes.status;
      lastErr = modelsRes.errorText || voicesRes.errorText;
      if (
        lastStatus === 401 ||
        lastStatus === 402 ||
        lastStatus === 403 ||
        lastStatus === 429
      ) {
        continue;
      }
      break;
    }

    const models: ProviderOptionItem[] = [];
    const seenModels = new Set<string>();
    const rawModels = Array.isArray(modelsRes.data)
      ? (modelsRes.data as Array<Record<string, unknown>>)
      : [];
    for (const m of rawModels) {
      const id = typeof m.model_id === 'string' ? m.model_id.trim() : '';
      if (!id || seenModels.has(id)) continue;
      if (m.can_do_text_to_speech === false) continue;
      seenModels.add(id);
      const name = typeof m.name === 'string' && m.name.trim() ? m.name.trim() : id;
      models.push({
        value: id,
        label: name,
        description: id,
      });
    }

    const voices: ProviderOptionItem[] = [];
    const seenVoices = new Set<string>();
    const rawVoices =
      voicesRes.data && typeof voicesRes.data === 'object' && Array.isArray((voicesRes.data as { voices?: unknown }).voices)
        ? ((voicesRes.data as { voices: Array<Record<string, unknown>> }).voices)
        : [];
    for (const v of rawVoices) {
      const id = typeof v.voice_id === 'string' ? v.voice_id.trim() : '';
      if (!id || seenVoices.has(id)) continue;
      seenVoices.add(id);
      const name = typeof v.name === 'string' && v.name.trim() ? v.name.trim() : id;
      const category = typeof v.category === 'string' ? v.category : '';
      const labelsObj =
        v.labels && typeof v.labels === 'object' ? (v.labels as Record<string, unknown>) : {};
      const accent = typeof labelsObj.accent === 'string' ? labelsObj.accent : '';
      const gender = typeof labelsObj.gender === 'string' ? labelsObj.gender : '';
      voices.push({
        value: id,
        label: name,
        description: [category, accent, gender].filter(Boolean).join(' · ') || id,
      });
    }

    return {
      ok: true as const,
      models,
      voices,
      message: `Fetched ${models.length} TTS model${models.length === 1 ? '' : 's'} and ${voices.length} voice${voices.length === 1 ? '' : 's'} from ElevenLabs.`,
    };
  }

  return {
    ok: false as const,
    status: lastStatus || 502,
    message:
      lastStatus === 401 || lastStatus === 403
        ? 'ElevenLabs rejected the API key. Check your key at elevenlabs.io.'
        : lastStatus === 429
        ? 'ElevenLabs rate limit reached while fetching models.'
        : `Could not fetch ElevenLabs models (${lastStatus ? `HTTP ${lastStatus}` : lastErr || 'network error'}).`,
  };
}

export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    await requireAdminUser();
    const body = await readJson(req, fetchProviderModelsSchema, 64_000);
    const stored = await getTranscriptionConfig();
    const typed = dedupeKeys(body.apiKey, body.apiKeys);

    if (body.provider === 'gemini') {
      const keys = typed.length > 0 ? typed : getGeminiApiKeys(stored);
      if (keys.length === 0) {
        return NextResponse.json(
          { ok: false, error: 'Enter or save a Gemini API key first.' },
          { status: 400 }
        );
      }
      const res = await fetchGeminiCatalog(keys);
      if (!res.ok) {
        return NextResponse.json({ ok: false, error: res.message }, { status: 400 });
      }
      return NextResponse.json({
        ok: true,
        provider: 'gemini',
        liveModels: res.liveModels,
        ttsModels: res.ttsModels,
        message: res.message,
      });
    }

    if (body.provider === 'fish') {
      const keys = typed.length > 0 ? typed : getFishApiKeys(stored);
      if (keys.length === 0) {
        return NextResponse.json(
          { ok: false, error: 'Enter or save a Fish Audio API key first.' },
          { status: 400 }
        );
      }
      const res = await fetchFishCatalog(keys);
      if (!res.ok) {
        return NextResponse.json({ ok: false, error: res.message }, { status: 400 });
      }
      return NextResponse.json({
        ok: true,
        provider: 'fish',
        models: res.models,
        voices: res.voices,
        message: res.message,
      });
    }

    const keys = typed.length > 0 ? typed : getElevenLabsApiKeys(stored);
    if (keys.length === 0) {
      return NextResponse.json(
        { ok: false, error: 'Enter or save an ElevenLabs API key first.' },
        { status: 400 }
      );
    }
    const res = await fetchElevenLabsCatalog(keys);
    if (!res.ok) {
      return NextResponse.json({ ok: false, error: res.message }, { status: 400 });
    }
    return NextResponse.json({
      ok: true,
      provider: 'elevenlabs',
      models: res.models,
      voices: res.voices,
      message: res.message,
    });
  } catch (err) {
    return apiError(err);
  }
}
