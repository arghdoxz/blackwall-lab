import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

export const SESSION_HEADER = 'x-blackwall-session';

export function allowedHosts(port: number): Set<string> {
  return new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
}

export function allowedOrigins(port: number): Set<string> {
  return new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]);
}

export function tokenMatches(given: string | undefined, expected: string): boolean {
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Returns an error string if the request must be refused (403), or null. */
export function checkRequest(req: IncomingMessage, port: number, token: string, requireToken: boolean): string | null {
  const host = req.headers.host;
  if (!host || !allowedHosts(port).has(host.toLowerCase())) return 'bad_host';
  const origin = req.headers.origin;
  if (origin !== undefined && !allowedOrigins(port).has(origin.toLowerCase())) return 'bad_origin';
  if (requireToken) {
    const t = req.headers[SESSION_HEADER];
    if (typeof t !== 'string' || !tokenMatches(t, token)) return 'bad_session_token';
  }
  return null;
}
