import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

export interface StoredAuthAccount {
  username: string;
  displayName: string;
  salt: string;
  hash: string;
  updatedAt: string;
}

interface AuthStoreFile {
  version: 1;
  accounts: StoredAuthAccount[];
}

export interface AuthAccountInput {
  username: string;
  password: string;
}

export interface AuthStatusPayload {
  configured: boolean;
  setupRequired: boolean;
  managedByEnv: boolean;
  accountsCount: number;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const AUTH_USERS_PATH = path.join(DATA_DIR, 'auth-users.json');

// Session signing secret: reads process.env.SESSION_SECRET or generates an ephemeral 32-byte key in memory
const SESSION_SECRET =
  process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim().length >= 16
    ? process.env.SESSION_SECRET.trim()
    : crypto.randomBytes(32).toString('hex');

const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const revokedSessionJtis = new Set<string>();

// Simple per-IP rate limiting for auth endpoints (10 attempts per 5 min)
const authAttemptsByIp = new Map<string, { count: number; resetAt: number }>();
const AUTH_WINDOW_MS = 5 * 60 * 1000;
const AUTH_MAX_ATTEMPTS = 10;

// Dummy salt/hash so timing stays consistent even when username does not exist
const DUMMY_SALT = '7d4b1f92a3c850e194d2f6a0b318e5c7';
const DUMMY_HASH = crypto.scryptSync('prob-qg-constant-time-dummy-pass', DUMMY_SALT, 64).toString('hex');

function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase();
}

function hashPasswordWithSalt(password: string, saltHex: string): Buffer {
  return crypto.scryptSync(password, saltHex, 64);
}

function createPasswordRecord(password: string): { salt: string; hash: string } {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = hashPasswordWithSalt(password, salt).toString('hex');
  return { salt, hash };
}

function verifyPasswordConstantTime(password: string, saltHex: string, expectedHashHex: string): boolean {
  const computed = hashPasswordWithSalt(password, saltHex);
  const expected = Buffer.from(expectedHashHex, 'hex');
  if (computed.length !== expected.length) return false;
  return crypto.timingSafeEqual(computed, expected);
}

function verifyPlaintextConstantTime(provided: string, expected: string): boolean {
  const a = crypto.createHash('sha256').update(provided).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

interface EnvAccount {
  username: string;
  displayName: string;
  password: string;
}

function getEnvConfiguredAccounts(): EnvAccount[] {
  const out: EnvAccount[] = [];
  const pairs: Array<[string | undefined, string | undefined]> = [
    [process.env.PROB_QG_USER_1, process.env.PROB_QG_PASS_1],
    [process.env.PROB_QG_USER_2, process.env.PROB_QG_PASS_2],
  ];
  for (const [uRaw, pRaw] of pairs) {
    const u = typeof uRaw === 'string' ? uRaw.trim() : '';
    const p = typeof pRaw === 'string' ? pRaw : '';
    if (u.length > 0 && p.length > 0) {
      out.push({
        username: normalizeUsername(u),
        displayName: u,
        password: p,
      });
    }
  }
  return out;
}

function loadClaimedAccounts(): StoredAuthAccount[] {
  try {
    if (!fs.existsSync(AUTH_USERS_PATH)) return [];
    const parsed = JSON.parse(fs.readFileSync(AUTH_USERS_PATH, 'utf8')) as Partial<AuthStoreFile>;
    if (!parsed || !Array.isArray(parsed.accounts)) return [];
    return parsed.accounts.filter(
      (a): a is StoredAuthAccount =>
        Boolean(a) &&
        typeof a.username === 'string' &&
        a.username.length > 0 &&
        typeof a.salt === 'string' &&
        a.salt.length >= 16 &&
        typeof a.hash === 'string' &&
        a.hash.length >= 64,
    );
  } catch {
    return [];
  }
}

function saveClaimedAccounts(accounts: StoredAuthAccount[]): void {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  const payload: AuthStoreFile = {
    version: 1,
    accounts,
  };
  fs.writeFileSync(AUTH_USERS_PATH, JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 });
}

