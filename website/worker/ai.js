import { PROVIDERS, normalizeProvider, generateProviderText } from './providers.js';
const aiEnc=new TextEncoder();
const ai64=bytes=>btoa(String.fromCharCode(...new Uint8Array(bytes)));
const aiUn64=text=>Uint8Array.from(atob(text),x=>x.charCodeAt(0));
async function aiCryptKey(env){if(!env.AI_ENCRYPTION_KEY)throw new Error('AI credential encryption is not configured.');return crypto.subtle.importKey('raw',aiUn64(env.AI_ENCRYPTION_KEY),'AES-GCM',false,['encrypt','decrypt']);}
async function aiSeal(key,baseUrl,env){const iv=crypto.getRandomValues(new Uint8Array(12));const bytes=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aiEnc.encode(baseUrl)},await aiCryptKey(env),aiEnc.encode(key));return {iv:ai64(iv),data:ai64(bytes)};}
async function aiUnseal(config,env){return new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:aiUn64(config.sealedKey.iv),additionalData:aiEnc.encode(config.baseUrl)},await aiCryptKey(env),aiUn64(config.sealedKey.data)));}
async function aiRead(env){const obj=await env.BUCKET.get('admin/ai-provider.json');return obj?obj.json():null;}
function aiPublic(config){if(!config)return {provider:'openai',baseUrl:PROVIDERS.openai.baseUrl,model:'',visionModel:'',enabled:false,allowImages:false,hasKey:false};const {sealedKey,...safe}=config;return {...safe,hasKey:Boolean(sealedKey)};}
function aiScopedEnv(env,role){return {...env,SESSION_SECRET:env.SESSION_SECRET+':'+role+(role==='admin'?':'+env.ADMIN_PASSWORD_HASH:''),...(role==='admin'?{LOGIN_USER:env.ADMIN_USER,PASSWORD_HASH:env.ADMIN_PASSWORD_HASH,PASSWORD_SALT:env.ADMIN_PASSWORD_SALT}:{})};}
export async function aiAuth(req,env,role,authenticated){const token=role==='admin'?req.headers.get('cookie')?.match(/(?:^|;\s*)__Host-go1-admin=([^;]+)/)?.[1]:req.headers.get('authorization')?.replace(/^Bearer /,'');if(!token||token.length>4096)return false;return authenticated(new Request(req.url,{headers:{cookie:'__Host-go1='+token}}),aiScopedEnv(env,role));}
export async function handleAi(req,env,helpers){
 const {login,authenticated,json,fail,readJson,sameOrigin}=helpers,path=new URL(req.url).pathname;
 if(path==='/admin'&&req.method==='GET')return new Response(ADMIN_HTML,{headers:{'Content-Type':'text/html'}});
 if(path==='/admin.js')return new Response(ADMIN_JS,{headers:{'Content-Type':'text/javascript'}});
 if(path==='/api/admin/login'&&req.method==='POST'){const r=await login(req,aiScopedEnv(env,'admin'));return json({ok:true},200,{'Set-Cookie':r.headers.get('set-cookie').replace('__Host-go1=','__Host-go1-admin=')});}
 if(path==='/api/device/login'&&req.method==='POST'){if(env.ACCOUNT_AUTH)fail('Connect from your approved website account using a connection code.',403);const r=await login(req,aiScopedEnv(env,'device'));return json({token:r.headers.get('set-cookie').match(/^__Host-go1=([^;]+)/)[1],expiresIn:28800});}
 if(path.startsWith('/api/admin/')){
  if(!await aiAuth(req,env,'admin',authenticated))fail('Administrator sign-in required.',401);
  if(req.method!=='GET')sameOrigin(req);
  if(path==='/api/admin/logout'&&req.method==='POST')return json({ok:true},200,{'Set-Cookie':'__Host-go1-admin=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0'});
  if(path==='/api/admin/provider'&&req.method==='GET')return json({config:aiPublic(await aiRead(env)),providers:PROVIDERS});
  if(path==='/api/admin/provider'&&req.method==='POST'){
   const input=await readJson(req,16000);let config;try{config=normalizeProvider(input);}catch(e){fail(e.message);}
   const previous=await aiRead(env);let sealedKey=null;
   if(input.apiKey){if(typeof input.apiKey!=='string'||input.apiKey.length>4096||/\s/.test(input.apiKey))fail('Invalid API key.');sealedKey=await aiSeal(input.apiKey,config.baseUrl,env);}
   else if(!input.removeKey&&previous?.baseUrl===config.baseUrl&&previous.provider===config.provider)sealedKey=previous.sealedKey;
   if(config.enabled&&!sealedKey)fail('Enter an API key before enabling cloud AI.');
   const next={...config,sealedKey,updatedAt:new Date().toISOString()};await env.BUCKET.put('admin/ai-provider.json',JSON.stringify(next));return json({config:aiPublic(next)});
  }
  if(path==='/api/admin/provider/test'&&req.method==='POST'){
   const config=await aiRead(env);if(!config?.sealedKey)fail('Save a provider and API key first.');
   try{const answer=await generateProviderText({config,apiKey:await aiUnseal(config,env),messages:[{role:'user',content:'Reply with the single word Ready.'}],signal:req.signal,timeoutMs:45000});return json({ok:true,answer});}catch(e){fail(e.message,502);}
  }
  fail('Not found.',404);
 }
 if(path.startsWith('/api/ai/')){
  if(!(env.ACCOUNT_AUTH?await env.ACCOUNT_AUTH(req):await aiAuth(req,env,'device',authenticated)))fail('Sign in to your GO1 account in the app.',401);
  const config=await aiRead(env);const member=env.ACCOUNT_PROFILE?await env.ACCOUNT_PROFILE(req):null;const cloudAllowed=member?.policy?.features?.cloudAI!==false;
  if(path==='/api/ai/status'&&req.method==='GET')return json({enabled:Boolean(cloudAllowed&&config?.enabled&&config?.sealedKey),provider:config?.provider||null,model:config?.model||null,visionModel:config?.visionModel||null,allowImages:config?.allowImages===true});
  if(path!=='/api/ai/generate'||req.method!=='POST')fail('Not found.',404);
  if(!config?.enabled||!config?.sealedKey)fail('Cloud AI is not enabled by the administrator yet.',503);
  const input=await readJson(req,7_000_000);
  if(!Array.isArray(input.messages)||input.messages.length<1||input.messages.length>12)fail('Invalid messages.');
  let total=0;const messages=input.messages.map(message=>{if(!message||!['system','user','assistant'].includes(message.role)||typeof message.content!=='string')fail('Invalid message.');total+=message.content.length;return {role:message.role,content:message.content};});
  if(total>65000||!total)fail('AI context exceeds its limit.');
  if(messages.at(-1).role!=='user')fail('The final message must be a user question.');
  const image=input.imageBase64;
  if(image!==undefined&&(typeof image!=='string'||image.length>6_000_000||!/^iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(image)))fail('Invalid reviewed PNG image.');
  if(image&&!config.allowImages)fail('The administrator has disabled image requests.',403);
  // A bounded per-device abuse guard, not a billing guarantee or atomic quota.
  const token=req.headers.get('authorization');const digest=await crypto.subtle.digest('SHA-256',aiEnc.encode(token));const counter='ai-limits/'+ai64(digest).replace(/[+/=]/g,'')+'/'+Math.floor(Date.now()/3600000);
  const prior=await env.BUCKET.get(counter),count=prior?(await prior.json()).count:0;if(count>=60)fail('Hourly request limit reached. Try again later.',429);await env.BUCKET.put(counter,JSON.stringify({count:count+1}));
  const key=await aiUnseal(config,env),controller=new AbortController();let cancelled=false;
  const upstreamAbort=()=>controller.abort(new Error('Client disconnected.'));if(req.signal.aborted)upstreamAbort();else req.signal.addEventListener('abort',upstreamAbort,{once:true});
  const stream=new ReadableStream({
   start(output){const send=value=>{if(!cancelled)output.enqueue(aiEnc.encode(JSON.stringify(value)+'\n'));};
    void generateProviderText({config,apiKey:key,messages,imageBase64:image,signal:controller.signal,onChunk:delta=>send({delta})}).then(()=>send({done:true})).catch(error=>send({error:error.message})).finally(()=>{req.signal.removeEventListener('abort',upstreamAbort);if(!cancelled)output.close();});
   },cancel(){cancelled=true;controller.abort(new Error('Client disconnected.'));req.signal.removeEventListener('abort',upstreamAbort);}
  });return new Response(stream,{headers:{'Content-Type':'application/x-ndjson','Cache-Control':'no-store'}});
 }
 return null;
}
const ADMIN_HTML=`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>GO1 · AI administration</title><link rel="stylesheet" href="/app.css"><script src="/admin.js" defer></script></head><body><main class="main-content"><a class="brand" href="/">GO1 / Release Desk</a><div class="page-heading"><div><span class="eyebrow">ADMINISTRATION</span><h1>Your models. One control panel.</h1><a href="/members">Manage members →</a><p>Choose the AI provider for every connected GO1 app. Speech recognition remains on the user's device.</p></div></div>
<form id="adminLogin" class="help-card"><h2>Administrator sign-in</h2><label>Admin username<input id="adminUser" autocomplete="username" required></label><label>Admin password<input id="adminPassword" type="password" autocomplete="current-password" required></label><button class="primary">Sign in as admin</button><p>Download credentials cannot change AI settings.</p></form>
<section id="adminPanel" hidden><form id="providerForm" class="help-card"><h2>AI provider</h2><p>Provider keys stay encrypted on the server. Apps receive answers, never your provider key. Saving changes applies to subsequent requests.</p><label>Provider<select id="provider"><option value="openai">OpenAI</option><option value="groq">Groq</option><option value="openrouter">OpenRouter</option><option value="anthropic">Anthropic Claude</option><option value="gemini">Google Gemini</option><option value="custom">Custom OpenAI-compatible</option></select></label><label>API base URL<input id="baseUrl" type="url" required></label><label>Text model ID<input id="model" maxlength="150" required placeholder="Exact model ID from your provider"></label><label>Vision model ID (optional)<input id="visionModel" maxlength="150" placeholder="Leave blank to use the text model"></label><label>API key<input id="apiKey" type="password" autocomplete="new-password" placeholder="Paste a new key, or leave blank to retain the saved key"></label><p id="keyState"></p><label><input id="removeKey" type="checkbox"> Remove saved API key</label><label><input id="enabled" type="checkbox"> Enable cloud AI for authenticated desktop users</label><label><input id="allowImages" type="checkbox"> Allow users to send reviewed images for vision analysis</label><div class="release-actions"><button class="primary" type="submit">Save configuration</button><button id="testProvider" class="outline" type="button">Test saved provider</button></div><p>Test sends a short request to your provider and can incur its normal API charge. Set spending limits in your provider account. GO1 does not send raw audio.</p></form><button id="adminLogout" class="outline">Sign out of administration</button></section><p id="adminNotice" class="notice" role="status"></p></main></body></html>`;
const ADMIN_JS=String.raw`'use strict';
const $=id=>document.getElementById(id);let presets={};
async function call(path,body){const r=await fetch(path,{credentials:'same-origin',...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});const data=await r.json();if(!r.ok)throw new Error(data.error||'Request failed.');return data;}
function notice(text){$('adminNotice').textContent=text;}
function display(config){for(const key of ['provider','baseUrl','model','visionModel'])$(key).value=config[key]||'';for(const key of ['enabled','allowImages'])$(key).checked=config[key]===true;$('apiKey').value='';$('removeKey').checked=false;$('keyState').textContent=config.hasKey?'An encrypted API key is saved.':'No API key saved.';$('baseUrl').readOnly=config.provider!=='custom';}
async function load(){const data=await call('/api/admin/provider');presets=data.providers;display(data.config);$('adminLogin').hidden=true;$('adminPanel').hidden=false;}
$('adminLogin').addEventListener('submit',async e=>{e.preventDefault();try{await call('/api/admin/login',{username:$('adminUser').value,password:$('adminPassword').value});$('adminPassword').value='';await load();notice('Administrator signed in.');}catch(error){$('adminPassword').value='';notice(error.message);}});
$('provider').addEventListener('change',()=>{$('baseUrl').value=presets[$('provider').value]?.baseUrl||'';$('baseUrl').readOnly=$('provider').value!=='custom';$('apiKey').value='';$('keyState').textContent='Changing provider requires its own API key.';});
$('providerForm').addEventListener('submit',async e=>{e.preventDefault();const input={};for(const key of ['provider','baseUrl','model','visionModel','apiKey'])input[key]=$(key).value.trim();for(const key of ['enabled','allowImages','removeKey'])input[key]=$(key).checked;try{const data=await call('/api/admin/provider',input);display(data.config);notice('Saved. Connected apps will use this configuration for their next request.');}catch(error){notice(error.message);}finally{$('apiKey').value='';}});
$('testProvider').addEventListener('click',async()=>{$('testProvider').disabled=true;notice('Testing saved provider…');try{const data=await call('/api/admin/provider/test',{});notice('Provider responded: '+data.answer);}catch(error){notice(error.message);}finally{$('testProvider').disabled=false;}});
$('adminLogout').addEventListener('click',async()=>{try{await call('/api/admin/logout',{});$('providerForm').reset();$('adminPanel').hidden=true;$('adminLogin').hidden=false;notice('Signed out.');}catch(error){notice(error.message);}});
load().catch(()=>notice('Sign in with your separate administrator credentials.'));
`;
