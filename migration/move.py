"""Run from AWS CloudShell. No writes to Atlas or existing GroBot alert tables."""
import argparse, getpass, hashlib, hmac, json, secrets, sys, time
from urllib.parse import quote
import boto3
from botocore.exceptions import ClientError
from botocore.config import Config
from pymongo import MongoClient
from bson import json_util

REGION='ap-southeast-2'
TEAM='shubhamnegi4s-projects'
PROJECT='grobot'
TABLE='GroBotDashboardV1'
POOL='GroBotStoresV1'
ROLE='GroBotDashboardVercelV1'
HOST='grobot.njxwpmh.mongodb.net'
KEYS=dict(users='username',shops='shop_id',event_reviews='event_id',fault_tickets='ticket_id',
          pest_events='event_id',auth_audit_logs='audit_id',revoked_tokens='jti',fault_email_logs='ticket_id')
TAG='GroBotDashboardV1'
SLOTS=5

def need(ok,msg):
    if not ok: raise RuntimeError(msg)

def client(service):
    return boto3.client(service,region_name=REGION,config=Config(retries={'mode':'standard','max_attempts':8}))

def compact(o):
    return json.dumps(o,sort_keys=True,separators=(',',':'),allow_nan=False)

def snapshot(db):
    names=set(db.list_collection_names())
    need(not names-set(KEYS),'Unexpected collections. Review before migrating.')
    data={}
    for name in sorted(names):
        for row in db[name].find({}):
            oid=str(row.pop('_id'))
            if name=='auth_audit_logs': row['audit_id']=oid
            key=row.get(KEYS[name])
            need(isinstance(key,str) and 0<len(key.encode())<=1024,'Invalid key in '+name)
            need((name,key) not in data,'Duplicate key in '+name)
            data[name,key]=json.loads(json_util.dumps(row))
    expected={'shop'+str(i):'SHOP-00'+str(i) for i in range(1,9)}
    need({k:v.get('shop_id') for (n,k),v in data.items() if n=='users'}==expected,
         'Expected exactly the 8 original shop accounts. Additional accounts require separate migration.')
    need({k for n,k in data if n=='shops'}==set(expected.values()),'Shop directory mismatch')
    for name,key in data:
        row=data[name,key]
        if name=='users':
            need(row['role']=='shopkeeper' and row.get('is_active') and not row.get('demo_only'),'Unexpected account state')
        need(len(compact(row).encode())<370000,'Record too large in '+name)
    need(sum(len(compact(row).encode()) for row in data.values())<10000000,'Demo size limit exceeded')
    return data

def passwords(data):
    need(sys.stdin.isatty(),'Use an interactive CloudShell terminal')
    rows=json.loads(getpass.getpass('Paste compact shop credentials JSON from your Mac (hidden): '))
    creds={r['username']:r['password'] for r in rows}
    need(len(rows)==len(creds)==8,'Expected eight distinct logins')
    for name,pw in creds.items():
        user=data['users',name]
        salt,expected=user['password_hash'].split(':')
        actual=hashlib.scrypt(pw.encode(),salt=salt.encode(),n=16384,r=8,p=1,dklen=64).hex()
        need(hmac.compare_digest(actual,expected) and len(pw)>=12,'Credentials do not match Atlas')
    return creds

def capacity(dd):
    r=w=size=0
    existing=False
    for page in dd.get_paginator('list_tables').paginate():
        for name in page['TableNames']:
            table=dd.describe_table(TableName=name)['Table']
            size+=table.get('TableSizeBytes',0)
            for obj in [table]+table.get('GlobalSecondaryIndexes',[]):
                t=obj.get('ProvisionedThroughput',{})
                r+=t.get('ReadCapacityUnits',0)
                w+=t.get('WriteCapacityUnits',0)
            if name==TABLE:
                existing=True
                tags=dd.list_tags_of_resource(ResourceArn=table['TableArn'])['Tags']
                need({'Key':'Application','Value':TAG} in tags,'Existing table is not managed by this script')
                need(table['ProvisionedThroughput']['ReadCapacityUnits']==SLOTS and
                     table['ProvisionedThroughput']['WriteCapacityUnits']==SLOTS,'Unexpected table capacity')
    extra=0 if existing else SLOTS
    print('Sydney provisioned totals after migration:',r+extra,'RCU',w+extra,'WCU')
    need(max(r,w)+extra<=25 and size<24000000000,'Insufficient Sydney free allowance. Stopping.')
    return existing

