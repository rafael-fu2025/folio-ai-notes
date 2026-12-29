import { getCurrentUser } from '@/lib/auth';
import { subscribeWorkspaceEvents } from '@/lib/realtime';
import { apiError, AuthError } from '@/lib/api';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

// On Vercel serverless, close SSE cleanly before function timeout so clients
// reconnect via EventSource `retry: 3000` without hitting 504 errors.
const MAX_CONNECTION_MS =
  process.env.VERCEL === '1' ? 25 * 1000 : 60 * 60 * 1000;

export async function GET(req: Request) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      throw new AuthError(401);
    }
    const userId = user.id;
    const encoder = new TextEncoder();

    let cleanup: (() => void) | null = null;

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        let closed = false;
        let cleaned = false;
        let unsubscribe: (() => void) | null = null;
        let heartbeat: ReturnType<typeof setInterval> | null = null;
        let lifetime: ReturnType<typeof setTimeout> | null = null;

        const send = (chunk: string) => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(chunk));
          } catch {
            closed = true;
          }
        };

        // Tell the browser to reconnect after 3s when the stream drops or rolls over.
        send(`retry: 3000\n\n`);

        // Initial handshake event
        send(`event: connected\ndata: ${JSON.stringify({ ok: true, ts: Date.now() })}\n\n`);

        unsubscribe = subscribeWorkspaceEvents(userId, (event) => {
          send(`event: sync\ndata: ${JSON.stringify(event)}\n\n`);
        });

        // Keep mobile & LAN connections alive with lightweight heartbeats
        heartbeat = setInterval(() => {
          send(`: ping ${Date.now()}\n\n`);
        }, 25000);

        lifetime = setTimeout(() => {
          cleanup?.();
        }, MAX_CONNECTION_MS);

        cleanup = () => {
          if (cleaned) return;
          cleaned = true;
          closed = true;
          if (heartbeat) clearInterval(heartbeat);
          if (lifetime) clearTimeout(lifetime);
          try {
            unsubscribe?.();
          } catch {
            // ignore
          }
          try {
            controller.close();
          } catch {
            // already closed
          }
        };

        req.signal.addEventListener('abort', () => {
          cleanup?.();
        });
      },
      cancel() {
        cleanup?.();
      },
    });

    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      },
    });
  } catch (err) {
    return apiError(err);
  }
}
