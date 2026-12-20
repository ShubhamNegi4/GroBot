const BACKEND_ORIGIN = (import.meta.env.VITE_BACKEND_URL || '').replace(/\/+$/, '');
const CLOUD_PROXY = `${BACKEND_ORIGIN}/cloud-api`;
const DB_PROXY = `${BACKEND_ORIGIN}/db-api`;

async function authorizedFetch(url, options = {}) {
  const token = getStoredAuthToken();
  if (!token) throw new Error('Please sign in.');
  const res = await fetch(url, {
    ...options, headers: { ...options.headers, Authorization: 'Bearer ' + token },
  });
  if (res.status === 401 && token === getStoredAuthToken()) {
    window.dispatchEvent(new Event('grobot:expired'));
  }
  return res;
}

// The proxy already retries throttled requests. Only retry a dropped connection
// once here, and share simultaneous reads of the same resource.
const pendingReads = new Map();

async function readCloud(path) {
  for (let attempt = 0; ; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const res = await authorizedFetch(CLOUD_PROXY + path, {
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(path + ' HTTP ' + res.status);
      return await res.json();
    } catch (err) {
      if (attempt || err.name !== 'TypeError' || controller.signal.aborted) throw err;
    } finally {
      clearTimeout(timer);
    }
  }
}

function cloudFetchJson(path) {
  const key = JSON.stringify([getStoredAuthToken(), path]);
  if (!pendingReads.has(key)) {
    pendingReads.set(key, readCloud(path).finally(() => pendingReads.delete(key)));
  }
  return pendingReads.get(key);
}

/**
 * Runs async tasks with bounded concurrency to avoid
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

export async function fetchShopImages(shopId, limit = 100, target = null) {
  if (!shopId) return [];
  const items = [];
  let offset = 0;
  do {
    const page = await cloudFetchJson(
      `/images?shop_id=${encodeURIComponent(shopId)}&limit=${limit}&offset=${offset}`
    );
    items.push(...(page?.items || []));
    if (!target || items.some(row => row.event_id === target)) break;
    const next = Number(page?.next_offset);
    if (!Number.isSafeInteger(next) || next <= offset || next >= page.total) break;
    offset = next;
  } while (true);
  return items;
}

export async function fetchAllCloudData({
  shopId, days = 'all', forceRefresh = false, technician = false,
} = {}) {
  const shopParam = shopId ? 'shop_id=' + encodeURIComponent(shopId) + '&' : '';
  const nocache = forceRefresh ? '&nocache=1' : '';
  const query = shopId ? '?' + shopParam + 'limit=100' + nocache : forceRefresh ? '?nocache=1' : '';
  const globalView = !shopId;

  // Store charts use scoped events. Reserve global reads for staff.
  const tasks = technician ? {faults:"/faults"+query, health:"/device-health"+query} : {
    ...(!shopId && { summary: '/summary?days=' + encodeURIComponent(days) + nocache }),
    faults: '/faults' + query,
    events: '/events?' + shopParam + 'limit=100&offset=0' + nocache,
    images: '/images?shop_id=' + encodeURIComponent(shopId || 'SHOP-001') + '&limit=100&offset=0' + nocache,
    health: '/device-health' + query,
    ...(globalView && {
      shops: '/shops' + query,
      diagnostics: '/diagnostics?days=' + encodeURIComponent(days) + nocache,
      otherImages: '/images?shop_id=SHOP-002&limit=50&offset=0' + nocache,
    }),
  };
  const names = Object.keys(tasks);
  const results = await runWithConcurrency(
    names.map((name) => () => cloudFetchJson(tasks[name])),
    shopId ? 4 : 3
  );
  const pages = Object.fromEntries(names.map((name, idx) => [name, results[idx]]));

  const warnings = [];
  const valOrWarn = (r, label) => {
    if (!r) return null;
    if (r.status === 'fulfilled') return r.value;
    warnings.push(`${label}: ${r.reason?.message || 'unavailable'}`);
    return null;
  };

  const shopsData = valOrWarn(pages.shops, 'shops');
  const summaryData = valOrWarn(pages.summary, 'summary');
  const globalDiagData = valOrWarn(pages.diagnostics, 'diagnostics');
  const eventsData = valOrWarn(pages.events, 'events');
  const imagesDataA = valOrWarn(pages.images, 'images');
  const imagesDataB = valOrWarn(pages.otherImages, 'images-b');
  const faultsData = valOrWarn(pages.faults, 'faults');
  const healthData = valOrWarn(pages.health, 'device-health');

  // Read remaining pages for this shop without a global scan.
  const eventsList = [...(eventsData?.items || [])];
  const totalEventsCount = eventsData?.total ?? eventsList.length;
  if (eventsData?.next_offset != null && totalEventsCount > 100) {
    const extraTasks = Array.from({ length: Math.ceil(totalEventsCount / 100) - 1 }, (_, i) => 100 * (i + 1))
      .filter((off) => off < totalEventsCount)
      .map((off) => () => cloudFetchJson(`/events?${shopParam}limit=100&offset=${off}${nocache}`));
    const extraResults = await runWithConcurrency(extraTasks, 2);
    extraResults.forEach((r) => {
      if (r.status !== 'fulfilled' || !Array.isArray(r.value?.items)) {
        throw new Error('Incomplete sighting history. Please refresh.');
      }
      eventsList.push(...r.value.items);
    });
  }

  return {
    shops: shopsData?.shops || Object.keys(summaryData?.by_shop || {}),
    eventsLoaded: technician || Array.isArray(eventsData?.items),
    summary: summaryData,
    globalDiagnostics: globalDiagData,
    shopDiagnostics: globalDiagData,
    events: eventsList,
    eventsTotal: totalEventsCount,
    images: [...(imagesDataA?.items || []), ...(imagesDataB?.items || [])],
    faults: faultsData?.items || [],
    deviceHealth: healthData?.items || [],
    warnings,
  };
}

const AUTH_TOKEN_KEY = 'grobot_auth_token_v1';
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

export function getAuthHeaders() {
  const headers = { 'Content-Type': 'application/json' };
  const token = getStoredAuthToken();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

export async function mongoSignIn({ identifier, password, role, shop_id }) {
  const res = await fetch(`${DB_PROXY}/auth/signin`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(15000),
    body: JSON.stringify({ identifier, password, role, shop_id }),
  });
  const data = await res.json();
  if (!res.ok || !data.ok) {
    const err = new Error(data.error || `Sign in failed (HTTP ${res.status})`);
    err.mongoUnavailable = Boolean(data.mongoUnavailable || res.status === 503);
    err.status = res.status;
    throw err;
  }
  if (!data.token || data.user?.role !== role ||
      (role === 'shopkeeper' && (!shop_id || data.user.shop_id !== shop_id))) {
    throw Object.assign(new Error('Unexpected account or store.'), { status: 401 });
  }
  return data;
}

export async function mongoFetchMe() {
  const token = getStoredAuthToken();
  if (!token) return null;
  const res = await fetch(`${DB_PROXY}/auth/me`, {
    signal: AbortSignal.timeout(12000),
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await res.json();
  if (!res.ok || !data.ok) {
    throw Object.assign(new Error(data.error || 'Session unavailable'), { status: res.status });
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
  const res = await authorizedFetch(`${DB_PROXY}/auth/users`, {
    headers: getAuthHeaders(),
  });
  return res.json();
}

export async function fetchWorkflowConfig() {
  const res = await authorizedFetch(`${DB_PROXY}/config`, { signal: AbortSignal.timeout(6000) });
  return res.json();
}

export async function fetchMongoHealth() {
  const res = await authorizedFetch(`${DB_PROXY}/health`);
  return res.json();
}

export async function fetchDemand(dates, signal) {
  // The backend derives the shop from the authenticated session.
  const res = await authorizedFetch(`${DB_PROXY}/demand`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(dates),
    signal,
  });
  if (!res.ok) throw new Error('Demand request failed');
  const data = await res.json();
  if (!data.ok || !data.simulated || data.neighbours !== 7 || !Array.isArray(data.top) ||
      data.top.length > 3 || data.top.some(row => !Number.isInteger(row.share) ||
        row.share < 0 || row.share > 100)) throw new Error('Invalid demand summary');
  return data;
}

export async function fetchMongoState(shopId = null) {
  const qs = shopId ? `?shop_id=${encodeURIComponent(shopId)}` : '';
  const res = await authorizedFetch(`${DB_PROXY}/state${qs}`, {
    signal: AbortSignal.timeout(8000),
    headers: getAuthHeaders(),
  });
  return res.json();
}

export async function fetchMongoBootstrap(shopId = null) {
  const qs = shopId ? `?shop_id=${encodeURIComponent(shopId)}` : '';
  const res = await authorizedFetch(`${DB_PROXY}/bootstrap${qs}`, {
    signal: AbortSignal.timeout(8000),
    headers: getAuthHeaders(),
  });
  return res.json();
}

export async function saveMongoReview({ event_id, shop_id, review_status, updated_by }) {
  const res = await authorizedFetch(`${DB_PROXY}/reviews`, {
    method: 'POST',
    headers: getAuthHeaders(),
    signal: AbortSignal.timeout(10000),
    body: JSON.stringify({ event_id, shop_id, review_status, updated_by }),
  });
  return res.json();
}

export async function createMongoTicket(ticket) {
  const res = await authorizedFetch(`${DB_PROXY}/tickets`, {
    method: 'POST',
    headers: getAuthHeaders(),
    body: JSON.stringify(ticket),
  });
  return res.json();
}

export async function updateMongoTicket(ticketId, patch) {
  const res = await authorizedFetch(`${DB_PROXY}/tickets/${encodeURIComponent(ticketId)}`, {
    method: 'PATCH',
    headers: getAuthHeaders(),
    body: JSON.stringify(patch),
  });
  return res.json();
}

export async function syncMongoAwsSnapshot({ events, faults }) {
  const res = await authorizedFetch(`${DB_PROXY}/sync-aws`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ events, faults }),
  });
  return res.json();
}

export async function notifyTechnicianFaults({ faults, trigger = 'auto' }) {
  const res = await authorizedFetch(`${DB_PROXY}/notify-faults`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ faults, trigger }),
  });
  return res.json();
}

// Use shop-scoped AWS feeds for administrators as well as shopkeepers.
// Keep a failed history separate from a successful result with zero sightings.
export async function fetchAdminData(shopIds, forceRefresh = false) {
  const suffix = forceRefresh ? '&nocache=1' : '';
  const token = getStoredAuthToken();
  const perStore = await runWithConcurrency(shopIds.map(id => async () => {
    const query = '?shop_id=' + encodeURIComponent(id) + '&limit=100';
    async function read(route, firstPageOnly = false) {
      const rows = [];
      const seen = new Set();
      let offset = 0, total;
      while (true) {
        if (!token || token !== getStoredAuthToken()) throw Error('Session changed');
        const page = await cloudFetchJson('/' + route + query + '&offset=' + offset + suffix);
        if (page?.ok === false || !Array.isArray(page?.items)) throw Error('Invalid ' + route + ' response');
        if (page.total != null) {
          const count = Number(page.total);
          if (!Number.isSafeInteger(count) || count < 0 || (total != null && total !== count)) {
            throw Error('Inconsistent ' + route + ' total');
          }
          total = count;
        }
        for (const row of page.items) {
          if (row.shop_id ? row.shop_id !== id : !row.event_id?.startsWith(id + '-F')) {
            throw Error('Unexpected shop');
          }
          if (route === 'events' || route === 'images') {
            if (!row.event_id?.startsWith(id + '-F') || seen.has(row.event_id)) throw Error('Invalid event ID');
            seen.add(row.event_id);
          }
          rows.push({ ...row, shop_id: id });
        }
        if (firstPageOnly) return rows; // Older images load when inspected.
        if (page.next_offset == null || rows.length === total) break;
        const next = Number(page.next_offset);
        if (!page.items.length || !Number.isSafeInteger(next) || next !== rows.length || next <= offset) {
          throw Error('Incomplete ' + route + ' page');
        }
        offset = next;
      }
      if (total != null && rows.length !== total) throw Error('Incomplete ' + route + ' history');
      return rows;
    }

    const events = await read('events');
    const warnings = [];
    async function optional(route) {
      try { return await read(route, route === 'images'); }
      catch { warnings.push(id + ' ' + route); return []; }
    }
    const faults = await optional('faults');
    const deviceHealth = await optional('device-health');
    const images = events.length ? await optional('images') : [];
    return { events, faults, deviceHealth, images, warnings };
  }), 3);

  const missingShops = shopIds.filter((_, i) => perStore[i].status !== 'fulfilled');
  const loaded = perStore.filter(r => r.status === 'fulfilled').map(r => r.value);
  if (!loaded.length) throw Error('No shop histories available');
  const events = loaded.flatMap(r => r.events).sort((a,b) => Date.parse(b.observed_at) - Date.parse(a.observed_at));
  return {
    shops: shopIds, missingShops, eventsLoaded: true, events, eventsTotal: events.length,
    faults: loaded.flatMap(r => r.faults),
    deviceHealth: loaded.flatMap(r => r.deviceHealth),
    images: loaded.flatMap(r => r.images),
    warnings: [...missingShops, ...loaded.flatMap(r => r.warnings)],
  };
}