export function validateTwoAccountsInput(
  rawAccounts: unknown,
): { valid: true; accounts: Array<{ username: string; displayName: string; password: string }> } | { valid: false; error: string } {
  if (!Array.isArray(rawAccounts) || rawAccounts.length !== 2) {
    return { valid: false, error: 'Vous devez définir exactement 2 comptes (identifiant + mot de passe).' };
  }

  const normalized: Array<{ username: string; displayName: string; password: string }> = [];
  for (let i = 0; i < 2; i++) {
    const item = rawAccounts[i] as Partial<AuthAccountInput> | undefined;
    const rawUser = typeof item?.username === 'string' ? item.username.trim() : '';
    const rawPass = typeof item?.password === 'string' ? item.password : '';
    if (rawUser.length < 2 || rawUser.length > 48) {
      return { valid: false, error: `L’identifiant #${i + 1} doit contenir entre 2 et 48 caractères.` };
    }
    if (/\s/.test(rawUser)) {
      return { valid: false, error: `L’identifiant #${i + 1} ne doit pas contenir d’espaces.` };
    }
    if (rawPass.length < 6 || rawPass.length > 128) {
      return { valid: false, error: `Le mot de passe #${i + 1} doit contenir au moins 6 caractères.` };
    }
    normalized.push({
      username: normalizeUsername(rawUser),
      displayName: rawUser,
      password: rawPass,
    });
  }

  if (normalized[0].username === normalized[1].username) {
    return { valid: false, error: 'Les 2 identifiants autorisés doivent être différents.' };
  }

  return { valid: true, accounts: normalized };
}

export function isAuthConfigured(): boolean {
  return getEnvConfiguredAccounts().length > 0 || loadClaimedAccounts().length === 2;
}

export function getAuthStatus(): AuthStatusPayload {
  const envAcc = getEnvConfiguredAccounts();
  if (envAcc.length > 0) {
    return {
      configured: true,
      setupRequired: false,
      managedByEnv: true,
      accountsCount: envAcc.length,
    };
  }
  const claimed = loadClaimedAccounts();
  return {
    configured: claimed.length === 2,
    setupRequired: claimed.length !== 2,
    managedByEnv: false,
    accountsCount: claimed.length,
  };
}

export function setupInitialTwoAccounts(
  rawAccounts: unknown,
): { ok: true; usernames: string[] } | { ok: false; status: number; error: string } {
  if (isAuthConfigured()) {
    return { ok: false, status: 409, error: 'Les 2 accès autorisés sont déjà configurés.' };
  }
  const validation = validateTwoAccountsInput(rawAccounts);
  if (!validation.valid) {
    return { ok: false, status: 400, error: validation.error };
  }
  const now = new Date().toISOString();
  const stored: StoredAuthAccount[] = validation.accounts.map((acc) => {
    const { salt, hash } = createPasswordRecord(acc.password);
    return {
      username: acc.username,
      displayName: acc.displayName,
      salt,
      hash,
      updatedAt: now,
    };
  });
  saveClaimedAccounts(stored);
  return { ok: true, usernames: stored.map((a) => a.displayName) };
}

export function verifyCredentials(
  usernameRaw: unknown,
  passwordRaw: unknown,
): { ok: true; username: string; displayName: string } | { ok: false } {
  const username = typeof usernameRaw === 'string' ? normalizeUsername(usernameRaw) : '';
  const password = typeof passwordRaw === 'string' ? passwordRaw : '';
  if (!username || !password) {
    verifyPasswordConstantTime('missing', DUMMY_SALT, DUMMY_HASH);
    return { ok: false };
  }

  const envAccounts = getEnvConfiguredAccounts();
  if (envAccounts.length > 0) {
    const match = envAccounts.find((a) => a.username === username);
    if (!match) {
      verifyPlaintextConstantTime(password, 'prob-qg-constant-time-fallback-secret');
      return { ok: false };
    }
    if (!verifyPlaintextConstantTime(password, match.password)) {
      return { ok: false };
    }
    return { ok: true, username: match.username, displayName: match.displayName };
  }

  const claimed = loadClaimedAccounts();
  const match = claimed.find((a) => a.username === username);
  if (!match) {
    verifyPasswordConstantTime(password, DUMMY_SALT, DUMMY_HASH);
    return { ok: false };
  }
  if (!verifyPasswordConstantTime(password, match.salt, match.hash)) {
    return { ok: false };
  }
  return { ok: true, username: match.username, displayName: match.displayName };
}

