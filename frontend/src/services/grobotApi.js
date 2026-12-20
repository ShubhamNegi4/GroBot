const BACKEND_ORIGIN = (import.meta.env.VITE_BACKEND_URL || '').replace(/\/+$/, '');
const CLOUD_PROXY = `${BACKEND_ORIGIN}/cloud-api`;
const SESSION_PROXY = `${BACKEND_ORIGIN}/grobot-api`;
const DB_PROXY = `${BACKEND_ORIGIN}/db-api`;

function getProxySid() {
  const key = 'grobot_proxy_sid';
  let sid = sessionStorage.getItem(key);
  if (!sid) {
    sid = `sid_${Math.random().toString(36).slice(2)}_${Date.now()}`;
    sessionStorage.setItem(key, sid);
  }
  return sid;
}

const pendingCloudReads = new Map();

function cloudFetchJson(path) {
  if (pendingCloudReads.has(path)) return pendingCloudReads.get(path);
  const result = readCloud(path).finally(() => pendingCloudReads.delete(path));
  pendingCloudReads.set(path, result);
  return result;
}

async function readCloud(path) {
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await fetch(`${CLOUD_PROXY}${path}`, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(12000),
      });
    } catch (err) {
      if (attempt || err.name !== 'TypeError') throw err;
      await new Promise((resolve) => setTimeout(resolve, 350));
      continue;
    }
    if (res.ok) return res.json();
    // The proxy already retries throttled requests.
    throw new Error(`${path} HTTP ${res.status}: ${res.statusText}`);
  }
}

/**
 * Runs async tasks with bounded concurrency (default 2 at a time) to avoid
 * overwhelming AWS Lambda / DynamoDB read throughput.
 */
async function runWithConcurrency(tasks, concurrency = 2) {
  const results = new Array(tasks.length);
  let nextIdx = 0;

  async function worker() {
    while (nextIdx < tasks.length) {
      const i = nextIdx++;
      try {
        results[i] = { status: 'fulfilled', value: await tasks[i]() };
      } catch (reason) {
        results[i] = { status: 'rejected', reason };
      }
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, tasks.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

export async function fetchShopImages(shopId, limit = 100) {
  if (!shopId) return [];
  const res = await cloudFetchJson(
    `/images?shop_id=${encodeURIComponent(shopId)}&limit=${limit}&offset=0`
  );
  return res?.items || [];
}

export async function fetchAllCloudData({ shopId, days = 'all', forceRefresh = false, preview = false } = {}) {
  const shopParam = shopId ? `shop_id=${encodeURIComponent(shopId)}&` : '';
  const nocache = forceRefresh ? '&nocache=1' : '';
  const nocacheOnly = forceRefresh ? '?nocache=1' : '';

  const globalView = !shopId && !preview;
  const skip = () => null;
  const tasks = [
    globalView ? () => cloudFetchJson(`/shops${nocacheOnly}`) : skip,
    shopId ? skip : () => cloudFetchJson(`/summary?days=${encodeURIComponent(days)}${nocache}`),
    globalView ? () => cloudFetchJson(`/diagnostics?days=${encodeURIComponent(days)}${nocache}`) : skip,
    preview ? skip : () => cloudFetchJson(`/events?${shopParam}limit=100&offset=0${nocache}`),
    preview ? skip : () => cloudFetchJson(
      `/images?shop_id=${encodeURIComponent(shopId || 'SHOP-001')}&limit=100&offset=0${nocache}`
    ),
    globalView ? () => cloudFetchJson(`/images?shop_id=SHOP-002&limit=50&offset=0${nocache}`) : skip,
    () => cloudFetchJson(`/faults${nocacheOnly}`),
    preview ? skip : () => cloudFetchJson(`/device-health${nocacheOnly}`),
  ];

  const [
    shopsRes,
    summaryRes,
    globalDiagRes,
    eventsPage0,
    imagesPageA,
    imagesPageB,
    faultsRes,
    healthRes,
  ] = await runWithConcurrency(tasks, shopId ? 4 : 2);

  const warnings = [];
  const valOrWarn = (r, label) => {
    if (r.status === 'fulfilled') return r.value;
    warnings.push(`${label}: ${r.reason?.message || 'unavailable'}`);
    return null;
  };

  const shopsData = valOrWarn(shopsRes, 'shops');
  const summaryData = valOrWarn(summaryRes, 'summary');
  const globalDiagData = valOrWarn(globalDiagRes, 'diagnostics');
  const eventsData = valOrWarn(eventsPage0, 'events');
  const imagesDataA = valOrWarn(imagesPageA, 'images');
  const imagesDataB = valOrWarn(imagesPageB, 'images-b');
  const faultsData = valOrWarn(faultsRes, 'faults');
  const healthData = valOrWarn(healthRes, 'device-health');

  // If events has more than 100 items, fetch up to 2 additional pages gently (300 most recent)
  const eventsList = [...(eventsData?.items || [])];
  const totalEventsCount = eventsData?.total ?? eventsList.length;
  if (eventsData?.next_offset != null && totalEventsCount > 100) {
    const extraTasks = [100, 200]
      .filter((off) => off < totalEventsCount)
      .map((off) => () => cloudFetchJson(`/events?${shopParam}limit=100&offset=${off}${nocache}`));
    const extraResults = await runWithConcurrency(extraTasks, 2);
    extraResults.forEach((r) => {
      if (r.status === 'fulfilled' && Array.isArray(r.value?.items)) {
        eventsList.push(...r.value.items);
      }
    });
  }

  return {
    shops: shopsData?.shops || [],
    summary: summaryData,
    globalDiagnostics: globalDiagData,
    shopDiagnostics: globalDiagData,
    eventsAvailable: Array.isArray(eventsData?.items),
    events: eventsList,
    eventsTotal: totalEventsCount,
    images: [...(imagesDataA?.items || []), ...(imagesDataB?.items || [])],
    faults: faultsData?.items || [],
    deviceHealth: healthData?.items || [],
    warnings,
  };
}

export async function awsSessionLogin(username, password) {
  const body = new URLSearchParams({ username, password });
  const res = await fetch(`${SESSION_PROXY}/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'x-grobot-proxy-sid': getProxySid(),
    },
    body: body.toString(),
  });
  const data = await res.json();
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `Login failed (HTTP ${res.status})`);
  }
  return data.user;
}

export async function awsSessionLogout() {
  await fetch(`${SESSION_PROXY}/logout`, {
    headers: { 'x-grobot-proxy-sid': getProxySid() },
  }).catch(() => {});
}

// --- Node.js + MongoDB Backend Client ---

const AUTH_TOKEN_KEY = 'grobot_auth_token_v1';
const DEMO_MODE_KEY = 'grobot_demo_mode_v1';

export function getStoredAuthToken() {
  try {
    return localStorage.getItem(AUTH_TOKEN_KEY) || '';
  } catch {
    return '';
  }
}

export function setStoredAuthToken(token) {
  try {
    if (token) localStorage.setItem(AUTH_TOKEN_KEY, token);
    else localStorage.removeItem(AUTH_TOKEN_KEY);
  } catch {
    // ignore
  }
}

export function setDemoModeActive(active) {
  try {
    if (active) sessionStorage.setItem(DEMO_MODE_KEY, '1');
    else sessionStorage.removeItem(DEMO_MODE_KEY);
  } catch {
    // ignore
  }
}

export function getDemoModeActive() {
  try {
    return sessionStorage.getItem(DEMO_MODE_KEY) === '1';
  } catch {
    return false;
  }
}

export function getAuthHeaders() {
  const headers = { 'Content-Type': 'application/json' };
  const token = getStoredAuthToken();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  } else if (getDemoModeActive()) {
    headers['x-grobot-demo'] = 'true';
  }
  return headers;
}

export async function mongoSignUp(payload) {
  const res = await fetch(`${DB_PROXY}/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (!res.ok || !data.ok) {
    const err = new Error(data.error || `Sign up failed (HTTP ${res.status})`);
    err.mongoUnavailable = Boolean(data.mongoUnavailable || res.status === 503);
    throw err;
  }
  return data;
}

export async function mongoSignIn({ identifier, password }) {
  const res = await fetch(`${DB_PROXY}/auth/signin`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier, password }),
  });
  const data = await res.json();
  if (!res.ok || !data.ok) {
    const err = new Error(data.error || `Sign in failed (HTTP ${res.status})`);
    err.mongoUnavailable = Boolean(data.mongoUnavailable || res.status === 503);
    err.status = res.status;
    throw err;
  }
  return data;
}

export async function mongoFetchMe() {
  const token = getStoredAuthToken();
  if (!token) return null;
  const res = await fetch(`${DB_PROXY}/auth/me`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await res.json();
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Session expired');
  }
  return { user: data.user, shop: data.shop || null };
}

export async function mongoLogout() {
  const token = getStoredAuthToken();
  if (!token) return;
  await fetch(`${DB_PROXY}/auth/logout`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  }).catch(() => {});
}

