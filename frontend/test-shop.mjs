// Run with node frontend/test-shop.mjs. Neither real credentials nor AWS calls are used.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const fixture = async file => {
  const source = readFileSync(new URL('./src/' + file, import.meta.url), 'utf8')
    .replace("'./shopDemo.js'",JSON.stringify(new URL('./src/services/shopDemo.js',import.meta.url).href))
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
Object.defineProperty(globalThis, 'localStorage', { writable:true, value: { getItem: () => 'fixture' } });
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

const api=await fixture('services/grobotApi.js');
const memory=new Map();
globalThis.localStorage={getItem:k=>memory.get(k),setItem:(k,v)=>memory.set(k,v),removeItem:k=>memory.delete(k)};
let networkCalls=0;
globalThis.fetch=()=>{networkCalls++;throw Error('Demo reached network');};
for(let i=1;i<=8;i++){
  const id='SHOP-00'+i, name='shop'+i;
  const args={identifier:name,password:name,shop_id:id,role:'shopkeeper'};
  await assert.rejects(api.mongoSignIn({...args,shop_id:'SHOP-00'+(i%8+1)}),{status:401});
  await assert.rejects(api.mongoSignIn({...args,password:'shop'+(i%8+1)}),{status:401});
  await assert.rejects(api.mongoSignIn({...args,role:'technician'}),{status:401});
  const auth=await api.mongoSignIn(args);
  api.setStoredAuthToken(auth.token);
  assert.equal((await api.mongoFetchMe()).user.shop_id,id);
  const bundle=await api.fetchAllCloudData({shopId:id});
  assert.equal(bundle.events.length,5);
  assert(bundle.images.every(r=>r.shop_id===id));
  assert.equal((await api.fetchMongoState(id)).tickets.length,0);
  await api.saveMongoReview({event_id:bundle.events[0].event_id,shop_id:id,review_status:'Checked'});
  await api.createMongoTicket({shop_id:id,title:'Demo'});
  const state=await api.fetchMongoState(id);
  assert.equal(state.tickets.length,1);
  assert.equal(state.reviews[0].review_status,'Checked');
  await api.mongoLogout();
  api.setStoredAuthToken('');
  assert.equal(await api.mongoFetchMe(),null);
}
assert.equal(networkCalls,0);
console.log('PASS 8 public demo pairs, role, shop, local state, logout and zero remote API calls');
