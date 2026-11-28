import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';

export const SESSION_COOKIE = 'chq_session';
const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;
const LOGIN_DELAY_MS = 250;

const loginSchema = z.object({ token: z.string().min(1) });

/** Timing-safe token comparison; false for undefined/empty. */
export function verifyToken(provided: string | undefined, expected: string): boolean {
  if (!provided || !expected) return false;
  const a = createHash('sha256').update(provided).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

/** Throws when required tokens are unset, unless CHQ_INSECURE_DEV=1. */
export function assertAuthConfig(
  env: Record<string, string | undefined>,
  log?: { warn: (msg: string) => void },
): void {
  if (env.CHQ_INSECURE_DEV === '1') {
    log?.warn('CHQ_INSECURE_DEV=1: dashboard authentication is DISABLED. Never use in production.');
    return;
  }
  const missing = ['CHQ_DASHBOARD_TOKEN', 'CHQ_AGENT_TOKEN', 'CHQ_HOOK_TOKEN'].filter(
    (k) => !env[k],
  );
  if (missing.length > 0) {
    throw new Error(
      `Missing required auth env: ${missing.join(', ')} (set them, or CHQ_INSECURE_DEV=1 for local dev)`,
    );
  }
}

/** Builds a signed session cookie value `<expiresAt>.<hmac>`. */
export function signSession(secret: string, expiresAt: number): string {
  const mac = createHmac('sha256', secret).update(String(expiresAt)).digest('hex');
  return `${expiresAt}.${mac}`;
}

function validSession(secret: string, value: string | undefined, nowMs: number): boolean {
  if (!value) return false;
  const dot = value.indexOf('.');
  if (dot < 1) return false;
  const expiresAt = Number(value.slice(0, dot));
  if (!Number.isFinite(expiresAt) || expiresAt <= nowMs) return false;
  return verifyToken(value, signSession(secret, expiresAt));
}

function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() === name) return part.slice(idx + 1).trim();
  }
  return undefined;
}

export interface AuthOptions {
  dashboardToken: string;
  /** CHQ_SESSION_SECRET; random per-process secret when unset. */
  sessionSecret?: string;
}

export interface AuthHandle {
  isAuthenticated(req: FastifyRequest): boolean;
}

function isExempt(p: string): boolean {
  if (p === '/health' || p === '/api/auth/login' || p === '/api/auth/logout') return true;
  if (p.startsWith('/hooks/') || p === '/ws/agent') return true;
  // /ws/dashboard closes with 4401 in its own handler (isAuthenticated).
  if (p === '/ws/dashboard') return true;
  return !p.startsWith('/api/');
}

/**
 * The path the router matched, not the raw URL. The router percent-decodes before matching, so
 * `/%61pi/sessions` reaches the `/api/sessions` handler; a check on the raw URL would not see `/api/`.
 * Unmatched requests fall back to the decoded raw path.
 */
export function routedPath(req: FastifyRequest): string {
  const matched = req.routeOptions?.url;
  if (matched) return matched;
  const raw = req.url.split('?')[0] ?? '';
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/** Registers login/me/logout routes and the /api/* cookie guard. */
export async function registerAuth(app: FastifyInstance, opts: AuthOptions): Promise<AuthHandle> {
  let secret = opts.sessionSecret;
  if (!secret) {
    secret = randomBytes(32).toString('hex');
    app.log.warn('CHQ_SESSION_SECRET not set: using a random per-process secret; sessions reset on restart');
  }
  const key = secret;

  const isAuthenticated = (req: FastifyRequest): boolean =>
    validSession(key, readCookie(req.headers.cookie, SESSION_COOKIE), Date.now());

  const cookieAttrs = (req: FastifyRequest): string =>
    `Path=/; HttpOnly; SameSite=Strict${req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''}`;

  app.addHook('onRequest', async (req, reply) => {
    if (isExempt(routedPath(req)) || isAuthenticated(req)) return;
    return reply.code(401).send({ error: 'Unauthorized' });
  });

  app.post('/api/auth/login', async (req, reply) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid request' });
    if (!verifyToken(parsed.data.token, opts.dashboardToken)) {
      await new Promise((r) => setTimeout(r, LOGIN_DELAY_MS));
      return reply.code(401).send({ error: 'Unauthorized' });
    }
    const expiresAt = Date.now() + SESSION_TTL_SECONDS * 1000;
    reply.header(
      'Set-Cookie',
      `${SESSION_COOKIE}=${signSession(key, expiresAt)}; ${cookieAttrs(req)}; Max-Age=${SESSION_TTL_SECONDS}`,
    );
    return { authenticated: true };
  });

  app.get('/api/auth/me', async (req, reply) =>
    isAuthenticated(req) ? { authenticated: true } : reply.code(401).send({ error: 'Unauthorized' }),
  );

  app.post('/api/auth/logout', async (req, reply) => {
    reply.header('Set-Cookie', `${SESSION_COOKIE}=; ${cookieAttrs(req)}; Max-Age=0`);
    return { authenticated: false };
  });

  return { isAuthenticated };
}