def prepare_table(dd,existing):
    if not existing:
        dd.create_table(TableName=TABLE,AttributeDefinitions=[dict(AttributeName=k,AttributeType='S') for k in ('pk','sk')],
            KeySchema=[dict(AttributeName='pk',KeyType='HASH'),dict(AttributeName='sk',KeyType='RANGE')],
            BillingMode='PROVISIONED',ProvisionedThroughput=dict(ReadCapacityUnits=SLOTS,WriteCapacityUnits=SLOTS),
            Tags=[dict(Key='Application',Value=TAG)])
    dd.get_waiter('table_exists').wait(TableName=TABLE,WaiterConfig={'Delay':3,'MaxAttempts':60})
    return dd.describe_table(TableName=TABLE)['Table']['TableArn']

def read_back(dd):
    out={}
    for page in dd.get_paginator('scan').paginate(TableName=TABLE,ConsistentRead=True,Limit=10):
        for item in page['Items']:
            need(item['rev']['S']=='import','Destination contains live edits. No overwrites permitted.')
            out[item['pk']['S'],item['sk']['S']]=item['doc']['S']
    return out

def copy_rows(dd,data):
    target={}
    for key,row in data.items():
        clean=row.copy()
        if key[0]=='users': clean.pop('password_hash')
        target[key]=compact(clean)
    prev=read_back(dd)
    need(all(target.get(k)==v for k,v in prev.items()),'Destination differs from source. Review before proceeding.')
    for (name,key),value in target.items():
        if (name,key) in prev: continue
        dd.put_item(TableName=TABLE,Item={'pk':{'S':name},'sk':{'S':key},'doc':{'S':value},'rev':{'S':'import'}},
                    ConditionExpression='attribute_not_exists(pk)')
        time.sleep(0.22)
    need(read_back(dd)==target,'Record comparison failed')
    print(len(target),'DynamoDB records verified, no password hashes stored')

def create_pool(c):
    pools=[p for page in c.get_paginator('list_user_pools').paginate(PaginationConfig={'PageSize':60})
           for p in page['UserPools'] if p['Name']==POOL]
    need(len(pools)<=1,'Duplicate user pool')
    if pools:
        pool=c.describe_user_pool(UserPoolId=pools[0]['Id'])['UserPool']
    else:
        pool=c.create_user_pool(PoolName=POOL,UserPoolTier='LITE',UserPoolTags={'Application':TAG},
            AdminCreateUserConfig={'AllowAdminCreateUserOnly':True},MfaConfiguration='OFF',
            AccountRecoverySetting={'RecoveryMechanisms':[{'Priority':1,'Name':'admin_only'}]},
            Policies={'PasswordPolicy':dict(MinimumLength=12,RequireUppercase=False,RequireLowercase=False,
                      RequireNumbers=False,RequireSymbols=False)})['UserPool']
    need(pool.get('UserPoolTags',{}).get('Application')==TAG and pool.get('UserPoolTier')=='LITE'
         and pool['AdminCreateUserConfig']['AllowAdminCreateUserOnly'],'Unexpected Cognito pool')
    pid=pool['Id']
    apps=c.list_user_pool_clients(UserPoolId=pid,MaxResults=60)['UserPoolClients']
    need(len(apps)<=1 and all(a['ClientName']=='GroBotServer' for a in apps),'Unexpected app client')
    app=apps[0] if apps else c.create_user_pool_client(UserPoolId=pid,ClientName='GroBotServer',
        ExplicitAuthFlows=['ALLOW_ADMIN_USER_PASSWORD_AUTH'],PreventUserExistenceErrors='ENABLED',
        GenerateSecret=False,AccessTokenValidity=1,RefreshTokenValidity=1)['UserPoolClient']
    return pid,app['ClientId'],pool['Arn']

def migrate_logins(c,pid,app,creds):
    for name,pw in sorted(creds.items()):
        try: user=c.admin_get_user(UserPoolId=pid,Username=name)
        except c.exceptions.UserNotFoundException:
            user=c.admin_create_user(UserPoolId=pid,Username=name,MessageAction='SUPPRESS',
                                    TemporaryPassword=secrets.token_urlsafe(24))['User']
        if user['UserStatus']=='FORCE_CHANGE_PASSWORD':
            c.admin_set_user_password(UserPoolId=pid,Username=name,Password=pw,Permanent=True)
        reply=c.admin_initiate_auth(UserPoolId=pid,ClientId=app,AuthFlow='ADMIN_USER_PASSWORD_AUTH',
                                   AuthParameters={'USERNAME':name,'PASSWORD':pw})
        need(reply.get('AuthenticationResult',{}).get('AccessToken'),'Cognito login failed')
        print('Verified Cognito',name)

