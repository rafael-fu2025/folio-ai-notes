'use client';

import { Shuffle } from 'lucide-react';
import { CustomSelect } from '@/components/ui/CustomSelect';
import {
  KEY_ROTATION_OPTIONS,
  getKeyRotationOption,
  type KeyRotationStrategy,
} from '@/lib/keyRotationOptions';

interface KeyStrategySelectProps {
  id: string;
  value: KeyRotationStrategy;
  onChange: (next: KeyRotationStrategy) => void;
  label?: string;
  compact?: boolean;
}

const SELECT_OPTIONS = KEY_ROTATION_OPTIONS.map((opt) => ({
  value: opt.value,
  label: opt.label,
}));

export function KeyStrategySelect({
  id,
  value,
  onChange,
  label = 'Key Routing Strategy',
  compact = false,
}: KeyStrategySelectProps) {
  const active = getKeyRotationOption(value);

  return (
    <div
      className={
        compact
          ? 'pt-2 mt-2 border-t border-paper-200/70 dark:border-ink-800/70 space-y-1.5'
          : 'pt-3 mt-2 border-t border-paper-200 dark:border-ink-800 space-y-1.5'
      }
    >
      <div className="flex items-center justify-between gap-2">
        <label
          htmlFor={id}
          className="inline-flex items-center gap-1.5 font-semibold text-ink-900 dark:text-paper-100"
        >
          <Shuffle className="w-3.5 h-3.5 text-accent-600 dark:text-emerald-400" aria-hidden="true" />
          <span>{label}</span>
        </label>
        <span className="r-tag px-1.5 py-0.5 text-[10px] font-mono bg-paper-100 dark:bg-ink-800 text-ink-600 dark:text-paper-300">
          {active.shortLabel}
        </span>
      </div>

      <CustomSelect
        id={id}
        value={active.value}
        onChange={(v) => onChange(v as KeyRotationStrategy)}
        options={SELECT_OPTIONS}
        ariaLabel={label}
      />

      <p className="text-[11px] text-ink-500 dark:text-ink-400 leading-relaxed">
        {active.description}
      </p>
    </div>
  );
}
