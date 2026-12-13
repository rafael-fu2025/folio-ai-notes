export interface WorkspaceSyncEvent {
  type: 'sync';
  resource: 'note' | 'notebook' | 'transcript' | 'calendar' | 'recipe' | 'proposal' | 'workspace';
  id?: string;
  clientId?: string | null;
  ts: number;
}

type Listener = (event: WorkspaceSyncEvent) => void;

interface RealtimeBus {
  listenersByUser: Map<string, Set<Listener>>;
}

declare global {
  // eslint-disable-next-line no-var
  var __folioRealtimeBus: RealtimeBus | undefined;
}

function getBus(): RealtimeBus {
  if (!globalThis.__folioRealtimeBus) {
    globalThis.__folioRealtimeBus = {
      listenersByUser: new Map(),
    };
  }
  return globalThis.__folioRealtimeBus;
}

export function publishWorkspaceEvent(
  userId: string,
  event: Omit<WorkspaceSyncEvent, 'type' | 'ts'>
): void {
  const bus = getBus();
  const listeners = bus.listenersByUser.get(userId);
  if (!listeners || listeners.size === 0) return;

  const fullEvent: WorkspaceSyncEvent = {
    type: 'sync',
    resource: event.resource,
    id: event.id,
    clientId: event.clientId ?? null,
    ts: Date.now(),
  };

  for (const fn of Array.from(listeners)) {
    try {
      fn(fullEvent);
    } catch {
      // ignore closed subscriber errors
    }
  }
}

export function subscribeWorkspaceEvents(userId: string, listener: Listener): () => void {
  const bus = getBus();
  let set = bus.listenersByUser.get(userId);
  if (!set) {
    set = new Set();
    bus.listenersByUser.set(userId, set);
  }
  set.add(listener);

  return () => {
    const current = bus.listenersByUser.get(userId);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) {
      bus.listenersByUser.delete(userId);
    }
  };
}
