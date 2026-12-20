import argparse,boto3,json,io,zipfile,time,re,sys,urllib.request,urllib.error,getpass
from pathlib import Path
from botocore.exceptions import ClientError
R='ap-southeast-2'
DB='GroBotDashboardV1'
FN='GroBotEmailV1'
ROLE=FN+'Role'
TAG={'Key':'Application','Value':FN}
def client(n): return boto3.client(n,region_name=R)
def need(cond,msg):
    if not cond: raise RuntimeError(msg)
def wait(test):
    for _ in range(60):
        if test(): return
        time.sleep(3)
    raise RuntimeError('AWS still preparing resources. Rerun setup after checking the console.')
def stream(dd,name):
    def info():return dd.describe_table(TableName=name)['Table']
    t=info()
    if not t.get('StreamSpecification',{}).get('StreamEnabled'):
        dd.update_table(TableName=name,StreamSpecification={'StreamEnabled':True,'StreamViewType':'NEW_IMAGE'})
        wait(lambda:info()['TableStatus']=='ACTIVE' and info().get('LatestStreamArn'))
    return info()['LatestStreamArn']
def technician(c,dd,password):
    key={'pk':{'S':'users'},'sk':{'S':'technician'}}
    existing=dd.get_item(TableName=DB,Key=key,ConsistentRead=True).get('Item')
    if existing:
        doc=json.loads(existing['doc']['S'])
        need(doc['role']=='technician' and doc['user_id']=='TECH-GROBOT-01','Different technician account exists')
    args={'Username':'technician','UserPoolId':POOL}
    try: u=c.admin_get_user(**args)
    except c.exceptions.UserNotFoundException:
        import secrets
        u=c.admin_create_user(**args,MessageAction='SUPPRESS',TemporaryPassword=secrets.token_urlsafe(24)+'Ab1!')['User']
    if u['UserStatus']=='FORCE_CHANGE_PASSWORD':
        c.admin_set_user_password(**args,Password=password,Permanent=True)
    result=c.admin_initiate_auth(UserPoolId=POOL,ClientId=APP,AuthFlow='ADMIN_USER_PASSWORD_AUTH',AuthParameters={'USERNAME':'technician','PASSWORD':password})
    need('AuthenticationResult' in result,'Technician sign-in failed')
    if not existing:
        doc=dict(username='technician',role='technician',user_id='TECH-GROBOT-01',name='GroBot Technician',session_version=1,is_active=True,shop_id=None)
        dd.put_item(TableName=DB,Item={**key,'rev':{'S':'tech-v1'},'doc':{'S':json.dumps(doc)}},ConditionExpression='attribute_not_exists(pk)')
    print('Technician verified')
def deploy(streams,topics):
    iam=client('iam')
    f=client('lambda')
    trust={'Version':'2012-10-17','Statement':[dict(Effect='Allow',Principal={'Service':'lambda.amazonaws.com'},Action='sts:AssumeRole')]}
    try:
        role=iam.get_role(RoleName=ROLE)['Role']
        need(TAG in role.get('Tags',[]) and role['AssumeRolePolicyDocument']==trust,'Unexpected role')
    except iam.exceptions.NoSuchEntityException:
        role=iam.create_role(RoleName=ROLE,AssumeRolePolicyDocument=json.dumps(trust),Tags=[TAG])['Role']
    policy={'Version':'2012-10-17','Statement':[
        dict(Effect='Allow',Action=['dynamodb:DescribeStream','dynamodb:GetRecords','dynamodb:GetShardIterator'],Resource=streams),
        dict(Effect='Allow',Action='dynamodb:ListStreams',Resource='*'),
        dict(Effect='Allow',Action='sns:Publish',Resource=list(topics.values()))]}
    iam.put_role_policy(RoleName=ROLE,PolicyName=FN,PolicyDocument=json.dumps(policy))
    buf=io.BytesIO()
    with zipfile.ZipFile(buf,'w') as z:z.write(Path(__file__).with_name('notify.py'),'notify.py')
    config=dict(FunctionName=FN,Role=role['Arn'],Runtime='python3.13',Handler='notify.handler',Timeout=15,MemorySize=128,Environment={'Variables':topics})
    try:
        fn=f.get_function(FunctionName=FN)
        need(fn.get('Tags',{}).get('Application')==FN,'Function name conflict')
        f.update_function_configuration(**config)
        f.get_waiter('function_updated_v2').wait(FunctionName=FN)
        f.update_function_code(FunctionName=FN,ZipFile=buf.getvalue())
        f.get_waiter('function_updated_v2').wait(FunctionName=FN)
    except f.exceptions.ResourceNotFoundException:
        time.sleep(12)
        f.create_function(**config,Code={'ZipFile':buf.getvalue()},Tags={'Application':FN})
        f.get_waiter('function_active_v2').wait(FunctionName=FN)
    for arn in streams:
        pattern={'eventName':['INSERT']}
        if '/'+DB+'/' in arn:pattern['dynamodb']={'Keys':{'pk':{'S':['fault_tickets']}}}
        else:pattern['dynamodb']={'NewImage':{'detection_mode':{'S':['ML']},'status':{'S':['PEST_DETECTED']}}}
        mappings=f.list_event_source_mappings(FunctionName=FN,EventSourceArn=arn)['EventSourceMappings']
        mapping=mappings[0] if mappings else f.create_event_source_mapping(FunctionName=FN,EventSourceArn=arn,
            StartingPosition='LATEST',BatchSize=1,MaximumRetryAttempts=3,MaximumRecordAgeInSeconds=3600,
            FilterCriteria={'Filters':[{'Pattern':json.dumps(pattern)}]})
        wait(lambda: f.get_event_source_mapping(UUID=mapping['UUID'])['State']=='Enabled')
        print('Enabled',arn.split('/')[1])