export function updateClaimedTwoAccounts(
  actingUsername: string,
  currentPassword: unknown,
  rawAccounts: unknown,
): { ok: true; usernames: string[] } | { ok: false; status: number; error: string } {
  if (getEnvConfiguredAccounts().length > 0) {
    return {
      ok: false,
      status: 403,
      error: 'Les accès sont verrouillés par les variables d’environnement serveur.',
    };
  }
  const authCheck = verifyCredentials(actingUsername, currentPassword);
  if (!authCheck.ok) {
    return { ok: false, status: 401, error: 'Mot de passe actuel incorrect.' };
  }
  const validation = validateTwoAccountsInput(rawAccounts);
  if (!validation.valid) {
    return { ok: false, status: 400, error: validation.error };
  }
  const now = new Date().toISOString();
  const stored: StoredAuthAccount[] = validation.accounts.map((acc) => {
    const { salt, hash } = createPasswordRecord(acc.password);
    return {
      username: acc.username,
      displayName: acc.displayName,
      salt,
      hash,
      updatedAt: now,
    };
  });
  saveClaimedAccounts(stored);
  return { ok: true, usernames: stored.map((a) => a.displayName) };
}

export function createSessionToken(username: string, displayName: string): {
  token: string;
  expiresAt: string;
} {
  const exp = Date.now() + SESSION_TTL_MS;
  const payloadObj = {
    u: username,
    d: displayName,
    exp,
    jti: crypto.randomBytes(10).toString('hex'),
  };
  const payloadB64 = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
  const sigB64 = crypto.createHmac('sha256', SESSION_SECRET).update(payloadB64).digest('base64url');
  return {
    token: `${payloadB64}.${sigB64}`,
    expiresAt: new Date(exp).toISOString(),
  };
}

export function verifySessionToken(
  tokenRaw: string | undefined | null,
): { valid: true; username: string; displayName: string; jti: string } | { valid: false } {
  if (!tokenRaw || typeof tokenRaw !== 'string') return { valid: false };
  const parts = tokenRaw.trim().split('.');
  if (parts.length !== 2) return { valid: false };
  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return { valid: false };

  const expectedSigB64 = crypto.createHmac('sha256', SESSION_SECRET).update(payloadB64).digest('base64url');
  const providedBuf = Buffer.from(sigB64, 'utf8');
  const expectedBuf = Buffer.from(expectedSigB64, 'utf8');
  if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    return { valid: false };
  }

  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      u?: unknown;
      d?: unknown;
      exp?: unknown;
      jti?: unknown;
    };
    if (
      typeof parsed.u !== 'string' ||
      typeof parsed.d !== 'string' ||
      typeof parsed.exp !== 'number' ||
      typeof parsed.jti !== 'string'
    ) {
      return { valid: false };
    }
    if (parsed.exp <= Date.now()) return { valid: false };
    if (revokedSessionJtis.has(parsed.jti)) return { valid: false };
    return { valid: true, username: parsed.u, displayName: parsed.d, jti: parsed.jti };
  } catch {
    return { valid: false };
  }
}

export function revokeSessionToken(tokenRaw: string | undefined | null): void {
  const verified = verifySessionToken(tokenRaw);
  if (verified.valid) {
    revokedSessionJtis.add(verified.jti);
    if (revokedSessionJtis.size > 2000) {
      const first = revokedSessionJtis.values().next().value;
      if (first) revokedSessionJtis.delete(first);
    }
  }
}

export function checkAuthRateLimit(ip: string): { allowed: true } | { allowed: false; retryAfterSec: number } {
  const now = Date.now();
  const entry = authAttemptsByIp.get(ip);
  if (!entry || now >= entry.resetAt) {
    return { allowed: true };
  }
  if (entry.count >= AUTH_MAX_ATTEMPTS) {
    return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)) };
  }
  return { allowed: true };
}

export function recordAuthFailure(ip: string): void {
  const now = Date.now();
  const entry = authAttemptsByIp.get(ip);
  if (!entry || now >= entry.resetAt) {
    authAttemptsByIp.set(ip, { count: 1, resetAt: now + AUTH_WINDOW_MS });
  } else {
    entry.count += 1;
  }
}

export function clearAuthFailures(ip: string): void {
  authAttemptsByIp.delete(ip);
}
