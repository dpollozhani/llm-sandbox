import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt);
export const SESSION_DAYS = 30;
const COOKIE = 'bsgc_session';

export const newToken = () => randomBytes(32).toString('base64url');
export const sha256 = (s) => createHash('sha256').update(s).digest('hex');

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, 64);
  return `${salt.toString('hex')}:${key.toString('hex')}`;
}

export async function verifyPassword(password, stored) {
  const [salt, key] = stored.split(':');
  const actual = await scryptAsync(password, Buffer.from(salt, 'hex'), 64);
  return timingSafeEqual(actual, Buffer.from(key, 'hex'));
}

export function sameSecret(a, b) {
  return timingSafeEqual(Buffer.from(sha256(a)), Buffer.from(sha256(b)));
}

export function readSession(req) {
  const match = (req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([\\w-]+)`));
  return match?.[1];
}

export function setSession(req, res, token) {
  res.cookie(COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: req.secure,
    maxAge: token ? SESSION_DAYS * 864e5 : 0,
  });
}

// In-memory limit on failed or anonymous attempts. Fine for a single instance.
export function rateLimit(max = 10, windowMs = 15 * 60_000) {
  const hits = new Map();
  return (req, res, next) => {
    const now = Date.now();
    for (const [ip, h] of hits) if (h.reset < now) hits.delete(ip);
    const entry = hits.get(req.ip) || { count: 0, reset: now + windowMs };
    if (entry.count >= max) return res.status(429).json({ error: 'Too many attempts. Try again later.' });
    entry.count++;
    hits.set(req.ip, entry);
    res.on('finish', () => { if (res.statusCode < 400) entry.count--; });
    next();
  };
}
