import crypto from 'node:crypto';
import { getDb } from './db.js';

export const ROLE_PERMISSIONS = {
  admin: [
    'view_all_shops',
    'manage_users',
    'manage_shops',
    'view_cloud_logs',
    'review_sightings',
    'manage_tickets',
    'create_ticket',
    'resolve_tickets',
    'run_diagnostics',
    'switch_portal',
  ],
  shopkeeper: [
    'view_own_shop',
    'review_sightings',
    'view_equipment',
    'create_ticket',
  ],
  technician: [
    'view_faults',
    'view_equipment',
    'run_diagnostics',
    'resolve_tickets',
    'create_ticket',
  ],
};

const MAX_FAILED_ATTEMPTS = 5;
const LOCK_DURATION_MS = 10 * 60 * 1000;
const RATE_WINDOW_MS = 15 * 60 * 1000;
const RATE_MAX_HITS = 40;

const revokedTokenMemory = new Set();
const rateLimitMap = new Map();

function getSigningSecret() {
  if (process.env.AUTH_JWT_SECRET && process.env.AUTH_JWT_SECRET.trim().length >= 16) {
    return process.env.AUTH_JWT_SECRET.trim();
  }
  throw new Error('Configure AUTH_JWT_SECRET before enabling login.');
}

function getTokenTtlSeconds() {
  const hrs = Number(process.env.AUTH_TOKEN_TTL_HOURS || 24);
  return Number.isFinite(hrs) && hrs > 0 ? Math.floor(hrs * 3600) : 24 * 3600;
}

export function getPermissionsForRole(role) {
  return [...(ROLE_PERMISSIONS[role] || ROLE_PERMISSIONS.shopkeeper)];
}

export function sanitizeUser(doc) {
  if (!doc) return null;
  const role = ROLE_PERMISSIONS[doc.role] ? doc.role : 'shopkeeper';
  return {
    user_id: doc.user_id || doc.username,
    username: doc.username,
    name: doc.name,
    email: doc.email,
    phone: doc.phone || '',
    role,
    shop_id: role === 'shopkeeper' ? doc.shop_id || null : null,
    permissions: getPermissionsForRole(role),
    is_active: doc.is_active !== false,
    created_at: doc.created_at || null,
    last_login_at: doc.last_login_at || null,
  };
}

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password, storedHash) {
  if (!storedHash || typeof storedHash !== 'string' || !storedHash.includes(':')) {
    return false;
  }
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  try {
    const keyBuf = Buffer.from(keyHex, 'hex');
    const derived = crypto.scryptSync(String(password), salt, 64);
    if (keyBuf.length !== derived.length) return false;
    return crypto.timingSafeEqual(keyBuf, derived);
  } catch {
    return false;
  }
}

function base64UrlEncode(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function base64UrlDecode(str) {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return Buffer.from(padded + '='.repeat(padLen), 'base64').toString('utf8');
}

export function signAuthToken(userDoc) {
  const safe = sanitizeUser(userDoc);
  const nowSec = Math.floor(Date.now() / 1000);
  const expSec = nowSec + getTokenTtlSeconds();
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = base64UrlEncode(
    JSON.stringify({
      sub: safe.user_id,
      version: userDoc.session_version || 0,
      username: safe.username,
      email: safe.email,
      name: safe.name,
      role: safe.role,
      shop_id: safe.shop_id,
      permissions: safe.permissions,
      jti: crypto.randomUUID(),
      iat: nowSec,
      exp: expSec,
    })
  );
  const sig = base64UrlEncode(
    crypto.createHmac('sha256', getSigningSecret()).update(`${header}.${payload}`).digest()
  );
  return `${header}.${payload}.${sig}`;
}

export function verifyAuthToken(token) {
  if (!token || typeof token !== 'string') return { valid: false, error: 'Missing token' };
  const parts = token.trim().split('.');
  if (parts.length !== 3) return { valid: false, error: 'Malformed token' };

  const [header, payload, signature] = parts;
  const expectedSig = base64UrlEncode(
    crypto.createHmac('sha256', getSigningSecret()).update(`${header}.${payload}`).digest()
  );

  try {
    const a = Buffer.from(signature);
    const b = Buffer.from(expectedSig);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return { valid: false, error: 'Invalid token signature' };
    }
    const decoded = JSON.parse(base64UrlDecode(payload));
    const nowSec = Math.floor(Date.now() / 1000);
    if (!decoded.exp || decoded.exp <= nowSec) {
      return { valid: false, error: 'Session expired. Please sign in again.' };
    }
    if (decoded.jti && revokedTokenMemory.has(decoded.jti)) {
      return { valid: false, error: 'Session has been signed out.' };
    }
    return { valid: true, payload: decoded };
  } catch {
    return { valid: false, error: 'Invalid token payload' };
  }
}

