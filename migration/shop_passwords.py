"""Owner-run batch reset for the existing GroBot shopkeepers in Sydney."""
import argparse, copy, getpass, json, re, sys, time, uuid
from urllib import request, error
import boto3
from botocore.exceptions import ClientError

REGION = 'ap-southeast-2'
TABLE = 'GroBotDashboardV1'
SITE = 'https://grobot-kappa.vercel.app'
SHOPS = {'shop'+str(n): 'SHOP-00'+str(n) for n in range(1, 9)}

def need(ok, message):
    if not ok:
        raise RuntimeError(message)

class NoRedirect(request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None

def api(path, token=None, body=None):
    headers = {'Content-Type':'application/json'}
    if token:
        headers['Authorization'] = 'Bearer ' + token
    data = json.dumps(body).encode() if body is not None else None
    req = request.Request(SITE + path, data=data, headers=headers)
    with request.build_opener(NoRedirect).open(req, timeout=35) as res:
        if path.endswith('/signin'):
            need(res.headers.get('x-grobot-store') == 'aws', 'Wrong storage backend')
        return json.load(res)

def check_site():
    try:
        api('/db-api/auth/me')
    except error.HTTPError as e:
        if e.code == 401 and (e.headers.get('x-grobot-store') == 'aws' or json.load(e).get('store') == 'aws'):
            return
    raise RuntimeError('Expected the AWS dashboard')

def verify(name, password):
    shop = SHOPS[name]
    session = api('/db-api/auth/signin', body=dict(identifier=name, password=password,
                  role='shopkeeper', shop_id=shop))
    token = session.get('token')
    need(token, 'Missing session')
    try:
        user = session['user']
        need(user['role']=='shopkeeper' and user['shop_id']==shop, 'Wrong shop')
        state = api('/db-api/state?shop_id='+shop, token)
        need(state.get('connected') and len(state['shops'])==1 and all(
            r['shop_id']==shop for key in ('shops','reviews','tickets') for r in state[key]), 'State mismatch')
        items = api('/cloud-api/events?shop_id='+shop+'&limit=1', token)['items']
        need(isinstance(items,list) and all(x['shop_id']==shop for x in items), 'Events mismatch')
    finally:
        api('/db-api/auth/logout', token, {})

def describe(c,pid):
    return c.describe_user_pool(UserPoolId=pid)['UserPool']

def settings(c,pool):
    # UpdateUserPool replaces omitted settings with defaults. Round-trip the
    # writable configuration, using the current API names for legacy aliases.
    allowed = c.meta.service_model.operation_model('UpdateUserPool').input_shape.members
    out = {k:copy.deepcopy(v) for k,v in pool.items() if k in allowed}
    out['UserPoolId'] = pool['Id']
    if 'PoolName' in allowed:
        out['PoolName'] = pool['Name']
    if 'TemporaryPasswordValidityDays' in out['Policies']['PasswordPolicy']:
        out['AdminCreateUserConfig'].pop('UnusedAccountValidityDays',None)
    if out.get('VerificationMessageTemplate'):
        for k in ('SmsVerificationMessage','EmailVerificationMessage','EmailVerificationSubject'):
            if k in out and out['VerificationMessageTemplate'].get(k.replace('Verification','')) == out[k]:
                del out[k]
    return out

def set_policy(c, original, length):
    cfg = copy.deepcopy(original)
    cfg['Policies']['PasswordPolicy']['MinimumLength'] = length
    c.update_user_pool(**cfg)
    for _ in range(15):
        live = describe(c, cfg['UserPoolId'])
        if live['Policies']['PasswordPolicy']['MinimumLength'] == length:
            print('Verified pool minimum', length)
            return
        time.sleep(1)
    raise RuntimeError('Could not verify minimum length')

def read_shop(dd, name):
    key = {'pk':{'S':'users'}, 'sk':{'S':name}}
    item = dd.get_item(TableName=TABLE,Key=key,ConsistentRead=True)['Item']
    doc = json.loads(item['doc']['S'])
    need(doc['username']==name and doc['shop_id']==SHOPS[name] and doc['role']=='shopkeeper'
         and doc.get('is_active') and not doc.get('demo_only'), 'Unexpected account '+name)
    return key, item['rev'], doc

def renew_session(dd, name):
    # Only after an administrator resets this account. Revoke old dashboard
    # sessions and clear failed attempts using the dashboard's revision check.
    for _ in range(3):
        key, rev, doc = read_shop(dd, name)
        doc.update(failed_attempts=0,lock_until=None,session_version=int(doc.get('session_version') or 0)+1)
        try:
            dd.update_item(TableName=TABLE, Key=key, UpdateExpression='SET #d=:d, #r=:r',
                ConditionExpression='#r=:old',ExpressionAttributeNames={'#d':'doc','#r':'rev'},
                ExpressionAttributeValues={':d':{'S':json.dumps(doc)},':r':{'S':str(uuid.uuid4())},':old':rev})
            return
        except dd.exceptions.ConditionalCheckFailedException:
            continue
    raise RuntimeError('Concurrent account edits')

def reason(exc):
    if isinstance(exc,ClientError): return exc.response['Error']['Code']
    if isinstance(exc,error.HTTPError): return 'HTTP '+str(exc.code)
    if isinstance(exc,RuntimeError): return str(exc)
    return type(exc).__name__

def reset(c,dd,pool,passwords):
    cfg = settings(c,pool)
    old = cfg['Policies']['PasswordPolicy']['MinimumLength']
    target = min(old,min(map(len,passwords.values())))
    changed = []
    try:
        if target < old:
            set_policy(c,cfg,target)
        for name,pw in passwords.items():
            try:
                c.admin_set_user_password(UserPoolId=pool['Id'],Username=name,Password=pw,Permanent=True)
                changed.append(name)
                print(name,'password set')
            except Exception as e:
                print(name,'RESET FAILED',reason(e))
    finally:
        if target < old:
            try:
                set_policy(c,cfg,old)
            except Exception:
                print('WARNING: Check pool policy and restore minimum',old,'in Cognito.')
                raise
    passed = 0
    for name in changed:
        try:
            renew_session(dd,name)
            verify(name,passwords[name])
            print('PASS',name,'AWS sign-in, shop state, events and logout')
            passed += 1
        except Exception as e:
            print(name,'password set, verification failed:',reason(e))
    print('Passwords set',str(len(changed))+'/8 | Live dashboard verified',str(passed)+'/8')
    return passed

def main():
    p=argparse.ArgumentParser()
    p.add_argument('--account',required=True)
    p.add_argument('--pool',required=True)
    p.add_argument('--apply',action='store_true')
    args=p.parse_args()
    def client(service): return boto3.client(service,region_name=REGION)
    need(client('sts').get_caller_identity()['Account']==args.account,'Wrong account')
    c,dd=client('cognito-idp'),client('dynamodb')
    pool=describe(c,args.pool)
    need(pool['Name']=='GroBotStoresV1' and pool['UserPoolTags'].get('Application')==TABLE and
         pool['AdminCreateUserConfig']['AllowAdminCreateUserOnly'] and pool['MfaConfiguration']=='OFF',
         'Unexpected pool configuration')
    policy=pool['Policies']['PasswordPolicy']
    need(not policy['RequireUppercase'] and not policy['RequireSymbols'] and
         policy['MinimumLength'] in (10,12), 'Unexpected password policy')
    check_site()
    for name in SHOPS:
        u=c.admin_get_user(UserPoolId=args.pool,Username=name)
        need(u['Enabled'] and u['Username']==name and u['UserStatus']=='CONFIRMED','Check '+name)
        read_shop(dd,name)
    print('Verified eight active shopkeepers')
    for topic in ('PEST','TECH'):
        try:
            arn='arn:aws:sns:'+REGION+':'+args.account+':GroBotEmailV1-'+topic
            subs=client('sns').list_subscriptions_by_topic(TopicArn=arn)['Subscriptions']
            active=any(s['Protocol']=='email' and s['SubscriptionArn'].startswith(arn+':') for s in subs)
            print(topic,'email subscription confirmed' if active else 'check SNS subscription confirmation')
        except Exception as e:
            print(topic,'SNS status unavailable',reason(e))
    if not args.apply: return
    pattern=getpass.getpass('Private password template with # for shop number (hidden): ')
    need(pattern.count('#')==1 and re.fullmatch('[!-~]{10,99}',pattern) and re.search('[a-z]',pattern),
         'Expected one # and 10-99 printable characters including a lowercase letter')
    passwords={n:pattern.replace('#',n[-1]) for n in SHOPS}
    need(reset(c,dd,pool,passwords)==8,'Some accounts need attention. See individual results above.')

if __name__=='__main__':
    try: main()
    except Exception as exc:
        sys.exit('Stopped: '+reason(exc))