def main():
    global POOL,APP
    p=argparse.ArgumentParser()
    p.add_argument('--account',required=True)
    p.add_argument('--apply',action='store_true')
    args=p.parse_args()
    need(client('sts').get_caller_identity()['Account']==args.account,'Wrong AWS account')
    try: urllib.request.urlopen('https://grobot-kappa.vercel.app/db-api/auth/me',timeout=15)
    except urllib.error.HTTPError as e:
        need(e.code==401 and (e.headers.get('x-grobot-store')=='aws' or json.load(e).get('store')=='aws'),'Activate AWS on Vercel first.')
    else: raise RuntimeError('Unexpected session endpoint')
    dd=client('dynamodb')
    tables=['GroBot_PestAlerts',DB]
    for name in tables:
        t=dd.describe_table(TableName=name)['Table']
        spec=t.get('StreamSpecification',{})
        need(t['TableStatus']=='ACTIVE' and (not spec.get('StreamEnabled') or spec['StreamViewType'] in ('NEW_IMAGE','NEW_AND_OLD_IMAGES')),'Check existing stream on '+name)
    c=client('cognito-idp')
    pools=[i['Id'] for page in c.get_paginator('list_user_pools').paginate(PaginationConfig={'PageSize':60}) for i in page['UserPools'] if i['Name']=='GroBotStoresV1']
    need(len(pools)==1,'Expected one GroBotStoresV1 pool')
    POOL=pools[0]
    apps=[a['ClientId'] for a in c.list_user_pool_clients(UserPoolId=POOL,MaxResults=60)['UserPoolClients'] if a['ClientName']=='GroBotServer']
    need(len(apps)==1,'Expected GroBotServer')
    APP=apps[0]
    print('AWS dashboard, tables and Cognito verified')
    if not args.apply:return
    emails={'PEST':input('Owner Gmail for ML alerts across all 8 shops: ').strip(),'TECH':input('Technician Gmail for repair alerts: ').strip()}
    need(all(re.fullmatch(r'[^ @,]+@gmail\.com',v,re.I) for v in emails.values()),'Check Gmail addresses')
    pw=getpass.getpass('Choose technician password (existing password on rerun, 12+ characters): ')
    need(len(pw)>=12 and pw==getpass.getpass('Repeat password: '),'Check technician password')
    technician(c,dd,pw)
    sns=client('sns')
    topics={}
    for key,email in emails.items():
        arn=sns.create_topic(Name=FN+'-'+key)['TopicArn']
        subs=[s for page in sns.get_paginator('list_subscriptions_by_topic').paginate(TopicArn=arn) for s in page['Subscriptions']]
        need(all(s['Protocol']=='email' and s['Endpoint']==email for s in subs),'Unexpected subscriber on '+key)
        if not subs:sns.subscribe(TopicArn=arn,Protocol='email',Endpoint=email)
        topics[key]=arn
    print('Confirm each SNS subscription in Gmail. No historical replay.')
    deploy([stream(dd,n) for n in tables],topics)
    print('Ready for new captures and tickets after both email subscriptions are confirmed.')
if __name__=='__main__':
    try:main()
    except ClientError as e:sys.exit(e.operation_name+' '+e.response['Error']['Code']+' '+e.response['Error']['Message'])
