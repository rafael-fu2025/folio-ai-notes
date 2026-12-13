'use client';

export function WorkspaceSkeleton() {
  return (
    <div className="flex h-full w-full overflow-hidden bg-paper-50 dark:bg-ink-950" aria-busy="true" aria-label="Loading workspace">
      {/* Left Sidebar Skeleton */}
      <aside className="hidden lg:flex w-56 shrink-0 flex-col bg-paper-100 dark:bg-ink-900 border-r border-paper-200 dark:border-ink-800">
        <div className="h-12 px-3 flex items-center gap-2 border-b border-paper-200 dark:border-ink-800">
          <div className="w-6 h-6 r-control bg-paper-200 dark:bg-ink-800 animate-pulse" />
          <div className="h-3.5 w-16 r-tag bg-paper-200 dark:bg-ink-800 animate-pulse" />
        </div>
        <div className="p-2.5 space-y-2">
          <div className="h-8 w-full r-control bg-paper-200 dark:bg-ink-800 animate-pulse" />
          <div className="h-8 w-full r-control bg-paper-200/70 dark:bg-ink-800/70 animate-pulse" />
        </div>
        <div className="px-2.5 py-2 space-y-2 flex-1">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="h-7 w-full r-control bg-paper-200/60 dark:bg-ink-800/60 animate-pulse" />
          ))}
          <div className="pt-4 space-y-2">
            <div className="h-3 w-20 r-tag bg-paper-200 dark:bg-ink-800 animate-pulse" />
            {Array.from({ length: 3 }).map((_, i) => (
              <div key={i} className="h-7 w-full r-control bg-paper-200/50 dark:bg-ink-800/50 animate-pulse" />
            ))}
          </div>
        </div>
      </aside>

      {/* Middle Note List Skeleton */}
      <section className="hidden md:flex w-64 shrink-0 flex-col bg-paper-50 dark:bg-ink-950 border-r border-paper-200 dark:border-ink-800">
        <div className="h-12 px-3.5 flex items-center justify-between border-b border-paper-200 dark:border-ink-800">
          <div className="h-4 w-20 r-tag bg-paper-200 dark:bg-ink-800 animate-pulse" />
          <div className="h-4 w-14 r-tag bg-paper-200/70 dark:bg-ink-800/70 animate-pulse" />
        </div>
        <div className="p-2.5 border-b border-paper-200 dark:border-ink-800">
          <div className="h-8 w-full r-control bg-paper-200/70 dark:bg-ink-800/70 animate-pulse" />
        </div>
        <div className="p-2 space-y-2 flex-1">
          {Array.from({ length: 5 }).map((_, i) => (
            <div
              key={i}
              className="p-3 r-control border border-paper-200/80 dark:border-ink-800/80 bg-white/60 dark:bg-ink-900/50 space-y-2"
            >
              <div className="h-3.5 w-3/4 r-tag bg-paper-200 dark:bg-ink-800 animate-pulse" />
              <div className="h-2.5 w-full r-tag bg-paper-200/60 dark:bg-ink-800/60 animate-pulse" />
              <div className="h-2.5 w-2/3 r-tag bg-paper-200/50 dark:bg-ink-800/50 animate-pulse" />
            </div>
          ))}
        </div>
      </section>

      {/* Main Editor Skeleton */}
      <main className="flex-1 min-w-0 flex flex-col bg-white dark:bg-ink-950">
        <div className="h-12 px-4 flex items-center justify-between border-b border-paper-200 dark:border-ink-800">
          <div className="flex items-center gap-2">
            <div className="h-6 w-6 r-control bg-paper-200/70 dark:bg-ink-800/70 animate-pulse" />
            <div className="h-4 w-24 r-tag bg-paper-200/70 dark:bg-ink-800/70 animate-pulse" />
          </div>
          <div className="flex items-center gap-2">
            <div className="h-7 w-28 r-control bg-paper-200/70 dark:bg-ink-800/70 animate-pulse" />
            <div className="h-7 w-20 r-control bg-paper-200/70 dark:bg-ink-800/70 animate-pulse" />
          </div>
        </div>
        <div className="h-10 px-4 flex items-center justify-between border-b border-paper-200 dark:border-ink-800">
          <div className="flex items-center gap-1.5">
            {Array.from({ length: 7 }).map((_, i) => (
              <div key={i} className="h-6 w-6 r-control bg-paper-200/60 dark:bg-ink-800/60 animate-pulse" />
            ))}
          </div>
          <div className="flex items-center gap-1.5">
            {Array.from({ length: 3 }).map((_, i) => (
              <div key={i} className="h-6 w-16 r-control bg-paper-200/60 dark:bg-ink-800/60 animate-pulse" />
            ))}
          </div>
        </div>
        <div className="px-6 pt-6 max-w-4xl w-full mx-auto space-y-4">
          <div className="h-7 w-1/2 r-control bg-paper-200 dark:bg-ink-800 animate-pulse" />
          <div className="flex gap-3">
            <div className="h-4 w-24 r-tag bg-paper-200/70 dark:bg-ink-800/70 animate-pulse" />
            <div className="h-4 w-16 r-tag bg-paper-200/70 dark:bg-ink-800/70 animate-pulse" />
          </div>
          <div className="pt-4 space-y-3">
            <div className="h-3.5 w-full r-tag bg-paper-200/60 dark:bg-ink-800/60 animate-pulse" />
            <div className="h-3.5 w-11/12 r-tag bg-paper-200/60 dark:bg-ink-800/60 animate-pulse" />
            <div className="h-3.5 w-4/5 r-tag bg-paper-200/60 dark:bg-ink-800/60 animate-pulse" />
            <div className="h-3.5 w-5/6 r-tag bg-paper-200/50 dark:bg-ink-800/50 animate-pulse" />
          </div>
        </div>
      </main>

      {/* Right Assistant Skeleton */}
      <aside className="hidden xl:flex w-[304px] shrink-0 flex-col bg-paper-50 dark:bg-ink-900 border-l border-paper-200 dark:border-ink-800">
        <div className="h-12 px-3.5 flex items-center gap-2 border-b border-paper-200 dark:border-ink-800">
          <div className="h-4 w-24 r-tag bg-paper-200 dark:bg-ink-800 animate-pulse" />
        </div>
        <div className="p-3 space-y-3">
          <div className="h-8 w-full r-control bg-paper-200/70 dark:bg-ink-800/70 animate-pulse" />
          <div className="h-24 w-full r-panel bg-paper-200/50 dark:bg-ink-800/50 animate-pulse" />
        </div>
      </aside>
    </div>
  );
}

export function NoteListSkeleton({ count = 4 }: { count?: number }) {
  return (
    <div className="space-y-1.5" aria-busy="true">
      {Array.from({ length: count }).map((_, i) => (
        <div
          key={i}
          className="p-2.5 r-control border border-paper-200/70 dark:border-ink-800/70 bg-white/70 dark:bg-ink-900/50 space-y-2"
        >
          <div className="h-3.5 w-3/4 r-tag bg-paper-200 dark:bg-ink-800 animate-pulse" />
          <div className="h-2.5 w-full r-tag bg-paper-200/60 dark:bg-ink-800/60 animate-pulse" />
          <div className="h-2.5 w-1/2 r-tag bg-paper-200/50 dark:bg-ink-800/50 animate-pulse" />
        </div>
      ))}
    </div>
  );
}

export function CardSkeleton({ lines = 3 }: { lines?: number }) {
  return (
    <div className="space-y-2 py-1" aria-busy="true">
      {Array.from({ length: lines }).map((_, i) => (
        <div
          key={i}
          className={`h-3 r-tag bg-paper-200/70 dark:bg-ink-800/70 animate-pulse ${
            i === lines - 1 ? 'w-2/3' : 'w-full'
          }`}
        />
      ))}
    </div>
  );
}
