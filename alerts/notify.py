import json, os, re
from datetime import datetime, timezone, timedelta

def message(record):
    if record['eventName']!='INSERT': return
    image=record['dynamodb'].get('NewImage',{})
    table=record['eventSourceARN'].split('/')[1]
    def field(k): return image.get(k,{}).get('S','')
    if table=='GroBot_PestAlerts':
        if field('status')!='PEST_DETECTED' or field('detection_mode')!='ML' or not image.get('pest_alert',{}).get('BOOL'): return
        shop=field('shop_id')
        if not re.fullmatch('SHOP-00[1-8]',shop) or field('event_key')!='confirmed#'+field('event_id'): return
        pest=field('pest_type').capitalize()
        when=field('observed_at')
        if when:
            when=datetime.fromisoformat(when.replace('Z','+00:00')).astimezone(timezone(timedelta(hours=5,minutes=30))).strftime('%d %b %Y, %I:%M %p IST')
        return ('PEST',f'GroBot | {shop} | {pest} detected',f"{pest} detected at {field('location')} in {shop}.\n{when}\nSighting {field('event_id')}\nReview the photo in Sighting History.")
    if table=='GroBotDashboardV1' and field('pk')=='fault_tickets' and field('rev')!='import':
        ticket=json.loads(field('doc'))
        if ticket.get('origin')!='shopkeeper' or ticket.get('status')!='Open': return
        shop=ticket['shop_id']
        if not re.fullmatch('SHOP-00[1-8]',shop): return
        return ('TECH',f'GroBot | {shop} | New repair request',
            f"{shop} • {ticket['device_id']} • {ticket['severity']} priority\n{ticket['title'][:160]}\n{ticket['description'][:600]}\nTicket {ticket['ticket_id']}\nOpen the technician queue to inspect and resolve it.")

def handler(event,context):
    import boto3
    sns=boto3.client('sns')
    for record in event['Records']:
        msg=message(record)
        if not msg: continue
        topic,subject,body=msg
        sns.publish(TopicArn=os.environ[topic],Subject=subject[:99],Message=body+'\nhttps://grobot-kappa.vercel.app/')
