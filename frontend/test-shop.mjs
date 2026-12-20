// Run with node frontend/test-shop.mjs. Neither real credentials nor AWS calls are used.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const fixture = async file => {
  const source = readFileSync(new URL('./src/' + file, import.meta.url), 'utf8')
    .replace('import.meta.env.VITE_BACKEND_URL', "''");
  return import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
};
const { fetchAllCloudData, fetchShopImages } = await fixture('services/grobotApi.js');
const { confidenceText } = await fixture('utils/sighting.js');
const calls = [];
const shopId = 'SHOP-002';
const events = Array.from({ length: 129 }, (_, i) => ({
  shop_id: shopId, event_id: shopId + '-F' + (900 - i),
}));
Object.defineProperty(globalThis, 'localStorage', { value: { getItem: () => 'fixture' } });
globalThis.fetch = async (url, { headers }) => {
  const u = new URL(url, 'https://test.invalid');
  calls.push([u, headers.Authorization]);
  const start = Number(u.searchParams.get('offset'));
  const items = u.pathname.endsWith('/events') || u.pathname.endsWith('/images') ? events : [];
  return { ok: true, status: 200, json: async () => ({
    items: items.slice(start, start + 100), total: items.length,
    next_offset: start + 100 < items.length ? start + 100 : null,
  }) };
};
const result = await fetchAllCloudData({ shopId });
assert.equal(result.events.length, 129);
assert.equal(calls.length, 5);
assert.equal(result.images.length, 100);
assert.equal((await fetchShopImages(shopId, 100, events.at(-1).event_id)).length, 129);
assert(calls.every(([u, token]) => token === 'Bearer fixture' && u.searchParams.get('shop_id') === shopId));
const score = confidence => confidenceText({ detection_mode: 'ML', confidence });
assert.equal(score('0.80943'), '80.94%');
assert.equal(score(0), '0.00%');
for (const input of ['', null, -1, 1.1, 'invalid']) assert.equal(score(input), 'Unavailable');
assert.equal(confidenceText({ confidence: 1, detection_mode: 'SIMULATED' }), 'Unavailable');
console.log('PASS shop pagination, scoped requests, older image lookup and ML scores');

// The selected shop and role must reach the backend. Never accept a response
// belonging to another shop, even if an older API returns HTTP 200.
const { mongoSignIn } = await fixture('services/grobotApi.js');
let reply;
globalThis.fetch = async (url, request) => {
  assert.equal(url, '/db-api/auth/signin');
  assert.equal(request.method, 'POST');
  const login = JSON.parse(request.body);
  assert.equal(login.role, reply.role);
  assert.equal(login.shop_id, reply.requestedShop);
  return { ok: true, json: async () => ({
    ok: true, token: 'fixture', user: { role: reply.returnedRole, shop_id: reply.returnedShop },
  }) };
};
for (let i = 1; i <= 8; i++) {
  const id = 'SHOP-00' + i;
  const credentials = { role: 'shopkeeper', shop_id: id, identifier: 'shop' + i, password: 'fixture' };
  reply = { role: 'shopkeeper', requestedShop: id, returnedRole: 'shopkeeper', returnedShop: id };
  assert.equal((await mongoSignIn(credentials)).user.shop_id, id);
  reply.returnedShop = i === 1 ? 'SHOP-002' : 'SHOP-001';
  await assert.rejects(mongoSignIn(credentials), { status: 401 });
}
for (const role of ['admin', 'technician']) {
  reply = { role, returnedRole: role };
  const credentials = { role, identifier: 'fixture', password: 'fixture' };
  assert.equal((await mongoSignIn(credentials)).user.role, role);
  reply.returnedRole = 'shopkeeper';
  await assert.rejects(mongoSignIn(credentials), { status: 401 });
}
console.log('PASS role selection, eight store IDs, mismatched shop and role responses');

const { nextPending } = await fixture('utils/sighting.js');
const history = ['Checked','Incorrect Detection','To Check','New'].map(review_status=>({review_status}));
assert.equal(nextPending(history),history[2]);
history[2].review_status='Checked';
assert.equal(nextPending(history),history[3]);
history[3].review_status='Incorrect Detection';
assert.equal(nextPending(history),undefined);
assert.equal(nextPending([]),undefined);
assert.equal(history.length,4);
console.log('PASS pending queue advances on check and dismissal, preserves history and empties');

