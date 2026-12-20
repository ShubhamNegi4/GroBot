// Read only a private file written by this provisioning run. Never log credentials.
import {readFileSync, readdirSync, lstatSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
const base='https://grobot-kappa.vercel.app';
const start=Number(process.argv[2]);
if(!Number.isSafeInteger(start)||start<1)throw Error('Missing provisioning time');
const files=readdirSync(homedir()).filter(f=>/^grobot-private-[0-9]+\.json$/.test(f)&&Number(f.slice(15,-5))>=start);
if(!files.length) {
 console.log('No new passwords generated. Sign in with the existing credentials to verify access.');
 process.exit(0);
}
if(files.length!==1) throw Error('More than one private file found. Verify accounts manually.');
const path=join(homedir(),files[0]),stat=lstatSync(path);
if(!stat.isFile()||stat.uid!==process.getuid()||(stat.mode&0o077))throw Error('Unexpected permissions on the shop credentials file');
const rows=JSON.parse(readFileSync(path,'utf8'));
if(!Array.isArray(rows)||!rows.length||rows.length>8||new Set(rows.map(r=>r.shop_id)).size!==rows.length)throw Error('Invalid account list');
let passed=0,cloud=false;
for(const {shop_id,username,password} of rows){
 if(!/^SHOP-00[1-8]$/.test(shop_id)||username!=='shop'+Number(shop_id.slice(-3))||typeof password!=='string'||!password)throw Error('Invalid account record');
 const opts={redirect:'error',signal:AbortSignal.timeout(30000)};
 const login=await fetch(base+'/db-api/auth/signin',{...opts,method:'POST',headers:{'Content-Type':'application/json'},
  body:JSON.stringify({identifier:username,password,shop_id,role:'shopkeeper'})});
 const data=await login.json().catch(()=>({}));
 if(!login.ok||!data.token||data.user?.shop_id!==shop_id||data.user?.role!=='shopkeeper'){
  console.error('Sign-in stopped at',shop_id,'HTTP',login.status,'Check Vercel variables and Atlas access.');process.exitCode=1;break;
 }
 const headers={Authorization:'Bearer '+data.token};
 try{
  const me=await fetch(base+'/db-api/auth/me',{...opts,headers});
  if(!me.ok||(await me.json()).user?.shop_id!==shop_id)throw Error('Session restore failed for '+shop_id);
  if(!passed){
   try {
   const feed=await fetch(base+'/cloud-api/events?shop_id='+shop_id+'&limit=1',{...opts,headers});
   cloud=feed.ok&&Array.isArray((await feed.json().catch(()=>({}))).items);
   console.log('AWS events',cloud?'reachable':'unavailable','HTTP',feed.status);
   } catch { console.log('AWS events check unavailable'); }
  }
  passed++;console.log('Verified',username);
 }finally{await fetch(base+'/db-api/auth/logout',{method:'POST',headers,redirect:'error',signal:AbortSignal.timeout(15000)}).catch(()=>{});}
}
console.log(passed,'of',rows.length,'new logins verified. Private password file:',path);
if(!cloud)console.log('AWS sightings require a valid GROBOT_API_TOKEN and a redeployment.');
