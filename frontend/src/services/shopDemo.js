// A public presentation uses only the pilot photos and browser-local records.
// A demo marker has no server authority and is never sent as a bearer token.
import { SHOP_DIRECTORY } from '../data/mockGrobotData.js';

const prefix='grobot-demo-v1/';
export function demoSession(token) {
  if (!token?.startsWith(prefix)) return null;
  const id=token.slice(prefix.length);
  const shop=SHOP_DIRECTORY.find(s=>s.shop_id===id);
  if (!shop) throw Object.assign(new Error('Invalid demo'),{status:401});
  return {ok:true, token, shop:{...shop,name:shop.name+' · Demo'},user:{
    role:'shopkeeper',username:'shop'+Number(id.slice(-3)),shop_id:id,name:shop.owner+' · Demo'
  }};
}

export function demoLogin({identifier,password,role,shop_id}) {
  if (!/^shop[1-8]$/.test(password)) return null;
  if (identifier!==password || role!=='shopkeeper' || shop_id!=='SHOP-00'+password.slice(-1))
    throw Object.assign(new Error('Check the selected shop and login.'),{status:401});
  return demoSession(prefix+shop_id);
}

const samples=[
  [1,'RAT','Storage Room – Rear Corner','03'],
  [2,'LIZARD','Grocery Section – Bottom Shelf','02'],
  [3,'COCKROACH','Dairy Section – Corner 1','01'],
  [5,'SNAKE','Storage Room – Rear Corner','03'],
  [7,'LIZARD','Dairy Section – Corner 1','01']
];

export function demoRequest(session,path,options) {
  const {shop}=session, id=shop.shop_id;
  const url=new URL(path,'https://demo.invalid');
  const input=JSON.parse(options.body || '{}');
  const target=url.searchParams.get('shop_id') || input.shop_id;
  if (target && target!==id) throw Error('Wrong store');
  const key=session.token+'/records';
  const data=JSON.parse(localStorage.getItem(key)||'null') ||
    {start:Date.now(),reviews:[],tickets:[]};
  const save=()=>localStorage.setItem(key,JSON.stringify(data));
  if (!localStorage.getItem(key)) save();
  const rows=samples.map((_,index)=>{
    const [photo,pest_type,location,pir]=samples[(index+Number(id.slice(-1))-1)%samples.length];
    return {event_id:id+'-F90'+photo,shop_id:id,pest_type,location,pir_device_id:'PIR-'+pir,
      trigger_source:'PIR',status:'PEST_DETECTED',data_source:'DEMO',image_url:'/demo/'+photo+'.jpg',
      observed_at:new Date(data.start-index*19*3600000).toISOString()};
  });
  const reply=body=>Response.json({ok:true,...body});
  switch(url.pathname){
    case '/cloud-api/events':
    case '/cloud-api/images':return reply({items:rows,total:rows.length});
    case '/cloud-api/faults':
    case '/cloud-api/device-health':return reply({items:[],total:0});
    case '/db-api/state':
    case '/db-api/bootstrap':return reply({connected:true,shops:[shop],reviews:data.reviews,tickets:data.tickets});
    case '/db-api/reviews':
      if (!rows.some(r=>r.event_id===input.event_id)) throw Error('Unknown sighting');
      data.reviews=[...data.reviews.filter(r=>r.event_id!==input.event_id),input];
      save();
      return reply({review:input});
    case '/db-api/tickets': {
      const ticket={...input,shop_id:id,shop_name:shop.name,assigned_to:'Demo technician',
        notes:'Local demo only. No email sent.',email_notified:false};
      data.tickets.unshift(ticket);
      save();
      return reply({ticket});
    }
    default:throw Error('Unavailable in the public demo');
  }
}