export function extractBearerToken(req) {
  const auth = req?.headers?.authorization || req?.headers?.Authorization || '';
  if (typeof auth === 'string' && auth.toLowerCase().startsWith('bearer ')) {
    return auth.slice(7).trim();
  }
  return null;
}

export function checkAuthRateLimit(clientKey = 'global') {
  const now = Date.now();
  const rec = rateLimitMap.get(clientKey);
  if (!rec || now - rec.windowStart > RATE_WINDOW_MS) {
    rateLimitMap.set(clientKey, { windowStart: now, count: 1 });
    return { allowed: true };
  }
  rec.count += 1;
  if (rec.count > RATE_MAX_HITS) {
    return {
      allowed: false,
      retryAfterMinutes: Math.ceil((RATE_WINDOW_MS - (now - rec.windowStart)) / 60000),
    };
  }
  return { allowed: true };
}

async function logAuthAudit(db, entry) {
  try {
    await db.collection('auth_audit_logs').insertOne({
      ...entry,
      created_at: new Date().toISOString(),
    });
  } catch {
    // Audit logging must not block auth flow
  }
}

function validatePasswordStrength(password) {
  const pwd = String(password || '');
  if (pwd.length < 8) {
    return 'Password must be at least 8 characters long.';
  }
  if (!/[A-Za-z]/.test(pwd) || !/[0-9]/.test(pwd)) {
    return 'Password must include at least one letter and one number.';
  }
  return null;
}

