// Private, short-lived Mac presentation mode. Only the local process reads the
// owner-provided login file. Production continues to require full credentials.
import http from 'node:http';
import {readFileSync,lstatSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {execFile} from 'node:child_process';
import assert from 'node:assert/strict';
const path=process.argv[2], st=lstatSync(path);
assert(st.isFile() && st.uid===process.getuid() && !(st.mode&0o077),'Use the private shop login file');
const accounts=JSON.parse(readFileSync(path,'utf8'));
assert(accounts.length===8 && accounts.every(a=>/^SHOP-00[1-8]$/.test(a.shop_id)&&a.username==='shop'+a.shop_id.slice(-1)&&a.password.length>=12));
const pin=randomBytes(32).toString('hex'), cookie='gb_'+pin.slice(0,8)+'='+pin;
const site='https://grobot-kappa.vercel.app';
let origin,started=false;
const server=http.createServer(async(req,res)=>{
  function fail(status){res.writeHead(status,{'Content-Type':'application/json'});res.end('{"ok":false}');}
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('X-Frame-Options','DENY');
  try{
    if('http://'+req.headers.host!==origin || (req.headers.origin && req.headers.origin!==origin))return fail(403);
    if(!started && req.url==='/start/'+pin && req.method==='GET'){
      started=true;
      res.writeHead(303,{'Set-Cookie':cookie+'; HttpOnly; SameSite=Strict; Path=/; Max-Age=3600',Location:'/'});
      return res.end();
    }
    if(!req.headers.cookie?.split('; ').includes(cookie))return fail(403);
    const url=new URL(req.url,origin);
    if(url.origin!==origin || !/^\/(?:$|assets\/|db-api\/|cloud-api\/|[\w.-]+\.(?:png|svg|ico)$)/.test(url.pathname))return fail(404);
    const options={method:req.method,redirect:'error',headers:{},signal:AbortSignal.timeout(30000)};
    if(req.headers.authorization)options.headers.Authorization=req.headers.authorization;
    if(req.method!=='GET'){
      if(req.headers.origin!==origin||!['PATCH','POST'].includes(req.method))return fail(403);
      let raw='';
      req.setEncoding('utf8');
      for await(const chunk of req){raw+=chunk;if(raw.length>100000)return fail(413);}
      if(url.pathname==='/db-api/auth/signin'){
        const data=JSON.parse(raw);
        if(data.role==='shopkeeper'){
          const a=accounts.find(a=>a.shop_id===data.shop_id&&a.username===data.identifier&&a.username===data.password);
          if(!a)return fail(401);
          raw=JSON.stringify({identifier:a.username,password:a.password,role:'shopkeeper',shop_id:a.shop_id});
        }
      }
      options.headers['Content-Type']='application/json';
      options.body=raw;
    }
    const result=await fetch(site+url.pathname+url.search,options);
    const body=Buffer.from(await result.arrayBuffer());
    res.writeHead(result.status,{'Content-Type':result.headers.get('content-type')||'application/octet-stream'});
    res.end(body);
  }catch{fail(502);}
});
server.listen(0,'127.0.0.1',()=>{
  origin='http://127.0.0.1:'+server.address().port;
  console.log('Private browser session opening. Live store data and actions. Ctrl+C to stop. Expires in one hour.');
  execFile('open',[origin+'/start/'+pin],error=>{if(error)server.close();});
  setTimeout(()=>process.exit(),3600000).unref();
});
