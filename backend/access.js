import { authenticateRequest } from './auth.js';

const denied = { status: 403, error: 'This account cannot access that resource.' };
const cloudRoutes = new Set(['events', 'images', 'faults', 'device-health', 'shops', 'summary', 'diagnostics']);
const shopRoutes = new Set(['events', 'images', 'faults', 'device-health']);
const publicRoutes = new Set(['auth/signin', 'auth/logout', 'auth/me']);

// Only allow explicitly supported resources. Resolve store scope from the signed-in account.
export function scopeCloud(user, route, params) {
  if (user.role==='technician' && !['faults','device-health'].includes(route)) return denied;
  if (!cloudRoutes.has(route)) return denied;
  const allowed = new Set(['shop_id', 'offset', 'limit', 'days', 'nocache']);
  for (const key of params.keys()) {
    if (!allowed.has(key) || params.getAll(key).length !== 1) return denied;
  }
  if (user.role === 'shopkeeper') {
    if (!shopRoutes.has(route) || !/^SHOP-00[1-8]$/.test(user.shop_id)) return denied;
    if (params.has('shop_id') && params.get('shop_id') !== user.shop_id) return denied;
    params.set('shop_id', user.shop_id);
  } else if (!['admin','technician'].includes(user.role)) return denied;
  return { user };
}

export async function authorize(req, kind, route, params) {
  if (kind === 'db' && publicRoutes.has(route)) return {};
  const auth = await authenticateRequest(req, { requireMongoLookup: true });
  if (!auth.authenticated) return { status: auth.status, error: auth.error };
  const user = auth.user;
  if (kind === 'cloud') return req.method === 'GET' ? scopeCloud(user, route, params) : denied;
  if (user.role==='technician' && !['state','config','tickets'].includes(route) &&
      !(req.method==='PATCH' && /^tickets\/[^/]+$/.test(route))) return denied;
  if (route === 'auth/signup' || ['auth/users','health','sync-aws'].includes(route)) {
    return user.role === 'admin' ? { user } : denied;
  }
  if (user.role === 'shopkeeper') {
    if (!['state','bootstrap','config','reviews','tickets','demand'].includes(route)) return denied;
    if (!/^SHOP-00[1-8]$/.test(user.shop_id)) return denied;
    if (params.getAll('shop_id').some(id => id !== user.shop_id)) return denied;
  }
  return { user };
}

export function limitResponse(user, body) {
  if (user?.role !== 'shopkeeper') return body;
  const data = JSON.parse(body.toString('utf8'));
  if (!Array.isArray(data.items)) throw new Error('Expected shop data');
  const own = data.items.filter(row =>
    row.shop_id === user.shop_id || (!row.shop_id && typeof row.event_id === 'string' &&
    row.event_id.startsWith(user.shop_id + '-F')));
  if (own.length !== data.items.length) throw new Error('Upstream shop mismatch');
  return Buffer.from(JSON.stringify({ items: own, total: data.total ?? own.length, next_offset: data.next_offset ?? null }));
}

export function gate(kind) {
  return async (req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store');
    const url = new URL(req.url, 'http://localhost');
    const route = url.pathname.replace(/^\/+|\/+$/g, '').toLowerCase();
    const result = await authorize(req, kind, route, url.searchParams);
    if (result.error) return res.status(result.status).json({ ok:false, error:result.error });
    req.viewer = result.user;
    if (kind === 'cloud') req.url = '/' + route + url.search;
    next();
  };
}
