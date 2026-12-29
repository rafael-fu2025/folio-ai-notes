import crypto from 'node:crypto';
import { Client } from 'pg';
import { buildPgSslConfig, getPool } from './db';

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
  listenerReconnectTimer?: ReturnType<typeof setTimeout> | null;
  listenerReconnectAttempts?: number;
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

function hasActiveSubscribers(bus: RealtimeBus): boolean {
  for (const listeners of Array.from(bus.listenersByUser.values())) {
    if (listeners.size > 0) return true;
  }
  return false;
}

function clearListenerReconnectTimer(bus: RealtimeBus): void {
  if (bus.listenerReconnectTimer) {
    clearTimeout(bus.listenerReconnectTimer);
    bus.listenerReconnectTimer = null;
  }
}

/** Reconnect LISTEN with capped exponential backoff while subscribers remain. */
function scheduleListenerReconnect(bus: RealtimeBus): void {
  if (!hasActiveSubscribers(bus)) return;
  if (bus.listenerReconnectTimer) return;
  const attempt = bus.listenerReconnectAttempts ?? 0;
  const delay = Math.min(30_000, 1_000 * 2 ** attempt);
  bus.listenerReconnectAttempts = attempt + 1;
  bus.listenerReconnectTimer = setTimeout(() => {
    bus.listenerReconnectTimer = null;
    if (!hasActiveSubscribers(bus)) return;
    void ensureListenerClient();
  }, delay);
}

function isPgListenDisabled(): boolean {
  if (process.env.FOLIO_DISABLE_PG_LISTEN === 'true') return true;
  // On Vercel serverless lambdas, persistent LISTEN connections cannot outlive
  // short-lived invocations and can exhaust managed Postgres pooler slots.
  if (process.env.VERCEL === '1' && process.env.FOLIO_ENABLE_PG_LISTEN !== 'true') {
    return true;
  }
  return false;
}

async function ensureListenerClient(): Promise<void> {
  const bus = getBus();
  if (bus.listenerClient) return;
  if (bus.listenerConnecting) return bus.listenerConnecting;
  if (isPgListenDisabled()) return;

  // Prefer DIRECT_URL (session-capable) over DATABASE_URL (which may be a
  // transaction pooler like Supabase port 6543 that does not support LISTEN).
  const connectionString = (process.env.DIRECT_URL || process.env.DATABASE_URL || '').trim();
  if (!connectionString) return;

  bus.listenerConnecting = (async () => {
    const ssl = buildPgSslConfig(connectionString);
    const client = new Client({
      connectionString,
      ...(ssl ? { ssl } : {}),
    });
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
      // Connection lost: drop the client and retry while subscribers remain.
      if (bus.listenerClient === client) {
        bus.listenerClient = null;
      }
      scheduleListenerReconnect(bus);
    });
    await client.connect();
    await client.query(`LISTEN ${CHANNEL}`);
    bus.listenerClient = client;
    clearListenerReconnectTimer(bus);
    bus.listenerReconnectAttempts = 0;
  })().catch((err) => {
    console.warn(
      '[realtime] PostgreSQL LISTEN unavailable; multi-instance sync disabled:',
      err instanceof Error ? err.message : err
    );
    bus.listenerClient = null;
    scheduleListenerReconnect(bus);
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
