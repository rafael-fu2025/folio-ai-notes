import { WorkspaceTier } from './types';

export interface TierSpec {
  id: WorkspaceTier;
  label: string;
  description: string;
  maxNotes: number | null;
  maxNotebooks: number | null;
  allowTeamSharing: boolean;
}

export const WORKSPACE_TIERS: Record<WorkspaceTier, TierSpec> = {
  personal: {
    id: 'personal',
    label: 'Personal',
    description: 'Core private workspace for everyday notes and study.',
    maxNotes: 500,
    maxNotebooks: 20,
    allowTeamSharing: false,
  },
  pro: {
    id: 'pro',
    label: 'Expanded',
    description: 'Expanded workspace with unlimited notebooks, study mode, and media imports.',
    maxNotes: 5000,
    maxNotebooks: null,
    allowTeamSharing: true,
  },
  team: {
    id: 'team',
    label: 'Team',
    description: 'Unlimited workspace with shared summaries, handoffs, and multi-user access.',
    maxNotes: null,
    maxNotebooks: null,
    allowTeamSharing: true,
  },
};

export function normalizeTier(raw?: string | null): WorkspaceTier {
  if (raw === 'pro' || raw === 'team') return raw;
  return 'personal';
}
