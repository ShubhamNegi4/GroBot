// Only used after the owner activates GROBOT_AWS_CONFIG in Vercel Production.
import { randomUUID } from 'node:crypto';
import { DynamoDBClient, QueryCommand, GetItemCommand, PutItemCommand } from '@aws-sdk/client-dynamodb';
import { CognitoIdentityProviderClient, AdminInitiateAuthCommand } from '@aws-sdk/client-cognito-identity-provider';
import { awsCredentialsProvider } from '@vercel/oidc-aws-credentials-provider';

const ids = { users:'username', shops:'shop_id', event_reviews:'event_id',
  fault_tickets:'ticket_id', pest_events:'event_id', revoked_tokens:'jti',
  auth_audit_logs:'audit_id', fault_email_logs:'ticket_id' };

let cached;
export function getAwsStore() {
  if (cached) return cached;
  const cfg = JSON.parse(process.env.GROBOT_AWS_CONFIG);
  if (!cfg.role || !cfg.pool || !cfg.client || !cfg.table) throw Error('Incomplete GroBot AWS configuration');
  const region = 'ap-southeast-2';
  const options = {region, credentials:awsCredentialsProvider({roleArn:cfg.role,clientConfig:{region}}),maxAttempts:5};
  cached = store(cfg, new DynamoDBClient(options), new CognitoIdentityProviderClient(options));
  return cached;
}

// Map only the operations used by the dashboard. Collection queries are paginated.
// The stored JSON keeps arrays, dates and review fields identical to the source.
export function store(cfg, ddb, cognito) {
  const TableName = cfg.table;
  async function verifyLogin(username,password) {
    try {
      const out = await cognito.send(new AdminInitiateAuthCommand({
        UserPoolId:cfg.pool, ClientId:cfg.client, AuthFlow:'ADMIN_USER_PASSWORD_AUTH',
        AuthParameters:{USERNAME:username,PASSWORD:password}
      }));
      return Boolean(out.AuthenticationResult?.AccessToken);
    } catch(e) {
      if (['NotAuthorizedException','UserNotFoundException'].includes(e.name)) return false;
      throw Error('Cognito authentication unavailable');
    }
  }
  function collection(name) {
    if (!Object.hasOwn(ids,name)) throw Error('Unsupported collection');
    const id=ids[name], pk={S:name};
    const key=value=>{
      if(typeof value!=='string'||!value) throw Error('Missing record key');
      return {pk,sk:{S:value}};
    };
    async function read(value) {
      const {Item}=await ddb.send(new GetItemCommand({TableName,Key:key(value),ConsistentRead:true}));
      return Item;
    }
    async function list(){
      let ExclusiveStartKey, rows=[];
      do {
        const page=await ddb.send(new QueryCommand({TableName,KeyConditionExpression:'pk = :pk',
          ExpressionAttributeValues:{':pk':pk},ExclusiveStartKey,ConsistentRead:true}));
        rows.push(...page.Items.map(i=>JSON.parse(i.doc.S)));
        ExclusiveStartKey=page.LastEvaluatedKey;
      } while(ExclusiveStartKey);
      return rows;
    }
    async function findRows(q={},opts={}){
      let rows;
      if (q[id]) {
        const item=await read(q[id]);
        rows=item?[JSON.parse(item.doc.S)]:[];
      } else rows=await list();
      const matches=(row,query)=>Object.entries(query).every(([k,v])=>
        k==='$or'?v.some(part=>matches(row,part)):row[k]===v);
      return rows.filter(row=>matches(row,q)).map(row=>{
        for(const [k,v] of Object.entries(opts.projection||{})) if(v===0) delete row[k];
        return row;
      });
    }
    function find(q,opts){
      let order={};
      return {sort(spec){order=spec;return this;},async toArray(){
        return (await findRows(q,opts)).sort((a,b)=>{
          for(const [k,dir] of Object.entries(order)){
            const c=String(a[k]??'').localeCompare(String(b[k]??''));
            if(c)return dir*c;
          }
          return 0;
        });
      }};
    }
    function put(row,prev){
      if (name==='users' && row.password_hash) throw Error('Passwords belong in Cognito');
      const Item={...key(row[id]),doc:{S:JSON.stringify(row)},rev:{S:randomUUID()}};
      return ddb.send(new PutItemCommand({TableName,Item,ConditionExpression:prev?'rev = :prev':'attribute_not_exists(pk)',
        ...(prev?{ExpressionAttributeValues:{':prev':prev.rev}}:{})}));
    }
    async function updateOne(q,change,options={}){
      for(let attempt=0;attempt<3;attempt++){
        const prior=await read(q[id]);
        if (!prior&&!options.upsert) return {matchedCount:0};
        if (prior&&!change.$set) return {matchedCount:1};
        const row={...(prior?JSON.parse(prior.doc.S):change.$setOnInsert),...change.$set,[id]:q[id]};
        try {await put(row,prior);return {matchedCount:prior?1:0};}
        catch(e){if(e.name!=='ConditionalCheckFailedException') throw e;}
      }
      throw Error('Concurrent edit, please retry');
    }
    return {find,findOne:async(q,opts)=>(await findRows(q,opts))[0]??null,
      countDocuments:async()=>(await list()).length,
      insertOne:row=>put(name==='auth_audit_logs'?{...row,audit_id:randomUUID()}:row),
      updateOne,async bulkWrite(ops){
        for(const {updateOne:o} of ops) await updateOne(o.filter,o.update,{upsert:o.upsert});
      }};
  }
  // Isolate the demo series from customer records, tickets and pest alerts.
  const demandKey = month => ({pk:{S:'simulated_category_sales_v1'},sk:{S:month}});
  async function readDemandMonth(month) {
    const {Item} = await ddb.send(new GetItemCommand({
      TableName, Key:demandKey(month), ConsistentRead:true
    }));
    if (!Item) return Buffer.alloc(0);
    if (!Item.units?.B || Item.units.B.length !== Number(Item.bytes?.N)) throw Error('Invalid demand data');
    return Item.units.B;
  }
  async function extendDemandMonth(month, previous, next) {
    try {
      await ddb.send(new PutItemCommand({
        TableName, Item:{...demandKey(month),units:{B:next},bytes:{N:String(next.length)}},
        ConditionExpression:previous.length ? '#units = :old' : 'attribute_not_exists(pk)',
        ...(previous.length ? {ExpressionAttributeNames:{'#units':'units'},
          ExpressionAttributeValues:{':old':{B:previous}}} : {})
      }));
    } catch (e) {
      if (e.name !== 'ConditionalCheckFailedException') throw e;
      // A concurrent worker wrote first. The caller always reads back the stored series.
    }
  }
  return {verifyLogin,collection,readDemandMonth,extendDemandMonth};
}