export async function mongoListUsers() {
  const res = await fetch(`${DB_PROXY}/auth/users`, {
    headers: getAuthHeaders(),
  });
  return res.json();
}

export async function fetchWorkflowConfig() {
  const res = await fetch(`${DB_PROXY}/config`, { signal: AbortSignal.timeout(6000) });
  return res.json();
}

export async function fetchMongoHealth() {
  const res = await fetch(`${DB_PROXY}/health`);
  return res.json();
}

export async function fetchMongoState(shopId = null) {
  const qs = shopId ? `?shop_id=${encodeURIComponent(shopId)}` : '';
  const res = await fetch(`${DB_PROXY}/state${qs}`, {
    signal: AbortSignal.timeout(8000),
    headers: getAuthHeaders(),
  });
  return res.json();
}

export async function fetchMongoBootstrap(shopId = null) {
  const qs = shopId ? `?shop_id=${encodeURIComponent(shopId)}` : '';
  const res = await fetch(`${DB_PROXY}/bootstrap${qs}`, {
    signal: AbortSignal.timeout(8000),
    headers: getAuthHeaders(),
  });
  return res.json();
}

export async function saveMongoReview({ event_id, shop_id, review_status, updated_by }) {
  const res = await fetch(`${DB_PROXY}/reviews`, {
    method: 'POST',
    headers: getAuthHeaders(),
    body: JSON.stringify({ event_id, shop_id, review_status, updated_by }),
  });
  return res.json();
}

export async function createMongoTicket(ticket) {
  const res = await fetch(`${DB_PROXY}/tickets`, {
    method: 'POST',
    headers: getAuthHeaders(),
    body: JSON.stringify(ticket),
  });
  return res.json();
}

export async function updateMongoTicket(ticketId, patch) {
  const res = await fetch(`${DB_PROXY}/tickets/${encodeURIComponent(ticketId)}`, {
    method: 'PATCH',
    headers: getAuthHeaders(),
    body: JSON.stringify(patch),
  });
  return res.json();
}

export async function syncMongoAwsSnapshot({ events, faults }) {
  const res = await fetch(`${DB_PROXY}/sync-aws`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ events, faults }),
  });
  return res.json();
}

export async function notifyTechnicianFaults({ faults, trigger = 'auto' }) {
  const res = await fetch(`${DB_PROXY}/notify-faults`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ faults, trigger }),
  });
  return res.json();
}
