import move as m
from moto import mock_aws
from unittest.mock import patch
import hashlib, json, secrets

with mock_aws(),patch.object(m.time,'sleep',lambda n:None):
    d=m.client('dynamodb')
    arn=m.prepare_table(d,m.capacity(d))
    creds={f'shop{i}':secrets.token_urlsafe(24) for i in range(1,9)}
    data={}
    for i,(user,pw) in enumerate(creds.items(),1):
        shop='SHOP-00'+str(i)
        digest=hashlib.scrypt(pw.encode(),salt=b'fixture',n=16384,r=8,p=1,dklen=64).hex()
        data['users',user]={'username':user,'password_hash':'fixture:'+digest,'shop_id':shop,'role':'shopkeeper','is_active':True}
        data['shops',shop]={'shop_id':shop}
    data['event_reviews','SHOP-001-F999']={'event_id':'SHOP-001-F999','shop_id':'SHOP-001','review_status':'Checked'}
    data['fault_tickets','t1']={'ticket_id':'t1','shop_id':'SHOP-002'}
    raw=json.dumps([dict(username=k,password=v) for k,v in creds.items()])
    with patch.object(m.sys.stdin,'isatty',return_value=True),patch.object(m.getpass,'getpass',return_value=raw):
        assert m.passwords(data)==creds
    m.copy_rows(d,data)
    m.copy_rows(d,data)
    assert all('password_hash' not in v for v in m.read_back(d).values())
    c=m.client('cognito-idp')
    pid,app,pool=m.create_pool(c)
    m.migrate_logins(c,pid,app,creds)
    assert m.create_pool(c)[:2]==(pid,app)
    iam=m.client('iam')
    for i in range(2): m.federation(iam,'123456789012',arn,pool)
    print('PASS staged import, retries, eight logins and role')
