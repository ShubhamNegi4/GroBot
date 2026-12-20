from notify import message
import json
def event(table,fields):
    return dict(eventName='INSERT',eventSourceARN='arn:aws:dynamodb:region:account:table/'+table+'/stream/1',
                dynamodb={'NewImage':{k:({'BOOL':v} if isinstance(v,bool) else {'S':v}) for k,v in fields.items()}})
p=dict(status='PEST_DETECTED',pest_alert=True,detection_mode='ML',event_id='SHOP-002-F901',event_key='confirmed#SHOP-002-F901',shop_id='SHOP-002',pest_type='RAT',location='Storage Room',observed_at='2026-12-19T14:35:00Z')
a=event('GroBot_PestAlerts',p)
assert message(a)[0]=='PEST' and '08:05 PM' in message(a)[2]
for change in [dict(status='NO_PEST'),dict(detection_mode='SIMULATED'),dict(pest_alert=False)]:
 assert message(event('GroBot_PestAlerts',{**p,**change})) is None
t=dict(origin='shopkeeper',status='Open',shop_id='SHOP-002',device_id='CAM-01',severity='High',title='Camera',description='Offline',ticket_id='TKT-1')
b=event('GroBotDashboardV1',dict(pk='fault_tickets',doc=json.dumps(t)))
assert message(b)[0]=='TECH'
for row in [a,b]:
 for op in ('MODIFY','REMOVE'):
  assert message({**row,'eventName':op}) is None
print('PASS ML and technician email routing, negative captures and updates')
