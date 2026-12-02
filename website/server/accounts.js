import {sendEmail} from './email.js';
import {createHmac,randomBytes,randomUUID,randomInt} from 'node:crypto';
import {authenticated} from '../worker/index.js';
import {aiAuth} from '../worker/ai.js';
const response=(data,status=200,headers={})=>Response.json(data,{status,headers:{'Cache-Control':'no-store',...headers}});
const fail=(message,status=400)=>{throw Object.assign(Error(message),{status});};
export function contact(value){
 if(typeof value!=='string')fail('Enter an email address or an international phone number.');
 const v=value.trim().toLowerCase();
 if(v.length<=254&&/^[a-z0-9.!#$%&'*+\/=?^_`{|}~-]{1,64}@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(v))return{value:v,channel:'email'};
 if(/^\+[1-9]\d{7,14}$/.test(v))return{value:v,channel:'sms'};
 fail('Use a valid email or a phone number in +country-code format.');
}
export function accountService(env,fetcher=fetch,mailer=sendEmail){
 const hash=v=>{if(!env.ACCOUNT_SECRET)throw Error('Missing account secret');return createHmac('sha256',env.ACCOUNT_SECRET).update(v).digest('hex');};
 const redis=async(...command)=>{if(!env.REDIS_REST_URL||!env.REDIS_REST_TOKEN)throw Error('Missing Redis');const r=await fetcher(env.REDIS_REST_URL,{method:'POST',headers:{Authorization:'Bearer '+env.REDIS_REST_TOKEN,'Content-Type':'application/json'},body:JSON.stringify(command),signal:AbortSignal.timeout(5000)});if(!r.ok)throw Error('Account storage unavailable');const d=await r.json();if(d.error)throw Error('Account storage unavailable');return d.result;};
 const quota=async(key,max,seconds)=>{const n=await redis('EVAL',"local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],ARGV[1]) end; return n",1,'go1:quota:'+hash(key),seconds);if(n>max)fail('Too many attempts. Try again later.',429);};
 const user=async id=>{const raw=await redis('HGET','go1:users',id);return raw?JSON.parse(raw):null;};
 const principal=async req=>{const token=req.headers.get('cookie')?.match(/(?:^|;\s*)__Host-go1-account=([^;]+)/)?.[1]||req.headers.get('authorization')?.replace(/^Bearer /,'');if(!token||!/^u_[a-f0-9]{64}$/.test(token))return null;const id=await redis('GET','go1:session:'+hash(token));return id?user(id):null;};
 const ensureUser=async(c,verified=false,phone=null)=>{const id=randomUUID(),record={id,email:c.channel==='email'?c.value:null,phone:c.channel==='sms'?c.value:phone,status:'pending',createdAt:new Date().toISOString(),verified:verified?[c.channel]:[]};const existing=await redis('EVAL',"local id=redis.call('HGET',KEYS[1],ARGV[1]); if id then return id end; redis.call('HSET',KEYS[1],ARGV[1],ARGV[2]); redis.call('HSET',KEYS[2],ARGV[2],ARGV[3]); return ARGV[2]",2,'go1:contacts','go1:users',hash(c.value),id,JSON.stringify(record));return user(existing);};
 async function route(req){const originalPath=new URL(req.url).pathname,path=originalPath==='/api/logout'?'/api/accounts/logout':originalPath;
 if(!path.startsWith('/api/accounts/')&&!path.startsWith('/api/admin/users'))return null;
 try{
 if(req.method!=='GET'&&req.headers.get('origin')!==new URL(req.url).origin)fail('Request origin not allowed.',403);
 if(path.startsWith('/api/admin/users')){
 if(!await aiAuth(req,env,'admin',authenticated))fail('Administrator sign-in required.',401);
 if(req.method==='GET'&&path==='/api/admin/users'){const cursor=new URL(req.url).searchParams.get('cursor')||'0';if(!/^\d{1,20}$/.test(cursor))fail('Invalid cursor.');const [next,entries]=await redis('HSCAN','go1:users',cursor,'COUNT',50);return response({cursor:next,users:entries.filter((_,i)=>i%2).map(v=>JSON.parse(v))});}
 const input=await req.json();
 if(path==='/api/admin/users'&&req.method==='POST'){const c=contact(input.contact);let phone=null;if(input.phone){const parsed=contact(input.phone);if(parsed.channel!=='sms')fail('Use an international phone number.');phone=parsed.value;}const u=await ensureUser(c,false,phone);return response({user:u,message:'User requires OTP verification and approval before access.'});}
 if(path==='/api/admin/users/policy'&&req.method==='POST'){
 const keys=['screenshots','cloudAI','liveGuidance','captureShortcut'];if(!/^[-a-f0-9]{36}$/.test(input.id||'')||!input.features||keys.some(k=>typeof input.features[k]!=='boolean')||Object.keys(input.features).some(k=>!keys.includes(k)))fail('Invalid feature policy.');
 const policy={features:input.features,allowUnattendedInstallation:input.allowUnattendedInstallation===true,uninstallRequest:input.requestUninstall===true?randomUUID():null,updatedAt:new Date().toISOString()};
 const result=await redis('EVAL',"local raw=redis.call('HGET',KEYS[1],ARGV[1]); if not raw then return 0 end; local u=cjson.decode(raw); u.policy=cjson.decode(ARGV[2]); redis.call('HSET',KEYS[1],ARGV[1],cjson.encode(u)); redis.call('LPUSH',KEYS[2],ARGV[3]); redis.call('LTRIM',KEYS[2],0,999); return 1",2,'go1:users','go1:audit',input.id,JSON.stringify(policy),JSON.stringify({action:'user.policy',id:input.id,at:policy.updatedAt,policy}));if(!result)fail('User not found.',404);return response({ok:true});
 }
 if(path==='/api/admin/users/status'&&req.method==='POST'){
 if(!['approved','rejected','pending'].includes(input.status)||!/^[-a-f0-9]{36}$/.test(input.id||''))fail('Invalid user or status.');
 const result=await redis('EVAL',"local raw=redis.call('HGET',KEYS[1],ARGV[1]); if not raw then return 0 end; local u=cjson.decode(raw); u.status=ARGV[2]; u.updatedAt=ARGV[3]; redis.call('HSET',KEYS[1],ARGV[1],cjson.encode(u)); redis.call('LPUSH',KEYS[2],ARGV[4]); redis.call('LTRIM',KEYS[2],0,999); return 1",2,'go1:users','go1:audit',input.id,input.status,new Date().toISOString(),JSON.stringify({action:'user.status',id:input.id,status:input.status,at:new Date().toISOString()}));if(!result)fail('User not found.',404);return response({ok:true});}
 fail('Not found.',404);
 }
 if(path==='/api/accounts/policy'&&req.method==='GET'){const u=await principal(req);if(u?.status!=='approved')fail('Approved account required.',403);return response({policy:u.policy||{features:{screenshots:true,cloudAI:true,liveGuidance:true,captureShortcut:true},uninstallRequest:null}});}
 if(path==='/api/accounts/device-code'&&req.method==='POST'){
 const u=await principal(req);if(u?.status!=='approved')fail('An approved account is required.',403);
 await quota('pair:'+u.id,5,900);const code=randomBytes(24).toString('hex');await redis('SET','go1:pair:'+hash(code),u.id,'EX',120);return response({code,expiresIn:120});
 }
 if(path==='/api/accounts/device-redeem'&&req.method==='POST'){
 const {code}=await req.json();if(!/^[a-f0-9]{48}$/.test(code||''))fail('Invalid connection code.');
 const id=await redis('GETDEL','go1:pair:'+hash(code));const u=id?await user(id):null;if(u?.status!=='approved')fail('Code expired, used or account not approved.',403);
 const token='u_'+randomBytes(32).toString('hex');await redis('SET','go1:session:'+hash(token),u.id,'EX',28800);return response({token,expiresIn:28800});
 }
 if(path==='/api/accounts/session'&&req.method==='GET'){const u=await principal(req);if(!u)fail('Sign in required.',401);return response({user:u});}
 if(path==='/api/accounts/logout'&&req.method==='POST'){const token=req.headers.get('cookie')?.match(/(?:^|;\s*)__Host-go1-account=([^;]+)/)?.[1];if(token)await redis('DEL','go1:session:'+hash(token));return response({ok:true},200,{'Set-Cookie':'__Host-go1-account=; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'});}
 if(req.method!=='POST')fail('Method not allowed.',405);const input=await req.json();
 if(path==='/api/accounts/otp/start'){
 const c=contact(input.contact);if(c.channel!=='email')fail('SMS verification is disabled in the no-cost configuration. Use email instead.',422);
 await quota('send:'+c.value,3,900);await quota('send:day:'+new Date().toISOString().slice(0,10),50,172800);await quota('send:month:'+new Date().toISOString().slice(0,7),1000,2764800);
 const challenge=randomUUID(),code=String(randomInt(100000,1000000));
 await redis('SET','go1:challenge:'+challenge,JSON.stringify({...c,digest:hash(challenge+':'+code)}),'EX',300);
 try{await mailer(env,c.value,code);}catch{await redis('DEL','go1:challenge:'+challenge);fail('Email could not be delivered. Check sender configuration or try again later.',503);}
 return response({challenge,expiresIn:300});
 }
 if(path==='/api/accounts/otp/check'){
 if(!/^[-a-f0-9]{36}$/.test(input.challenge||'')||!/^\d{4,10}$/.test(input.code||''))fail('Invalid verification code.');
 await quota('check:'+input.challenge,5,300);const raw=await redis('GET','go1:challenge:'+input.challenge);if(!raw)fail('Code expired. Request another code.');const c=JSON.parse(raw);
 const consumed=await redis('EVAL',"local raw=redis.call('GET',KEYS[1]); if not raw then return 0 end; local c=cjson.decode(raw); if c.digest~=ARGV[1] then return 0 end; redis.call('DEL',KEYS[1]); return 1",1,'go1:challenge:'+input.challenge,hash(input.challenge+':'+input.code));
 if(!consumed)fail('Invalid, expired or already used verification code.');
 const u=await ensureUser(c,true),token='u_'+randomBytes(32).toString('hex');await redis('SET','go1:session:'+hash(token),u.id,'EX',28800);
 return response({user:u},200,{'Set-Cookie':`__Host-go1-account=${token}; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800`});
 }
 fail('Not found.',404);
 }catch(e){return response({error:e.status?e.message:'Account service temporarily unavailable.'},e.status||503);}
 }
 return{route,principal,authorized:async req=>{const u=await principal(req);if(u?.status!=='approved')return false;if(new URL(req.url).pathname.startsWith('/api/ai/')){if(new URL(req.url).pathname==='/api/ai/generate'&&u.policy?.features?.cloudAI===false)fail('Cloud AI is disabled for this account.',403);await quota('ai:'+u.id,30,60);}return true;}};
}
