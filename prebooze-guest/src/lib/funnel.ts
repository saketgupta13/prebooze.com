/** Booking-funnel visibility (see FunnelEvent in the API's schema.prisma) —
 * the RN equivalent of prebooze-web's lib/track.ts. Same /track endpoint,
 * same event `type` names, so app sessions show up in admin's Analytics
 * funnel dashboard (viewed → completed etc) right alongside web sessions
 * instead of being invisible there — before this file existed, the app only
 * ever reported to GA4/Firebase (see lib/analytics.ts), a separate system
 * admin's own dashboard can't read from. Every call is best-effort — a
 * tracking failure must never affect the real feature around it, same rule
 * as analytics.ts. */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { apiFetch } from '../api/client';

const SESSION_KEY = 'pb_track_session';

let sessionIdPromise: Promise<string> | null = null;

async function sessionId(): Promise<string> {
  if (!sessionIdPromise) {
    sessionIdPromise = (async () => {
      try {
        const existing = await AsyncStorage.getItem(SESSION_KEY);
        if (existing) return existing;
        const id = 'sess_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
        await AsyncStorage.setItem(SESSION_KEY, id);
        return id;
      } catch {
        // AsyncStorage unavailable — a per-call fallback id still lets this
        // event record, just without joining up with the rest of the session
        return 'sess_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
      }
    })();
  }
  return sessionIdPromise;
}

export function funnel(type: string, opts?: { eventId?: string; meta?: Record<string, unknown> }): void {
  sessionId()
    .then((id) => apiFetch('/track', { body: { sessionId: id, type, eventId: opts?.eventId, meta: opts?.meta } }))
    .catch(() => {});
}
