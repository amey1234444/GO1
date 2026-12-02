import test from 'node:test';
import assert from 'node:assert/strict';
import worker,{passwordHash,issueSession} from '../worker/index.js';
import {PROVIDERS,normalizeProvider,generateProviderText} from '../worker/providers.js';
class Bucket{files=new Map();async get(k){const v=this.files.get(k);return v===undefined?null:{json:async()=>JSON.parse(v)};}async put(k,v){this.files.set(k,v);}async delete(k){this.files.delete(k);}}
const origin='https://portal.example';
const common={LOGIN_USER:'user',PASSWORD_SALT:'user-salt',PASSWORD_HASH:await passwordHash('user-password','user-salt'),ADMIN_USER:'admin',ADMIN_PASSWORD_SALT:'admin-salt',ADMIN_PASSWORD_HASH:await passwordHash('admin-password','admin-salt'),SESSION_SECRET:'test-only-secret-at-least-thirty-two-characters',AI_ENCRYPTION_KEY:Buffer.alloc(32,3).toString('base64')};
function setup(){const env={...common,BUCKET:new Bucket()};return {env,request:(path,body,headers={})=>worker.fetch(new Request(origin+path,{...(body===undefined?{}:{method:'POST',body:JSON.stringify(body)}),headers:{Origin:origin,...headers}}),env)};}
const userLogin={username:'user',password:'user-password'},adminLogin={username:'admin',password:'admin-password'};
async function admin(s){const response=await s.request('/api/admin/login',adminLogin);assert.equal(response.status,200);return {Cookie:response.headers.get('set-cookie').split(';')[0]};}
const config={provider:'openai',model:'test-model',enabled:true,allowImages:false,apiKey:'test-api-key-never-real'};
function response(events){const bytes=new TextEncoder().encode(events);return new Response(new ReadableStream({start(c){for(let i=0;i<bytes.length;i+=3)c.enqueue(bytes.slice(i,i+3));c.close();}}));}
const openai=': heartbeat\r\ndata: {"choices":[{"delta":{"content":"नमस्कार"},"finish_reason":null}]}\r\n\r\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]';
test('administrator endpoints reject download sessions and device tokens',async()=>{
 const s=setup();const cookie='__Host-go1='+await issueSession(s.env);
 assert.equal((await s.request('/api/admin/provider',undefined,{Cookie:cookie})).status,401);
 const signed=await s.request('/api/device/login',userLogin);const {token}=await signed.json();
 assert.equal((await s.request('/api/admin/provider',config,{Authorization:'Bearer '+token})).status,401);
 assert.equal((await s.request('/api/admin/login',userLogin)).status,401);
});
test('admin keys are encrypted at rest and never returned to either client role',async()=>{
 const s=setup(),headers=await admin(s);const saved=await s.request('/api/admin/provider',config,headers);assert.equal(saved.status,200);assert.equal((await saved.json()).config.hasKey,true);
 assert.ok(!s.env.BUCKET.files.get('admin/ai-provider.json').includes(config.apiKey));
 const read=await s.request('/api/admin/provider',undefined,headers);const raw=await read.text();assert.ok(!raw.includes(config.apiKey));assert.ok(!raw.includes('sealedKey'));
 const device=await (await s.request('/api/device/login',userLogin)).json();const status=await s.request('/api/ai/status',undefined,{Authorization:'Bearer '+device.token});assert.equal(status.status,200);assert.ok(!(await status.text()).includes('Key'));
});
test('changing providers requires a new key and removing a key cannot leave AI enabled',async()=>{
 const s=setup(),headers=await admin(s);await s.request('/api/admin/provider',config,headers);
 assert.equal((await s.request('/api/admin/provider',{...config,provider:'groq',apiKey:''},headers)).status,400);
 assert.equal((await s.request('/api/admin/provider',{...config,apiKey:'',removeKey:true},headers)).status,400);
 assert.equal((await s.request('/api/admin/provider',{...config,apiKey:'',removeKey:true,enabled:false},headers)).status,200);
});
test('admin mutation rejects cross-origin requests',async()=>{
 const s=setup(),headers=await admin(s);assert.equal((await s.request('/api/admin/provider',config,{...headers,Origin:'https://other.example'})).status,403);
});
test('all named providers select their expected fixed protocol endpoints',()=>{
 for(const provider of Object.keys(PROVIDERS).filter(x=>x!=='custom'))assert.equal(normalizeProvider({provider,model:'example',baseUrl:'https://wrong.example'}).baseUrl,PROVIDERS[provider].baseUrl);
 for(const baseUrl of ['http://api.example/v1','https://user:secret@api.example','https://127.0.0.1/v1','https://api.example/?key=secret'])assert.throws(()=>normalizeProvider({provider:'custom',model:'example',baseUrl}));
});
test('OpenAI-compatible adapter parses split UTF-8, CRLF, heartbeats and final events',async()=>{
 let called;const result=await generateProviderText({config:normalizeProvider(config),apiKey:config.apiKey,messages:[{role:'user',content:'Hello'}],fetchImpl:async(url,options)=>{called={url,options};return response(openai);}});
 assert.equal(result,'नमस्कार');assert.equal(called.url,'https://api.openai.com/v1/chat/completions');assert.equal(called.options.redirect,'error');assert.equal(JSON.parse(called.options.body).model,'test-model');
});
test('Claude adapter sends native headers/system blocks and parses Messages events',async()=>{
 const result=await generateProviderText({config:normalizeProvider({...config,provider:'anthropic'}),apiKey:'test',messages:[{role:'system',content:'System'},{role:'user',content:'Hello'}],fetchImpl:async(url,options)=>{
 assert.equal(url,'https://api.anthropic.com/v1/messages');assert.equal(options.headers['x-api-key'],'test');assert.equal(JSON.parse(options.body).system,'System');
 return response('event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Ready"}}\n\nevent: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n');}});assert.equal(result,'Ready');
});
test('stream failures and truncation never claim completion or expose provider error bodies',async()=>{
 for(const events of ['data: {"choices":[{"delta":{"content":"Partial"}}]}\n\n', 'data: {"choices":[{"delta":{"content":"Partial"},"finish_reason":"length"}]}\n\ndata: [DONE]\n\n'])await assert.rejects(generateProviderText({config:normalizeProvider(config),apiKey:'secret',messages:[],fetchImpl:async()=>response(events)}),/before|limit/);
 await assert.rejects(generateProviderText({config:normalizeProvider(config),apiKey:'secret',messages:[],fetchImpl:async()=>new Response('echoed secret',{status:401})}),error=>/HTTP 401/.test(error.message)&&!error.message.includes('secret'));
});
test('provider cancellation aborts a stalled response reader',async()=>{
 const controller=new AbortController();let cancelled=false;const pending=generateProviderText({config:normalizeProvider(config),apiKey:'test',messages:[],signal:controller.signal,fetchImpl:async()=>new Response(new ReadableStream({cancel(){cancelled=true;}}))});await new Promise(resolve=>setImmediate(resolve));controller.abort(new Error('Stop'));await assert.rejects(pending,/Stop/);assert.equal(cancelled,true);
});
test('broker requires device authentication, bounds context, and enforces image policy',async()=>{
 const s=setup(),headers=await admin(s);await s.request('/api/admin/provider',config,headers);
 assert.equal((await s.request('/api/ai/generate',{messages:[]})).status,401);
 const {token}=await (await s.request('/api/device/login',userLogin)).json(),auth={Authorization:'Bearer '+token};
 assert.equal((await s.request('/api/ai/generate',{messages:[{role:'user',content:'x'.repeat(65001)}]},auth)).status,400);
 assert.equal((await s.request('/api/ai/generate',{messages:[{role:'user',content:'image'}],imageBase64:'iVBORw0KGgoAAA=='},auth)).status,403);
});
test('broker uses stored provider settings and emits only normalized text events',async()=>{
 const s=setup(),headers=await admin(s);await s.request('/api/admin/provider',config,headers);
 const {token}=await (await s.request('/api/device/login',userLogin)).json();const real=globalThis.fetch;
 try{globalThis.fetch=async(url,options)=>{assert.equal(url,'https://api.openai.com/v1/chat/completions');assert.equal(options.headers.Authorization,'Bearer '+config.apiKey);return response(openai);};
 const r=await s.request('/api/ai/generate',{model:'untrusted-model',messages:[{role:'user',content:'Hello'}]},{Authorization:'Bearer '+token});assert.equal(r.status,200);const events=(await r.text()).trim().split('\n').map(JSON.parse);assert.deepEqual(events,[{delta:'नमस्कार'},{done:true}]);
 }finally{globalThis.fetch=real;}
});