def federation(iam,account,table_arn,pool_arn):
    issuer='oidc.vercel.com/'+TEAM
    aud='https://vercel.com/'+TEAM
    provider='arn:aws:iam::'+account+':oidc-provider/'+issuer
    try:
        info=iam.get_open_id_connect_provider(OpenIDConnectProviderArn=provider)
        need(aud in info['ClientIDList'],'Existing OIDC provider is missing the team audience')
    except iam.exceptions.NoSuchEntityException:
        iam.create_open_id_connect_provider(Url='https://'+issuer,ClientIDList=[aud],Tags=[dict(Key='Application',Value=TAG)])
    trust={'Version':'2012-10-17','Statement':[{'Effect':'Allow','Principal':{'Federated':provider},
        'Action':'sts:AssumeRoleWithWebIdentity','Condition':{'StringEquals':{issuer+':aud':aud,
        issuer+':sub':f'owner:{TEAM}:project:{PROJECT}:environment:production'}}}]}
    policy={'Version':'2012-10-17','Statement':[
        {'Effect':'Allow','Action':['dynamodb:GetItem','dynamodb:Query','dynamodb:PutItem'],'Resource':table_arn},
        {'Effect':'Allow','Action':['cognito-idp:AdminInitiateAuth'],'Resource':pool_arn}]}
    try:
        role=iam.get_role(RoleName=ROLE)['Role']
        need({'Key':'Application','Value':TAG} in role.get('Tags',[]) and role['AssumeRolePolicyDocument']==trust,
             'Role already exists with a different trust policy')
        need(not iam.list_attached_role_policies(RoleName=ROLE)['AttachedPolicies'],'Unexpected attached policies')
        need(set(iam.list_role_policies(RoleName=ROLE)['PolicyNames'])<={'GroBotData'},'Unexpected role policy')
    except iam.exceptions.NoSuchEntityException:
        role=iam.create_role(RoleName=ROLE,AssumeRolePolicyDocument=compact(trust),Tags=[dict(Key='Application',Value=TAG)])['Role']
    iam.put_role_policy(RoleName=ROLE,PolicyName='GroBotData',PolicyDocument=compact(policy))
    return role['Arn']

def main():
    p=argparse.ArgumentParser()
    p.add_argument('--account',required=True)
    p.add_argument('--apply',action='store_true')
    args=p.parse_args()
    account=client('sts').get_caller_identity()['Account']
    need(args.account==account,'Wrong AWS account')
    dd=client('dynamodb')
    existing=capacity(dd)
    pw=getpass.getpass('Atlas grobot_app password (hidden): ')
    with MongoClient('mongodb+srv://grobot_app:'+quote(pw,safe='')+'@'+HOST+'/?retryWrites=true&w=majority',
                     serverSelectionTimeoutMS=12000) as mongo:
        db=mongo['grobot_db']
        data=snapshot(db)
        print('Source records:',{n:sum(k[0]==n for k in data) for n in KEYS})
        if not args.apply:
            print('Read only. Check account-wide Free Tier usage before applying.')
            return
        creds=passwords(data)
        arn=prepare_table(dd,existing)
        copy_rows(dd,data)
        c=client('cognito-idp')
        pid,app,pool_arn=create_pool(c)
        migrate_logins(c,pid,app,creds)
        role=federation(client('iam'),account,arn,pool_arn)
        need(data==snapshot(db),'Atlas changed while copying. Do not switch.')
        print('VERIFIED. Copy this configuration to the Mac activation prompt:')
        print(compact(dict(role=role,pool=pid,client=app,table=TABLE)))

if __name__=='__main__':
    try: main()
    except ClientError as e:
        print('Stopped:',e.operation_name,e.response['Error']['Code'],file=sys.stderr)
        sys.exit(1)
    except RuntimeError as e: sys.exit(str(e))
    except Exception as e: sys.exit('Stopped: '+type(e).__name__+'. Check Atlas access and inputs. No switch made.')
