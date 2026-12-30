/**
 * Client-safe definitions for multi-key API routing strategies.
 * Shared across Web Search (Serper), AI Provider (LLM), and Transcription/Voice
 * (Gemini, Fish Audio, ElevenLabs).
 */

export const KEY_ROTATION_STRATEGIES = [
  'failover',
  'sticky',
  'round_robin',
  'random',
  'least_used',
] as const;

export type KeyRotationStrategy = (typeof KEY_ROTATION_STRATEGIES)[number];

export const DEFAULT_KEY_ROTATION_STRATEGY: KeyRotationStrategy = 'failover';

export interface KeyRotationOption {
  value: KeyRotationStrategy;
  label: string;
  shortLabel: string;
  description: string;
}

export const KEY_ROTATION_OPTIONS: readonly KeyRotationOption[] = [
  {
    value: 'failover',
    label: 'Sequential Failover (Drain Key #1 First)',
    shortLabel: 'Drain Primary First',
    description:
      'Always starts with the primary key and exhausts it before moving to Backup #1, #2, etc. in order.',
  },
  {
    value: 'sticky',
    label: 'Sticky Active Key (Stay on Working Key)',
    shortLabel: 'Sticky Active Key',
    description:
      'Drains one key at a time, but once a key fails or runs out of credits it stays on the working backup instead of retrying the empty key every time.',
  },
  {
    value: 'round_robin',
    label: 'Round Robin (Rotate Every Request)',
    shortLabel: 'Round Robin',
    description:
      'Spreads requests evenly across all keys in rotation (1 → 2 → 3 → 1), with automatic failover if a key errors.',
  },
  {
    value: 'random',
    label: 'Random Spread (Serverless Load Balance)',
    shortLabel: 'Random Spread',
    description:
      'Picks a random starting key on each request — ideal for parallel serverless instances to distribute traffic and rate limits evenly.',
  },
  {
    value: 'least_used',
    label: 'Smart Health / Least Used (Auto-Cooldown)',
    shortLabel: 'Least Used + Cooldown',
    description:
      'Routes to the least-used healthy key first and temporarily cools down rate-limited or failing keys.',
  },
] as const;

export function normalizeKeyRotationStrategy(
  raw: string | null | undefined
): KeyRotationStrategy {
  const v = String(raw || '').trim().toLowerCase();
  if ((KEY_ROTATION_STRATEGIES as readonly string[]).includes(v)) {
    return v as KeyRotationStrategy;
  }
  return DEFAULT_KEY_ROTATION_STRATEGY;
}

export function getKeyRotationOption(
  strategy: string | null | undefined
): KeyRotationOption {
  const normalized = normalizeKeyRotationStrategy(strategy);
  return (
    KEY_ROTATION_OPTIONS.find((opt) => opt.value === normalized) ??
    KEY_ROTATION_OPTIONS[0]
  );
}
