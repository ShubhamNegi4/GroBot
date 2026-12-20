// Standalone tests with no network, MongoDB or credentials.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const source=name=>readFileSync(new URL(name,import.meta.url),'utf8');
const asModule=s=>'data:text/javascript;base64,'+Buffer.from(s).toString('base64');
const dbPath=asModule(source('db.js').replace("import { MongoClient } from 'mongodb';","").split('let cachedClient')[0]+'export const getDb=async()=>globalThis.mockGroBotDb;');
const authPath=asModule(source('auth.js').replace('./db.js',dbPath));
const auth=await import(authPath);
const {plan,apply}=await import(asModule(source('provision.mjs').replace('./db.js',dbPath).replace('./auth.js',authPath)));
const {authorize,limitResponse}=await import(asModule(source('access.js').replace('./auth.js',authPath)));
const rows=[];
let creds;
const users={insertOne:async row=>rows.push(row),findOne:async q=>rows.find(r=>r.username===(q.username??q.$or[0].username)),updateOne:async()=>({matchedCount:1})};
globalThis.mockGroBotDb={collection:n=>n==='users'?users:{findOne:async()=>null,insertOne:async()=>{}}};
process.env.AUTH_JWT_SECRET='unit-test-only-random-'+Date.now();
await apply(users,plan([]),items=>{creds=items});
assert.equal(rows.length,8);assert.equal(new Set(creds.map(a=>a.password)).size,8);
assert(plan(rows).every(a=>a.action==='keep'));
assert(plan(rows,true).every(a=>a.action==='rotate'));
assert.equal(plan([...rows,rows[0]])[0].action,'review');
for (const {shop_id,password} of creds) {
 const r=await auth.handleSignIn({identifier:shop_id,password});
 assert.equal(r.status,200);
 assert.equal(r.body.user.shop_id,shop_id);
 assert(!('password_hash' in r.body.user));
 const req={method:'GET',headers:{authorization:'Bearer '+r.body.token}};
 assert.equal((await auth.handleGetMe(req)).body.user.shop_id,shop_id);
 const qs=new URLSearchParams();
 assert.equal((await authorize(req,'cloud','events',qs)).user.shop_id,shop_id);
 assert.equal(qs.get('shop_id'),shop_id);
 const other=shop_id==='SHOP-001'?'SHOP-002':'SHOP-001';
 for (const [kind,path] of [['cloud','images'],['cloud','events'],['db','state'],['db','bootstrap']])
  assert.equal((await authorize(req,kind,path,new URLSearchParams({shop_id:other}))).status,403);
 assert.equal((await authorize(req,'db','auth/signup',new URLSearchParams())).status,403);
 assert.throws(()=>limitResponse(r.body.user,Buffer.from(JSON.stringify({items:[{shop_id:other}]}))));
 rows.find(u=>u.shop_id===shop_id).session_version++;
 assert.equal((await auth.handleGetMe(req)).status,401);
}
assert.equal((await authorize({headers:{'x-grobot-demo':'true'}},'db','state',new URLSearchParams())).status,401);
console.log('PASS eight accounts, login, restore, disabled old sessions, shop isolation, demo rejection');

// Only the isolated demo database may use the temporary per-store credentials.
const { demoShops } = await import(asModule(source('demo-shops.mjs')
  .replace('./db.js', dbPath).replace('./auth.js', authPath)));
process.env.VERCEL_ENV = 'preview';
process.env.GROBOT_SHOP_DEMO = '1';
process.env.MONGODB_DB = 'grobot_db';
await assert.rejects(demoShops(users, true));
rows.length = 0;
users.find = () => ({ toArray: async () => rows });
users.createIndex = async () => {};
process.env.MONGODB_DB = 'grobot_shop_demo';
await demoShops(users);
assert.equal(rows.length, 0);
await demoShops(users, true);
assert.equal(rows.length, 8);
for (let i = 1; i <= 8; i++) {
  const id = 'shop' + i;
  const shop_id = 'SHOP-00' + i;
  const credentials = { role: 'shopkeeper', shop_id, identifier: id, password: id };
  const signIn = body => auth.handleSignIn(body, id);
  const response = await signIn(credentials);
  assert.equal(response.status, 200);
  assert.equal(response.body.user.shop_id, shop_id);
  assert.equal((await signIn({ ...credentials, password: 'wrong' })).status, 401);
  assert.equal((await signIn({ ...credentials, role: 'admin' })).status, 401);
  assert.equal((await signIn({ ...credentials, shop_id: i === 1 ? 'SHOP-002' : 'SHOP-001' })).status, 401);
  const req = { headers: { authorization: 'Bearer ' + response.body.token } };
  assert.equal((await auth.handleGetMe(req)).status, 200);
  process.env.VERCEL_ENV = 'production';
  assert.equal((await signIn(credentials)).status, 401);
  assert.equal((await auth.handleGetMe(req)).status, 401);
  process.env.VERCEL_ENV = 'preview';
}
console.log('PASS eight demo sign-ins, store and role mismatch, invalid password, production lockout');
