import {lstatSync,readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const file=process.argv[2], stat=lstatSync(file);
assert(stat.isFile()&&stat.uid===process.getuid()&&!(stat.mode&0o077),'Expected a private login file');
const rows=JSON.parse(readFileSync(file,'utf8'));
assert.equal(rows.length,8);
assert.equal(new Set(rows.map(r=>r.shop_id)).size,8);
const api=(path,opts)=>fetch('https://grobot-kappa.vercel.app/'+path,{
  ...opts,redirect:'error',signal:AbortSignal.timeout(30000)
});
for(const {username,password,shop_id} of rows){
  assert(/^SHOP-00[1-8]$/.test(shop_id)&&username==='shop'+Number(shop_id.slice(-3))&&password);
  const login=await api('db-api/auth/signin',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({role:'shopkeeper',shop_id,identifier:username,password})});
  assert.equal(login.status,200,'Login failed for '+username+' HTTP '+login.status);
  const data=await login.json();
  assert(data.token&&data.user?.role==='shopkeeper'&&data.user.shop_id===shop_id);
  const headers={Authorization:'Bearer '+data.token};
  try {
    assert.equal(login.headers.get('x-grobot-store'),'aws','Deployment is still using Atlas');
    const me=await api('db-api/auth/me',{headers});
    assert(me.ok&&(await me.json()).user.shop_id===shop_id);
    const state=await api('db-api/state?shop_id='+shop_id,{headers});
    assert(state.ok,'State request failed');
    const {shops,reviews,tickets}=await state.json();
    assert(shops.length===1&&[...shops,...reviews,...tickets].every(r=>r.shop_id===shop_id));
    const other=shop_id==='SHOP-001'?'SHOP-002':'SHOP-001';
    assert.equal((await api('db-api/state?shop_id='+other,{headers})).status,403);
    if(username==='shop1'){
      const events=await api('cloud-api/events?shop_id='+shop_id+'&limit=1',{headers});
      assert(events.ok&&Array.isArray((await events.json()).items),'AWS events feed failed');
    }
    console.log('PASS',username,reviews.length,'reviews',tickets.length,'tickets');
  } finally {
    const logout=await api('db-api/auth/logout',{headers,method:'POST'});
    assert(logout.ok);
  }
  assert.equal((await api('db-api/auth/me',{headers})).status,401);
}
console.log('PASS 8/8 Cognito sign-ins, sessions, DynamoDB state, shop isolation and logout');