export async function handleSignUp(payload, clientKey = 'global') {
  const rate = checkAuthRateLimit(`signup:${clientKey}`);
  if (!rate.allowed) {
    return {
      status: 429,
      body: { ok: false, error: `Too many requests. Please try again in ${rate.retryAfterMinutes} minute(s).` },
    };
  }

  const name = String(payload?.name || '').trim();
  const rawUsername = String(payload?.username || '').trim().toLowerCase();
  const email = String(payload?.email || '').trim().toLowerCase();
  const password = String(payload?.password || '');
  const role = String(payload?.role || 'shopkeeper').trim().toLowerCase();
  const requestedShopId = payload?.shop_id ? String(payload.shop_id).trim().toUpperCase() : '';
  const storeName = String(payload?.store_name || '').trim();
  const storeArea = String(payload?.store_area || '').trim();
  const phone = String(payload?.phone || '').trim();

  if (!name || name.length < 2) {
    return { status: 400, body: { ok: false, error: 'Full name is required (at least 2 characters).' } };
  }
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { status: 400, body: { ok: false, error: 'Please enter a valid email address.' } };
  }
  const username = rawUsername || email.split('@')[0].replace(/[^a-z0-9_.-]/g, '');
  if (!/^[a-z0-9_.-]{3,32}$/.test(username)) {
    return {
      status: 400,
      body: { ok: false, error: 'Username must be 3–32 characters (letters, numbers, ., _, -).' },
    };
  }
  const pwdError = validatePasswordStrength(password);
  if (pwdError) {
    return { status: 400, body: { ok: false, error: pwdError } };
  }
  if (!ROLE_PERMISSIONS[role]) {
    return { status: 400, body: { ok: false, error: 'Invalid role selected.' } };
  }
  if (role === 'shopkeeper' && !requestedShopId && storeName.length < 2) {
    return {
      status: 400,
      body: { ok: false, error: 'Please enter your Store Name (at least 2 characters).' },
    };
  }

  try {
    const db = await getDb();
    if (db.verifyLogin) return {status:403,body:{ok:false,error:'Provision new accounts in Cognito first.'}};
    const existing = await db.collection('users').findOne({
      $or: [{ username }, { email }],
    });

    if (existing) {
      const conflictField = existing.email === email ? 'Email' : 'Username';
      return {
        status: 409,
        body: { ok: false, error: `${conflictField} is already registered. Please sign in instead.` },
      };
    }

    let resolvedShopId = null;
    let resolvedShopDoc = null;
    const now = new Date().toISOString();

    if (role === 'shopkeeper') {
      if (storeName) {
        if (storeName.length < 2) {
          return { status: 400, body: { ok: false, error: 'Store name must be at least 2 characters.' } };
        }
        const allShops = await db
          .collection('shops')
          .find({}, { projection: { shop_id: 1, _id: 0 } })
          .toArray();
        let maxNum = 8;
        allShops.forEach((s) => {
          const m = String(s.shop_id || '').match(/^SHOP-(\d+)$/i);
          if (m) {
            const n = Number(m[1]);
            if (Number.isFinite(n) && n > maxNum) maxNum = n;
          }
        });
        const newShopId = `SHOP-${String(maxNum + 1).padStart(3, '0')}`;
        resolvedShopDoc = {
          shop_id: newShopId,
          name: storeName,
          owner: name,
          area: storeArea || 'Local Store Area',
          created_by: username,
          created_at: now,
          updated_at: now,
        };
        await db.collection('shops').insertOne({ ...resolvedShopDoc });
        resolvedShopId = newShopId;
      } else if (requestedShopId) {
        const shopExists = await db
          .collection('shops')
          .findOne({ shop_id: requestedShopId }, { projection: { _id: 0 } });
        if (!shopExists) {
          return { status: 400, body: { ok: false, error: 'Selected store was not found.' } };
        }
        resolvedShopId = requestedShopId;
        resolvedShopDoc = shopExists;
      } else {
        return { status: 400, body: { ok: false, error: 'Please enter your Store Name to register.' } };
      }
    }

    const newUser = {
      user_id: `USR-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
      username,
      name,
      email,
      phone,
      role,
      shop_id: resolvedShopId,
      permissions: getPermissionsForRole(role),
      password_hash: hashPassword(password),
      is_active: true,
      failed_attempts: 0,
      lock_until: null,
      created_at: now,
      updated_at: now,
      last_login_at: now,
    };

    await db.collection('users').insertOne(newUser);
    await logAuthAudit(db, {
      event: 'SIGNUP_SUCCESS',
      username,
      role,
      shop_id: resolvedShopId,
    });

    const token = signAuthToken(newUser);
    return {
      status: 201,
      body: {
        ok: true,
        token,
        user: sanitizeUser(newUser),
        shop: resolvedShopDoc,
      },
    };
  } catch (err) {
    return {
      status: 503,
      body: {
        ok: false,
        mongoUnavailable: true,
        error: err?.message || 'Unable to connect to authentication database.',
      },
    };
  }
}

export function demoEnabled() {
  return process.env.GROBOT_SHOP_DEMO === '1' &&
    process.env.MONGODB_DB === 'grobot_shop_demo' &&
    (process.env.VERCEL_ENV ? process.env.VERCEL_ENV === 'preview' || process.env.VERCEL_ENV === 'development'
      : process.env.NODE_ENV !== 'production');
}

function enabledAccount(account) {
  return !account.demo_only || (demoEnabled() && account.role === 'shopkeeper' &&
    /^SHOP-00[1-8]$/.test(account.shop_id) &&
    account.username === 'shop' + Number(account.shop_id.slice(-3)));
}

export async function handleSignIn(payload, clientKey = 'global') {
  const rate = checkAuthRateLimit(`signin:${clientKey}`);
  if (!rate.allowed) {
    return {
      status: 429,
      body: { ok: false, error: `Too many sign-in attempts. Please wait ${rate.retryAfterMinutes} minute(s).` },
    };
  }

  const identifier = String(payload?.identifier || payload?.email || payload?.username || '')
    .trim()
    .toLowerCase();
  const password = String(payload?.password || '');

  if (!identifier || !password) {
    return { status: 400, body: { ok: false, error: 'Username/email and password are required.' } };
  }

  try {
    const db = await getDb();
    const userDoc = await db.collection('users').findOne({
      $or: [{ username: identifier }, { email: identifier }],
    });

    if (!userDoc) {
      await logAuthAudit(db, { event: 'LOGIN_FAILED_UNKNOWN', identifier });
      return { status: 401, body: { ok: false, error: 'Invalid username/email or password.' } };
    }

    // Selection is a consistency check. Permissions always come from the account.
    if (!enabledAccount(userDoc) ||
        (payload.role != null && payload.role !== userDoc.role) ||
        (payload.shop_id != null && payload.shop_id !== userDoc.shop_id) ||
        (userDoc.demo_only && (payload.role !== 'shopkeeper' || payload.shop_id !== userDoc.shop_id))) {
      return { status: 401, body: { ok: false, error: 'Check the selected role, store and credentials.' } };
    }
    if (userDoc.is_active === false) {
      return { status: 403, body: { ok: false, error: 'This account has been deactivated.' } };
    }

    if (userDoc.lock_until && new Date(userDoc.lock_until).getTime() > Date.now()) {
      const mins = Math.ceil((new Date(userDoc.lock_until).getTime() - Date.now()) / 60000);
      return {
        status: 429,
        body: {
          ok: false,
          error: `Account temporarily locked due to repeated failed attempts. Try again in ${mins} minute(s).`,
        },
      };
    }

    const storedHash = userDoc.password_hash;
    if (!db.verifyLogin && !storedHash) return { status: 403, body: { ok:false, error:'Ask the administrator to activate your account.' } };

    const passwordOk = db.verifyLogin
      ? await db.verifyLogin(userDoc.username, password)
      : verifyPassword(password, storedHash);
    if (!passwordOk) {
      const nextFails = (userDoc.failed_attempts || 0) + 1;
      const updates = {
        failed_attempts: nextFails,
        updated_at: new Date().toISOString(),
      };
      if (nextFails >= MAX_FAILED_ATTEMPTS) {
        updates.lock_until = new Date(Date.now() + LOCK_DURATION_MS).toISOString();
      }
      await db.collection('users').updateOne({ username: userDoc.username }, { $set: updates });
      await logAuthAudit(db, {
        event: 'LOGIN_FAILED_BAD_PASSWORD',
        username: userDoc.username,
        attempts: nextFails,
      });

      return {
        status: nextFails >= MAX_FAILED_ATTEMPTS ? 429 : 401,
        body: {
          ok: false,
          error:
            nextFails >= MAX_FAILED_ATTEMPTS
              ? 'Account locked for 10 minutes after 5 failed attempts.'
              : 'Invalid username/email or password.',
        },
      };
    }

    const now = new Date().toISOString();
    await db.collection('users').updateOne(
      { username: userDoc.username },
      {
        $set: {
          failed_attempts: 0,
          lock_until: null,
          last_login_at: now,
          updated_at: now,
        },
      }
    );
    await logAuthAudit(db, {
      event: 'LOGIN_SUCCESS',
      username: userDoc.username,
      role: userDoc.role,
    });

    const refreshed = { ...userDoc, last_login_at: now };
    const token = signAuthToken(refreshed);
    const shopDoc = refreshed.shop_id
      ? await db
          .collection('shops')
          .findOne({ shop_id: refreshed.shop_id }, { projection: { _id: 0 } })
      : null;
    return {
      status: 200,
      body: {
        ok: true,
        token,
        user: sanitizeUser(refreshed),
        shop: shopDoc,
      },
    };
  } catch (err) {
    return {
      status: 503,
      body: {
        ok: false,
        mongoUnavailable: true,
        error: err?.message || 'Unable to connect to authentication database.',
      },
    };
  }
}

export async function authenticateRequest(req, { requireMongoLookup = true } = {}) {
  const token = extractBearerToken(req);
  if (!token) {
    return { authenticated: false, status: 401, error: 'Authentication required' };
  }

  const verified = verifyAuthToken(token);
  if (!verified.valid) {
    return { authenticated: false, status: 401, error: verified.error };
  }

  const decoded = verified.payload;

  try {
    const db = await getDb();
    if (decoded.jti) {
      const revoked = await db.collection('revoked_tokens').findOne({ jti: decoded.jti });
      if (revoked) {
        revokedTokenMemory.add(decoded.jti);
        return { authenticated: false, status: 401, error: 'Session has been signed out.' };
      }
    }
    const userDoc = await db.collection('users').findOne(
      { username: decoded.username },
      { projection: { password_hash: 0, _id: 0 } }
    );
    if (!userDoc) {
      return { authenticated: false, status: 401, error: 'User account not found.' };
    }
    if (!enabledAccount(userDoc) || (decoded.version || 0) !== (userDoc.session_version || 0) || decoded.sub !== (userDoc.user_id || userDoc.username)) {
      return { authenticated: false, status: 401, error: 'Session expired.' };
    }
    if (userDoc.is_active === false) {
      return { authenticated: false, status: 403, error: 'User account is disabled.' };
    }
    return {
      authenticated: true,
      tokenPayload: decoded,
      user: sanitizeUser(userDoc),
    };
  } catch (err) {
    if (requireMongoLookup) {
      return { authenticated: false, status: 503, error: 'Authentication database unavailable' };
    }
    // Signature verified via HMAC; still enforce embedded role & permissions
    return {
      authenticated: true,
      tokenPayload: decoded,
      user: sanitizeUser({
        user_id: decoded.sub,
        username: decoded.username,
        email: decoded.email,
        name: decoded.name,
        role: decoded.role,
        shop_id: decoded.shop_id,
      }),
    };
  }
}

export function authorizeAction(authResult, requiredPermission, targetShopId = null) {
  if (!authResult?.authenticated || !authResult.user) {
    return { authorized: false, status: authResult?.status || 401, error: authResult?.error || 'Unauthorized' };
  }
  const { user } = authResult;
  const perms = user.permissions || getPermissionsForRole(user.role);

  if (requiredPermission && !perms.includes(requiredPermission)) {
    return {
      authorized: false,
      status: 403,
      error: `Forbidden: ${user.role} accounts do not have "${requiredPermission}" permission.`,
    };
  }

  if (user.role === 'shopkeeper' && targetShopId && targetShopId !== user.shop_id) {
    return {
      authorized: false,
      status: 403,
      error: `Forbidden: Shopkeeper access is restricted to ${user.shop_id}.`,
    };
  }

  return { authorized: true, user };
}

export async function handleGetMe(req) {
  const auth = await authenticateRequest(req, { requireMongoLookup: true });
  if (!auth.authenticated) {
    return { status: auth.status, body: { ok: false, error: auth.error } };
  }
  let shopDoc = null;
  if (auth.user?.shop_id) {
    try {
      const db = await getDb();
      shopDoc = await db
        .collection('shops')
        .findOne({ shop_id: auth.user.shop_id }, { projection: { _id: 0 } });
    } catch {
      shopDoc = null;
    }
  }
  return { status: 200, body: { ok: true, user: auth.user, shop: shopDoc } };
}

export async function handleLogout(req) {
  const token = extractBearerToken(req);
  if (token) {
    const verified = verifyAuthToken(token);
    if (verified.valid && verified.payload?.jti) {
      revokedTokenMemory.add(verified.payload.jti);
      try {
        const db = await getDb();
        await db.collection('revoked_tokens').updateOne(
          { jti: verified.payload.jti },
          {
            $set: {
              jti: verified.payload.jti,
              username: verified.payload.username,
              revoked_at: new Date().toISOString(),
            },
          },
          { upsert: true }
        );
        await logAuthAudit(db, {
          event: 'LOGOUT',
          username: verified.payload.username,
        });
      } catch {
        // Already revoked in memory
      }
    }
  }
  return { status: 200, body: { ok: true } };
}

export async function handleListUsers(req) {
  const auth = await authenticateRequest(req);
  const permCheck = authorizeAction(auth, 'manage_users');
  if (!permCheck.authorized) {
    return { status: permCheck.status, body: { ok: false, error: permCheck.error } };
  }

  try {
    const db = await getDb();
    const users = await db
      .collection('users')
      .find({}, { projection: { _id: 0, password_hash: 0 } })
      .sort({ created_at: -1, username: 1 })
      .toArray();
    return {
      status: 200,
      body: { ok: true, users: users.map(sanitizeUser) },
    };
  } catch (err) {
    return { status: 503, body: { ok: false, error: err?.message || 'Unable to list users' } };
  }
}
