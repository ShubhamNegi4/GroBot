// Administrator CLI. Dry run unless --apply. Never print credentials to the terminal.
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { hashPassword, getPermissionsForRole } from './auth.js';
import { DEFAULT_SHOPS } from './db.js';

export function plan(users, replaceSeeded=false, shortIds=false) {
  return DEFAULT_SHOPS.map(shop => {
    const id=shop.shop_id;
    const username=shortIds?'shop'+Number(id.slice(-3)):id.toLowerCase();
    const matches=users.filter(u=>u.username===username || u.user_id==='USR-'+id ||
      u.shop_id===id && u.role==='shopkeeper' || u.email===username+'@grobot.retail');
    const current=matches[0];
    if (matches.length>1 || (current && (current.role!=='shopkeeper' || current.shop_id!==id ||
      current.username!==username || current.user_id!=='USR-'+id || current.is_active===false))) {
      return {id,action:'review'};
    }
    const action=!current?'create':!current.password_hash?'activate':replaceSeeded?'rotate':'keep';
    return {id,username,action,current,shop};
  });
}

export async function apply(users,actions,save) {
  if (actions.some(a=>a.action==='review')) throw new Error('Resolve account conflicts first.');
  const pending=actions.filter(a=>a.action!=='keep').map(a=>({...a,password:randomBytes(24).toString('base64url')}));
  if (!pending.length) return;
  save(pending.map(({id,username,password})=>({shop_id:id,username,password})));
  for (const {id,username,password,shop,current} of pending) {
    const now=new Date().toISOString();
    const password_hash=hashPassword(password);
    if (current) {
      const result=await users.updateOne({_id:current._id,username,shop_id:id,role:'shopkeeper',
        is_active:{$ne:false},password_hash:current.password_hash??null},
        {$set:{password_hash,updated_at:now,failed_attempts:0,lock_until:null},$inc:{session_version:1}});
      if(result.matchedCount!==1) throw new Error('Account changed during provisioning. Check '+id);
    } else {
      await users.insertOne({username,user_id:'USR-'+id,name:shop.owner,email:username+'@grobot.retail',
        role:'shopkeeper',shop_id:id,permissions:getPermissionsForRole('shopkeeper'),is_active:true,
        password_hash,session_version:1,created_at:now,updated_at:now});
    }
    console.log(id,'saved');
  }
}

async function main() {
  const { MongoClient }=await import('mongodb');
  const uri=process.env.MONGODB_URI;
  if(!uri) throw new Error('Run from a trusted admin environment with MONGODB_URI set.');
  const client=new MongoClient(uri,{serverSelectionTimeoutMS:8000});
  try {
    await client.connect();
    const users=client.db(process.env.MONGODB_DB || 'grobot_db').collection('users');
    const actions=plan(await users.find({}).toArray(),process.argv.includes('--rotate-seeded'),process.argv.includes('--short-ids'));
    console.table(actions.map(({id,action})=>({id,action})));
    if (actions.some(a=>a.action==='review')) throw new Error('Resolve account conflicts first.');
    if (!process.argv.includes('--apply')) return;
    await users.createIndex({username:1},{unique:true});
    await users.createIndex({email:1},{unique:true,sparse:true});
    await apply(users,actions,items=>{
      const dest=join(homedir(),'grobot-private-'+Date.now()+'.json');
      writeFileSync(dest,JSON.stringify(items,null,2),{flag:'wx',mode:0o600});
      console.log('Private credential file',dest,'Keep only entries logged as saved.');
    });
  } finally {await client.close()}
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)
  main().catch(e=>{console.error('Provisioning stopped.',e.code||'Review account conflicts and MongoDB configuration.');process.exitCode=1});
