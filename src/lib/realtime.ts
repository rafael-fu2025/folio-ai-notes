import crypto from 'node:crypto';
import { Client } from 'pg';
import { getPool } from './db';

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
  listenerClient?: Client | null;
  listenerConnecting?: Promise<void> | null;
}

declare global {
  // eslint-disable-next-line no-var
  var __folioRealtimeBus: RealtimeBus | undefined;
}

const CHANNEL = 'folio_events';
const INSTANCE_ID = crypto.randomBytes(8).toString('hex');

function getBus(): RealtimeBus {
  if (!globalThis.__folioRealtimeBus) {
    globalThis.__folioRealtimeBus = {
      listenersByUser: new Map(),
    };
  }
  return globalThis.__folioRealtimeBus;
}

function dispatchLocal(userId: string, event: WorkspaceSyncEvent): void {
  const bus = getBus();
  const listeners = bus.listenersByUser.get(userId);
  if (!listeners || listeners.size === 0) return;
  for (const fn of Array.from(listeners)) {
    try {
      fn(event);
    } catch {
      // ignore closed subscriber errors
    }
  }
}

async function ensureListenerClient(): Promise<void> {
  const bus = getBus();
  if (bus.listenerClient) return;
  if (bus.listenerConnecting) return bus.listenerConnecting;
  if (!process.env.DATABASE_URL) return;

  bus.listenerConnecting = (async () => {
    const client = new Client({ connectionString: process.env.DATABASE_URL });
    client.on('notification', (msg) => {
      if (msg.channel !== CHANNEL || !msg.payload) return;
      try {
        const parsed = JSON.parse(msg.payload) as {
          origin?: string;
          userId?: string;
          event?: WorkspaceSyncEvent;
        };
        if (!parsed.userId || !parsed.event) return;
        if (parsed.origin === INSTANCE_ID) return;
        dispatchLocal(parsed.userId, parsed.event);
      } catch {
        // ignore malformed payloads
      }
    });
    client.on('error', () => {
      // Connection lost: drop the client so a later subscribe reconnects.
      bus.listenerClient = null;
    });
    await client.connect();
    await client.query(`LISTEN ${CHANNEL}`);
    bus.listenerClient = client;
  })().catch((err) => {
    console.warn(
      '[realtime] PostgreSQL LISTEN unavailable; multi-instance sync disabled:',
      err instanceof Error ? err.message : err
    );
    bus.listenerClient = null;
  }).finally(() => {
    bus.listenerConnecting = null;
  });
  return bus.listenerConnecting;
}

function publishToOtherInstances(userId: string, event: WorkspaceSyncEvent): void {
  if (!process.env.DATABASE_URL) return;
  const payload = JSON.stringify({ origin: INSTANCE_ID, userId, event });
  void getPool()
    .query('SELECT pg_notify($1, $2)', [CHANNEL, payload])
    .catch(() => {
      // NOTIFY is best-effort; local dispatch already happened.
    });
}

export function publishWorkspaceEvent(
  userId: string,
  event: Omit<WorkspaceSyncEvent, 'type' | 'ts'>
): void {
  const fullEvent: WorkspaceSyncEvent = {
    type: 'sync',
    resource: event.resource,
    id: event.id,
    clientId: event.clientId ?? null,
    ts: Date.now(),
  };

  dispatchLocal(userId, fullEvent);
  publishToOtherInstances(userId, fullEvent);
}

export function subscribeWorkspaceEvents(userId: string, listener: Listener): () => void {
  const bus = getBus();
  let set = bus.listenersByUser.get(userId);
  if (!set) {
    set = new Set();
    bus.listenersByUser.set(userId, set);
  }
  set.add(listener);
  void ensureListenerClient();

  return () => {
    const current = bus.listenersByUser.get(userId);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) {
      bus.listenersByUser.delete(userId);
    }
  };
}
