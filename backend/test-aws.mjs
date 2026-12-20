import assert from 'node:assert/strict';
import {store} from './aws-store.js';
import {readFileSync} from 'node:fs';
const docs=new Map();
let logins=0;
const aws=store({table:'test',client:'test',pool:'test'},{
  async send({input:i}){
    const k=i.Key||i.Item;
    if(!k){
      const items=[...docs.values()].filter(item=>item.pk.S===i.ExpressionAttributeValues[':pk'].S);
      return i.ExclusiveStartKey?{Items:items.slice(1)}:{Items:items.slice(0,1),LastEvaluatedKey:items.length>1?{page:1}:undefined};
    }
    const id=k.pk.S+'#'+k.sk.S;
    if(!i.Item)return {Item:docs.get(id)};
    if(docs.has(id))assert.equal(i.ExpressionAttributeValues[':prev'].S,docs.get(id).rev.S);
    docs.set(id,i.Item);
    return {};
  }
},{async send({input}){
  assert.equal(input.AuthFlow,'ADMIN_USER_PASSWORD_AUTH');
  if(input.AuthParameters.PASSWORD!=='fixture')throw Object.assign(Error(),{name:'NotAuthorizedException'});
  logins++;
  return {AuthenticationResult:{AccessToken:'mock'}};
}});
process.env.AUTH_JWT_SECRET='fixture-only-for-test-do-not-use';
globalThis.testStore=aws;
const fakeDb='data:text/javascript,export const getDb=async()=>globalThis.testStore';
const source=file=>readFileSync(new URL(file,import.meta.url),'utf8');
const asModule=s=>'data:text/javascript;base64,'+Buffer.from(s).toString('base64');
const authPath=asModule(source('auth.js').replace('./db.js',fakeDb));
const auth=await import(authPath);
const handlers=await import(asModule(source('dbHandlers.js').replace('./db.js',fakeDb).replace('./auth.js',authPath)
  .replace('./mailer.js','data:text/javascript,export const getMailerStatus=()=>null,sendTechnicianFaultEmail=async()=>null')));
for(let i=1;i<=8;i++){
  const username='shop'+i,shop_id='SHOP-00'+i;
  await aws.collection('shops').insertOne({shop_id});
  await aws.collection('users').insertOne({shop_id,username,role:'shopkeeper',is_active:true,user_id:'USR-'+shop_id,session_version:1});
}
for(let i=1;i<=8;i++){
  const username='shop'+i,shop_id='SHOP-00'+i;
  const credentials={identifier:username,password:'fixture',shop_id,role:'shopkeeper'};
  assert.equal((await auth.handleSignIn({...credentials,password:'invalid'})).status,401);
  const login=await auth.handleSignIn(credentials);
  assert.equal(login.status,200);
  const req={headers:{authorization:'Bearer '+login.body.token}};
  assert.equal((await auth.handleGetMe(req)).body.user.shop_id,shop_id);
  for(const review_status of ['To Check','Checked']){
    const update=await handlers.handleSaveReview({shop_id,event_id:shop_id+'-F901',review_status},req);
    assert.equal(update.status,200);
  }
  await aws.collection('fault_tickets').updateOne({ticket_id:'t'+i},{$set:{shop_id}},{upsert:true});
  const state=(await handlers.handleGetState(shop_id)).body;
  assert.equal(state.reviews.length,1);
  assert.equal(state.reviews[0].review_status,'Checked');
  assert.equal(state.tickets.length,1);
  assert.equal(state.shops.length,1);
  await auth.handleLogout(req);
  assert.equal((await auth.handleGetMe(req)).status,401);
}
assert.equal(logins,8);
console.log('PASS AWS adapter, eight accounts, bad password, sessions, reviews, tickets, pagination and logout');