// A UTC boundary must give the same result on the card, graph and history.
const {periodWindow, filterByPeriod, buildPestTrendsSeries, buildAffectedAreasData,
  buildHourlyActivitySeries} = await import('./src/utils/shopAnalytics.js');
const now = Date.parse('2026-12-20T11:30:00Z');
const midnight = Date.parse('2026-12-19T18:30:00Z');
const day = 86400000;
const sample = [now+1,now,midnight,midnight-1,midnight-day,midnight-6*day,
  midnight-7*day, midnight-29*day, midnight-30*day,midnight-89*day,midnight-90*day,
  Date.parse('2025-12-31T18:30:00Z'),Date.parse('2025-12-31T18:29:59Z')].map(t => ({
    observed_at:new Date(t).toISOString(), pest_type:'RAT', normalized_area:'Storage Room',
  }));
for (const [key, expected, custom] of [
  ['today',2], ['yesterday',2], ['7',5], ['20',6], ['30',7], ['90',9], ['12m',11], ['all',12],
  ['custom',2,{start:'2026-12-19',end:'2026-12-19'}],
  ['custom',3,{start:'2026-12-14',end:'2026-12-19'}],
  ['custom',4,{start:'2026-12-19'}], ['custom',10,{end:'2026-12-19'}],
  ['custom',0,{start:'2026-12-21',end:'2026-12-22'}],
]) {
  const range = periodWindow(key, now, custom);
  const selected = filterByPeriod(sample,range);
  assert.equal(selected.length,expected,key);
  const trends = buildPestTrendsSeries(sample,sample,range);
  assert.equal(trends.reduce((n,p)=>n+p.current,0),expected,key);
  if (key==='today') assert.equal(trends.reduce((n,p)=>n+p.previous,0),2);
  const areas = buildAffectedAreasData(selected,true);
  assert.equal(areas.reduce((n,a)=>n+a.count,0),expected);
  const hourly = buildHourlyActivitySeries(selected,sample,range);
  assert.equal(hourly.series.reduce((n,h)=>n+h.count,0),expected);
}
console.log('PASS IST midnight, all nine periods, custom endpoints and chart totals');

// Previously saved records retain their API values. The shop UI exposes three states.
const { FALSE_DETECTION, isChartSighting, matchesReview, reviewLabels, reviewKey } =
  await import('./src/utils/sighting.js');
const { computeInspectionProgress, buildPestDistributionData } = await import('./src/utils/shopAnalytics.js');
const records = ['New', 'To Check', 'Checked', 'Incorrect Detection'].map((review_status, i) => ({
  ...sample[1], event_id: i, review_status, status: 'PEST_DETECTED', image_url: 'photo-' + i,
}));
assert.deepEqual(records.map(r => reviewLabels[reviewKey(r.review_status)]),
  ['Unread', 'Unread', 'Reviewed', 'False detection']);
assert.equal(records.filter(r => matchesReview(r, 'New')).length, 2);
assert.equal(computeInspectionProgress(records).pendingCount, 2);
assert.equal(isChartSighting({...records[0], suppressed_by_fault:true}), false);
assert.equal(isChartSighting({...records[0], status:'NO_PEST'}), false);
records[0].review_status = FALSE_DETECTION;
assert.equal(nextPending(records).event_id, 1);
const progress = computeInspectionProgress(records);
assert.equal(progress.total, 2);
assert.equal(progress.pendingCount, 1);
assert.deepEqual(progress.segments.map(s => s.pct), [50,50]);
const falseRows = records.filter(r => matchesReview(r, FALSE_DETECTION));
assert.deepEqual(falseRows.map(r => r.image_url), ['photo-0','photo-3']);
assert.equal(nextPending(falseRows), undefined);
assert.equal(computeInspectionProgress(falseRows).total, 0);
assert.equal(falseRows.filter(isChartSighting).length, 0);
const included = records.filter(isChartSighting);
assert.equal(buildPestDistributionData(included).total, 2);
assert.equal(buildAffectedAreasData(included, true)[0].count, 2);
assert.equal(buildHourlyActivitySeries(included, included, periodWindow('all',now)).series
  .reduce((n, a) => n + (a.count || 0), 0), 2);
assert.equal(records.filter(r => matchesReview(r, 'ALL')).length, 4);
console.log('PASS false detection history, photos, legacy states, pending alerts, progress and chart counts');

