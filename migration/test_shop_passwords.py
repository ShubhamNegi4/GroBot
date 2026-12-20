import copy, json, unittest, contextlib, io
from unittest.mock import patch, Mock
import boto3
from botocore.validate import validate_parameters
import shop_passwords as s

class Rotation(unittest.TestCase):
    def setUp(self):
        self.c = Mock()
        self.c.meta.service_model = boto3.Session()._session.get_service_model('cognito-idp')
        self.pool = dict(Id='ap-southeast-2_example',Name='GroBotStoresV1',Arn='fixture',
            Policies={'PasswordPolicy':{'MinimumLength':12,'TemporaryPasswordValidityDays':7,
                                        'RequireUppercase':False,'RequireSymbols':False}},
            MfaConfiguration='OFF',AdminCreateUserConfig={'AllowAdminCreateUserOnly':True},
            UserPoolTags={'Application':s.TABLE},AccountRecoverySetting={
                'RecoveryMechanisms':[{'Name':'admin_only','Priority':1}]},
            UserPoolTier='LITE',DeletionProtection='INACTIVE')
        self.saved = copy.deepcopy(self.pool)
        self.lengths=[]
        def update(**kw):
            validate_parameters(kw,self.c.meta.service_model.operation_model('UpdateUserPool').input_shape)
            self.assertEqual(kw['AccountRecoverySetting'],self.pool['AccountRecoverySetting'])
            self.assertEqual(kw['UserPoolTags'],self.pool['UserPoolTags'])
            self.pool['Policies']=copy.deepcopy(kw['Policies'])
            self.lengths.append(kw['Policies']['PasswordPolicy']['MinimumLength'])
        self.c.update_user_pool.side_effect=update
        self.c.describe_user_pool.return_value={'UserPool':self.pool}
        self.dd=Mock()
        def read(**kw):
            name=kw['Key']['sk']['S']
            doc=dict(username=name,role='shopkeeper',is_active=True,shop_id=s.SHOPS[name],
                     failed_attempts=5,session_version=3,lock_until='future')
            return {'Item':{'doc':{'S':json.dumps(doc)},'rev':{'S':'prev'}}}
        self.dd.get_item.side_effect=read
        self.creds={n:'fixture-0'+n[-1] for n in s.SHOPS}
    def exercise(self,expected):
        with patch.object(s,'verify') as verify,contextlib.redirect_stdout(io.StringIO()):
            count=s.reset(self.c,self.dd,self.pool,self.creds)
        self.assertEqual(count,expected)
        self.assertEqual(verify.call_count,expected)
        self.assertEqual(self.lengths,[10,12])
        self.assertEqual(self.saved,self.pool)
        self.assertEqual([call.kwargs['Username'] for call in self.c.admin_set_user_password.call_args_list],list(s.SHOPS))
        self.assertEqual(self.dd.update_item.call_count,expected)
        for call in self.dd.update_item.call_args_list:
            data=json.loads(call.kwargs['ExpressionAttributeValues'][':d']['S'])
            self.assertEqual(data['session_version'],4)
            self.assertIsNone(data['lock_until'])
            self.assertIn(data['username'],s.SHOPS)
    def test_all(self):
        self.exercise(8)
    def test_failure(self):
        self.c.admin_set_user_password.side_effect=[None,RuntimeError('failure')]+[None]*6
        self.exercise(7)
    def test_wrong_store(self):
        with patch.object(s,'api',side_effect=[dict(token='test',user={'shop_id':'SHOP-002','role':'shopkeeper'}),{}]) as api:
            with self.assertRaises(RuntimeError): s.verify('shop1','fixture')
            self.assertEqual(api.call_args.args[0],'/db-api/auth/logout')

if __name__=='__main__': unittest.main()
