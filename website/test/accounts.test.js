import test from 'node:test';import assert from 'node:assert/strict';
import {accountService,contact} from '../server/accounts.js';
import {issueSession} from '../worker/index.js';
function fixture(){
 const values=new Map(),users=new Map(),contacts=new Map(),counts=new Map();let delivered;
 const env={ACCOUNT_SECRET:'account-secret',SESSION_SECRET:'session-secret',ADMIN_PASSWORD_HASH:'admin-hash',REDIS_REST_URL:'https://redis.example',REDIS_REST_TOKEN:'test'};
 const fake=async(url,options)=>{const [cmd,...a]=JSON.parse(options.body);let result=null;
 if(cmd==='GET')result=values.get(a[0])??null;
 else if(cmd==='SET'){values.set(a[0],a[1]);result='OK';}
 else if(cmd==='GETDEL'){result=values.get(a[0])??null;values.delete(a[0]);}
 else if(cmd==='DEL')result=Number(values.delete(a[0]));
 else if(cmd==='HGET')result=users.get(a[1])??null;
 else if(cmd==='HSCAN')result=['0',[...users].flat()];
 else if(cmd==='EVAL'){
 const [script,n,...args]=a;const keys=args.slice(0,n),argv=args.slice(n);
 if(script.includes("'INCR'")){result=(counts.get(keys[0])||0)+1;counts.set(keys[0],result);}
 else if(script.includes('c.digest')){const raw=values.get(keys[0]);result=Number(Boolean(raw&&JSON.parse(raw).digest===argv[0]));if(result)values.delete(keys[0]);}
 else if(script.includes('u.policy')){const raw=users.get(argv[0]);result=raw?1:0;if(raw){const u=JSON.parse(raw);u.policy=JSON.parse(argv[1]);users.set(argv[0],JSON.stringify(u));}}
 else if(script.includes('u.status')){const raw=users.get(argv[0]);result=raw?1:0;if(raw){const u=JSON.parse(raw);u.status=argv[1];users.set(argv[0],JSON.stringify(u));}}
 else{result=contacts.get(argv[0]);if(!result){result=argv[1];contacts.set(argv[0],result);users.set(result,argv[2]);}}
 }else throw Error('Unexpected Redis command '+cmd);
 return Response.json({result});};
 const service=accountService(env,fake,async(_,to,code)=>{delivered={to,code};});
 const call=(path,body,cookie,origin='https://portal.example')=>service.route(new Request('https://portal.example'+path,{method:body?'POST':'GET',headers:{Origin:origin,...(cookie?{cookie}:{})},...(body?{body:JSON.stringify(body)}:{})}));
 return{env,values,users,service,call,mail:()=>delivered};
}
test('email/Gmail normalized and invalid contacts rejected',()=>{assert.equal(contact(' A@Gmail.com ').value,'a@gmail.com');assert.equal(contact('+919876543210').channel,'sms');assert.throws(()=>contact('hello'));assert.throws(()=>contact('one,two@gmail.com'));assert.throws(()=>contact('<a@gmail.com>'));assert.throws(()=>contact('a(comment)@gmail.com'));assert.throws(()=>contact('a\r\n@b.com'));});
test('OTP is hashed, single-use; pending users denied and admin rejection revokes approved session',async()=>{
 const f=fixture();const start=await f.call('/api/accounts/otp/start',{contact:'a@gmail.com'});assert.equal(start.status,200);const {challenge}=await start.json();assert.equal(f.mail().to,'a@gmail.com');assert.ok(!f.values.get('go1:challenge:'+challenge).includes(f.mail().code));
 const checked=await f.call('/api/accounts/otp/check',{challenge,code:f.mail().code});assert.equal(checked.status,200);const cookie=checked.headers.get('set-cookie').split(';')[0],u=(await checked.json()).user;
 const req=new Request('https://portal.example/api/releases',{headers:{cookie}});assert.equal(await f.service.authorized(req),false);
 assert.equal((await f.call('/api/accounts/otp/check',{challenge,code:f.mail().code})).status,400);
 const token=await issueSession({...f.env,SESSION_SECRET:f.env.SESSION_SECRET+':admin:'+f.env.ADMIN_PASSWORD_HASH}),admin='__Host-go1-admin='+token;
 assert.equal((await f.call('/api/admin/users/status',{id:u.id,status:'approved'},cookie)).status,401);
 assert.equal((await f.call('/api/admin/users/status',{id:u.id,status:'approved'},admin)).status,200);assert.equal(await f.service.authorized(req),true);
 await f.call('/api/admin/users/status',{id:u.id,status:'rejected'},admin);assert.equal(await f.service.authorized(req),false);
});
test('wrong codes capped at five attempts and expired codes cannot be used',async()=>{const f=fixture();const {challenge}=await(await f.call('/api/accounts/otp/start',{contact:'b@gmail.com'})).json();for(let i=0;i<5;i++)assert.equal((await f.call('/api/accounts/otp/check',{challenge,code:'000000'})).status,400);assert.equal((await f.call('/api/accounts/otp/check',{challenge,code:f.mail().code})).status,429);f.values.delete('go1:challenge:'+challenge);assert.equal((await f.call('/api/accounts/otp/check',{challenge:'00000000-0000-0000-0000-000000000000',code:'123456'})).status,400);});
test('CSRF, SMS spending and unauthenticated member listing are blocked',async()=>{const f=fixture();assert.equal((await f.call('/api/accounts/otp/start',{contact:'a@gmail.com'},null,'https://evil.example')).status,403);assert.equal((await f.call('/api/accounts/otp/start',{contact:'+919876543210'})).status,422);assert.equal((await f.call('/api/admin/users')).status,401);assert.equal(f.mail(),undefined);});
test('per-contact send quota stops repeated email sends',async()=>{const f=fixture();for(let i=0;i<3;i++)assert.equal((await f.call('/api/accounts/otp/start',{contact:'a@gmail.com'})).status,200);assert.equal((await f.call('/api/accounts/otp/start',{contact:'a@gmail.com'})).status,429);});
test('storage outage fails closed without authorizing or sending mail',async()=>{const service=accountService({ACCOUNT_SECRET:'x',REDIS_REST_URL:'https://redis.example',REDIS_REST_TOKEN:'x'},async()=>new Response('',{status:503}),()=>{throw Error('must not send');});const r=await service.route(new Request('https://portal.example/api/accounts/otp/start',{method:'POST',headers:{origin:'https://portal.example'},body:JSON.stringify({contact:'a@gmail.com'})}));assert.equal(r.status,503);});
test('desktop pairing requires approval, consumes code once and revocation blocks bearer access',async()=>{
 const f=fixture(),{challenge}=await(await f.call('/api/accounts/otp/start',{contact:'pair@gmail.com'})).json();const checked=await f.call('/api/accounts/otp/check',{challenge,code:f.mail().code});const cookie=checked.headers.get('set-cookie').split(';')[0],u=(await checked.json()).user;
 assert.equal((await f.call('/api/accounts/device-code',{},cookie)).status,403);
 u.status='approved';f.users.set(u.id,JSON.stringify(u));const {code}=await(await f.call('/api/accounts/device-code',{},cookie)).json();const result=await f.call('/api/accounts/device-redeem',{code});assert.equal(result.status,200);const {token}=await result.json();assert.equal((await f.call('/api/accounts/device-redeem',{code})).status,403);
 const request=new Request('https://portal.example/api/ai/status',{headers:{Authorization:'Bearer '+token}});assert.equal(await f.service.authorized(request),true);u.status='rejected';f.users.set(u.id,JSON.stringify(u));assert.equal(await f.service.authorized(request),false);
});
test('only administrator can change feature/install/uninstall policy',async()=>{
 const f=fixture(),{challenge}=await(await f.call('/api/accounts/otp/start',{contact:'policy@gmail.com'})).json();const checked=await f.call('/api/accounts/otp/check',{challenge,code:f.mail().code});const cookie=checked.headers.get('set-cookie').split(';')[0],u=(await checked.json()).user;
 u.status='approved';f.users.set(u.id,JSON.stringify(u));const input={id:u.id,features:{screenshots:false,cloudAI:false,liveGuidance:true,captureShortcut:false},allowUnattendedInstallation:true,requestUninstall:true};
 assert.equal((await f.call('/api/admin/users/policy',input,cookie)).status,401);
 const token=await issueSession({...f.env,SESSION_SECRET:f.env.SESSION_SECRET+':admin:'+f.env.ADMIN_PASSWORD_HASH});assert.equal((await f.call('/api/admin/users/policy',input,'__Host-go1-admin='+token)).status,200);
 const {policy}=await(await f.call('/api/accounts/policy',null,cookie)).json();assert.equal(policy.features.screenshots,false);assert.equal(policy.allowUnattendedInstallation,true);assert.match(policy.uninstallRequest,/^[a-f0-9-]{36}$/);
 assert.equal(await f.service.authorized(new Request('https://portal.example/api/ai/status',{headers:{cookie}})),true);await assert.rejects(f.service.authorized(new Request('https://portal.example/api/ai/generate',{headers:{cookie}})),/disabled/);
});