// Admin sync must never use a failed global scan or an empty fallback archive.
const { fetchAdminData } = await fixture('services/grobotApi.js');
const ids = Array.from({length: 8}, (_, i) => 'SHOP-00' + (i + 1));
const adminCalls = [];
let fail = '';
let active = 0, peak = 0;
globalThis.fetch = async (url, request) => {
  const u = new URL(url, 'https://test.invalid');
  const id = u.searchParams.get('shop_id');
  const offset = Number(u.searchParams.get('offset'));
  const route = u.pathname.split('/').pop();
  adminCalls.push({id, route, offset, headers: request.headers, forced: u.searchParams.get('nocache')});
  peak = Math.max(peak, ++active);
  await new Promise(resolve => setTimeout(resolve, 1));
  active--;
  if (fail === 'all' || (fail === 'page' && offset > 0) || (fail === 'health' && route === 'device-health')) {
    return { ok:false, status:503 };
  }
  const total = route === 'events' ? (id === ids[0] ? 129 : id === ids[4] ? 0 : 1) : 0;
  const items = Array.from({length: Math.min(total-offset,100)}, (_, i) => ({
    shop_id:id, event_id:id+'-F'+(100+offset+i), observed_at:'2026-12-0'+id.at(-1)+'T00:00:00Z',
  }));
  if (id === ids[0] && offset) {
    if (fail === 'mixed') items[0].shop_id = ids[2];
    if (fail === 'duplicate') items[0].event_id = id + '-F100';
    if (fail === 'short') items.pop();
  }
  return {ok:true, json:async () => ({items,total,next_offset:offset+100<total ? offset+100 : null})};
};
const bundle = await fetchAdminData(ids, true);
assert.deepEqual(bundle.missingShops, []);
assert.equal(bundle.events.length, 135);
assert.equal(bundle.events[0].shop_id, 'SHOP-008');
assert.equal(bundle.events.filter(e => e.shop_id === ids[0]).length, 129);
assert.deepEqual(new Set(adminCalls.filter(c => c.route === 'events').map(c => c.id)),new Set(ids));
assert(adminCalls.every(c => ids.includes(c.id) && c.forced === '1' && c.headers.Authorization === 'Bearer fixture'));
assert(peak <= 3);
for (fail of ['short','mixed','duplicate','page']) {
  const partial = await fetchAdminData(ids);
  assert.deepEqual(partial.missingShops, [ids[0]]);
  assert.equal(partial.events.length, 6);
}
fail = 'health';
const limited = await fetchAdminData(ids);
assert.equal(limited.events.length, 135);
assert.equal(limited.warnings.length, 8);
fail = 'all';
await assert.rejects(fetchAdminData(ids), /No shop histories available/);
console.log('PASS eight scoped AWS feeds, pagination, true zero, partial outages, invalid rows and total outage');

const { demandDates } = await import('./src/utils/shopAnalytics.js');
const { fetchDemand } = await fixture('services/grobotApi.js');
const asDates = (period, custom) => demandDates(periodWindow(period, now, custom));
assert.deepEqual(asDates('7'), {start:'2026-12-14',end:'2026-12-20'});
assert.deepEqual(asDates('20'), {start:'2026-12-01',end:'2026-12-20'});
assert.deepEqual(asDates('all'), {end:'2026-12-20'});
assert.deepEqual(asDates('yesterday'), {start:'2026-12-19',end:'2026-12-19'});
assert.deepEqual(asDates('custom',{end:'2026-12-07'}), {end:'2026-12-07'});
assert.deepEqual(demandDates(periodWindow('today',midnight)), {start:'2026-12-20',end:'2026-12-20'});
assert.deepEqual(demandDates(periodWindow('today',midnight-1)), {start:'2026-12-19',end:'2026-12-19'});
const response = {ok:true, neighbours:7, simulated:true, top:[]};
globalThis.fetch = async (url, options) => {
  assert.equal(url, '/db-api/demand');
  assert.equal(options.method, 'POST');
  assert.equal(options.headers.Authorization,'Bearer fixture');
  assert.deepEqual(JSON.parse(options.body), asDates('20'));
  return {ok:true, json:async()=>response};
};
assert.deepEqual(await fetchDemand(asDates('20')),response);
response.neighbours = 8;
await assert.rejects(fetchDemand(asDates('20')), /Invalid demand/);
console.log('PASS neighbourhood demand uses the shared IST range, scoped login and dates only');
