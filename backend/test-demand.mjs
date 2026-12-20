// No real credentials or network. Test the same GetItem and conditional PutItem commands as production.
import assert from 'node:assert/strict';
import {store} from './aws-store.js';
import {handleDemand, loadSales, summarise} from './demand.js';
import proxy from './vercel/db-proxy.js';

const items = new Map();
let writes = 0;
const db = store({table:'test'}, {async send({input}) {
  const row = input.Key || input.Item;
  assert.equal(input.TableName,'test');
  assert.equal(row.pk.S,'simulated_category_sales_v1');
  const key = row.sk.S;
  const prior = items.get(key);
  if (input.Key) {
    assert(input.ConsistentRead);
    return {Item:prior};
  }
  assert(row.units.B.length <= 31 * 64);
  const condition = input.ConditionExpression;
  if (condition === 'attribute_not_exists(pk)' ? prior :
    !prior || !Buffer.from(prior.units.B).equals(input.ExpressionAttributeValues[':old'].B)) {
    throw Object.assign(Error(), {name:'ConditionalCheckFailedException'});
  }
  writes++;
  items.set(key,structuredClone(row));
}});
process.env.GROBOT_AWS_CONFIG = 'test-only';
const now = Date.parse('2026-12-20T18:29:59.999Z');
const viewer = i => ({role:'shopkeeper',shop_id:'SHOP-00'+i});
const [rows, concurrent] = await Promise.all([loadSales(db,'2026-12-20'), loadSales(db,'2026-12-20')]);
assert.deepEqual(rows,concurrent);
assert.equal(rows.length,90);
assert.equal(writes,4);
const read = async date => { assert.equal(date,'2026-12-20'); return rows; };
const api = (i, body) => handleDemand(viewer(i),body,now,read);
for(let i = 1; i <= 8; i++) {
  const {status,body} = await api(i,{start:'2026-12-14'});
  assert.equal(status,200);
  assert.deepEqual(Object.keys(body).sort(), ['from','neighbours','ok','simulated','to','top']);
  assert.equal(body.neighbours,7);
  assert.equal(body.from,'2026-12-14');
  assert.equal(body.to,'2026-12-20');
  assert.equal(body.top[0].category,'Dry fruits');
  assert.equal((await api(i,{start:'2026-12-01'})).body.top[0].category,'Milk');
  assert.equal((await api(i,{})).body.from,'2026-09-22');
  assert.equal((await api(i,{start:'2026-11-21',end:'2026-11-21'})).body.to,'2026-11-21');
  for(const rec of body.top) assert.deepEqual(Object.keys(rec).sort(),['category','share']);
  assert(!JSON.stringify(body).includes('SHOP-'));
  // Erasing the viewer's entire sales history must not change the result.
  const erased = rows.map(({date,units}) => ({date,units:Buffer.from(units).fill(0,(i-1)*8,i*8)}));
  assert.deepEqual(summarise(erased,i-1,'2026-12-14','2026-12-20'),body);
  assert.equal((await api(i,{shop_id:'SHOP-001'})).status,400);
}
assert.equal((await api(2,{start:'2026-12-14'})).body.top[0].share,27);
assert.equal((await api(2,{start:'2026-12-01'})).body.top[0].share,28);
for (const obj of [{role:'admin'},{role:'technician'},null,viewer(9)]) {
  assert.equal((await handleDemand(obj,{},now,read)).status,403);
}
for(const input of [{start:'2026-12-41'},{start:'2026-12-03',end:'2026-12-02'},{start:'2026-02-29'},{rows:[]}]) {
  assert.equal((await api(1,input)).status,400);
}
assert.deepEqual((await api(1,{end:'2025-12-01'})).body.top,[]);
assert.equal((await handleDemand(viewer(2),{},now,async()=>{throw Error('down');})).status,503);
const next = await handleDemand(viewer(1),{},now+1,date=>loadSales(db,date));
assert.equal(next.body.to,'2026-12-21');
assert.equal(writes,5);
assert.deepEqual(await loadSales(db,'2026-12-20'),rows);
assert.equal(writes,5);
let http;
await proxy({url:'/api/db-proxy?__path=demand',method:'POST',headers:{},body:{}},
  {status(code){http=code;return this;},json(){},setHeader(){}});
assert.equal(http,401);
console.log('PASS 90 days, 8 shops, 8 categories, date ranges, private 7-store aggregation, concurrent writes, midnight, errors, unauthenticated denial');
const { seed } = await import('./seed-demand.mjs');
await seed(db,'2026-12-21');
assert.equal(writes,5);
await assert.rejects(seed({readDemandMonth:async()=>new Uint8Array(31*64)}, '2026-12-21'), /read-back/);
