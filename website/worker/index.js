import { HTML, CSS, CLIENT } from './portal-ui.js';
import { LANDING, MARKETING_CSS, MARKETING_JS } from './marketing.js';
import historySnapshot from './history-snapshot.js';
import { handleAi } from './ai.js';
// Server-enforced access to GO1 releases. Credentials never enter the client bundle.
const REPO = 'amey1234444/GO1', REPO_ID = '1466998983';
const enc = new TextEncoder();
const b64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/=/g,'').replace(/\+/g,'-').replace(/\//g,'_');
const un64 = text => Uint8Array.from(atob(text.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
const parse64 = text => JSON.parse(new TextDecoder().decode(un64(text)));
const equal = (a,b) => {let diff=a.length^b.length;for(let i=0;i<Math.max(a.length,b.length);i++)diff|=(a[i]||0)^(b[i]||0);return diff===0;};
const json = (value,status=200,headers={})=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json',...headers}});
const fail = (message,status=400)=>{const e=new Error(message);e.status=status;throw e;};
async function hmac(text,secret){const key=await crypto.subtle.importKey('raw',enc.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);return new Uint8Array(await crypto.subtle.sign('HMAC',key,enc.encode(text)));}
export async function passwordHash(password,salt){const key=await crypto.subtle.importKey('raw',enc.encode(password),'PBKDF2',false,['deriveBits']);return b64(await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:enc.encode(salt),iterations:100000},key,256));}
export async function issueSession(env){const p=b64(enc.encode(JSON.stringify({exp:Math.floor(Date.now()/1000)+28800,nonce:crypto.randomUUID()})));return p+'.'+b64(await hmac(p,env.SESSION_SECRET));}
export async function authenticated(req,env){try{const token=req.headers.get('cookie')?.match(/(?:^|;\s*)__Host-go1=([^;]+)/)?.[1];if(!token||!env.SESSION_SECRET)return false;const [p,s,...rest]=token.split('.');if(rest.length||!s||!equal(await hmac(p,env.SESSION_SECRET),un64(s)))return false;const v=parse64(p);return Number.isFinite(v.exp)&&v.exp>Date.now()/1000&&v.exp<Date.now()/1000+28860;}catch{return false;}}
async function readJson(req,limit=24000){if(Number(req.headers.get('content-length'))>limit)fail('Request too large.',413);const reader=req.body?.getReader();if(!reader)fail('Body required.');let chunks=[],size=0;try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>limit){await reader.cancel();fail('Request too large.',413);}chunks.push(value);}}finally{reader.releaseLock();}const bytes=new Uint8Array(size);let pos=0;for(const c of chunks){bytes.set(c,pos);pos+=c.length;}try{return JSON.parse(new TextDecoder().decode(bytes));}catch{fail('Invalid JSON.');}}
function sameOrigin(req){if(req.headers.get('origin')!==new URL(req.url).origin)fail('Request origin not allowed.',403);}
async function login(req,env){
  sameOrigin(req);if(!env.LOGIN_USER||!env.PASSWORD_HASH||!env.PASSWORD_SALT||!env.SESSION_SECRET)fail('Sign-in is not configured.',503);
  const ip=req.headers.get('cf-connecting-ip')||'unknown';
  const key='limits/'+b64(await hmac(ip+':'+Math.floor(Date.now()/900000),env.SESSION_SECRET));
  const prev=await env.BUCKET.get(key), attempts=prev?await prev.json():{count:0};
  if(attempts.count>=10)fail('Too many attempts. Try again in 15 minutes.',429);
  await env.BUCKET.put(key,JSON.stringify({count:attempts.count+1}));
  const input=await readJson(req,2048);
  if(typeof input.username!=='string'||typeof input.password!=='string'||input.password.length>256)fail('Invalid username or password.',401);
  const hash=await passwordHash(input.password,env.PASSWORD_SALT);
  if(!equal(enc.encode(input.username),enc.encode(env.LOGIN_USER))||!equal(enc.encode(hash),enc.encode(env.PASSWORD_HASH)))fail('Invalid username or password.',401);
  await env.BUCKET.delete(key);
  return json({ok:true},200,{'Set-Cookie':`__Host-go1=${await issueSession(env)}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=28800`});
}
let jwks={at:0,keys:[]};
export async function validatePublisher(req,env,fetcher=fetch){
  try{
    const token=req.headers.get('authorization')?.replace(/^Bearer /,'');if(!token||token.length>16000)fail('Publisher authorization required.',401);
    const parts=token.split('.');if(parts.length!==3)fail('Invalid publisher token.',401);
    const [h,p,s]=parts,header=parse64(h),c=parse64(p),now=Date.now()/1000;
    if(header.alg!=='RS256'||typeof header.kid!=='string')fail('Invalid publisher signature.',401);
    if(c.iss!=='https://token.actions.githubusercontent.com'||c.aud!==env.PORTAL_ORIGIN||c.sub!==`repo:${REPO}:ref:refs/heads/main`||c.repository_id!==REPO_ID||c.repository!==REPO||c.ref!=='refs/heads/main'||c.workflow_ref!==`${REPO}/.github/workflows/macos-build.yml@refs/heads/main`||!['push','workflow_dispatch'].includes(c.event_name)||!Number.isFinite(c.exp)||c.exp<now||c.exp>now+900||!Number.isFinite(c.nbf)||c.nbf>now+30||!/^\d{1,20}$/.test(c.run_id)||!/^\d{1,5}$/.test(c.run_attempt)||!/^([a-f0-9]{40}|[a-f0-9]{64})$/.test(c.sha))fail('Publisher is not authorized for this build.',403);
    if(Date.now()-jwks.at>300000||!jwks.keys.some(k=>k.kid===header.kid)){const r=await fetcher('https://token.actions.githubusercontent.com/.well-known/jwks');if(!r.ok)fail('Could not verify publisher.',503);jwks={at:Date.now(),keys:(await r.json()).keys||[]};}
    const jwk=jwks.keys.find(k=>k.kid===header.kid);if(!jwk)fail('Unknown publisher key.',401);
    const key=await crypto.subtle.importKey('jwk',jwk,{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['verify']);
    if(!await crypto.subtle.verify('RSASSA-PKCS1-v1_5',key,un64(s),enc.encode(h+'.'+p)))fail('Invalid publisher signature.',401);
    return c;
  }catch(e){if(e.status)throw e;fail('Invalid publisher token.',401);}
}
const identity=c=>`${String(99999999999999999999n-BigInt(c.run_id)).padStart(20,'0')}-${c.run_attempt}`;
function pageState(req){
  const cursor=new URL(req.url).searchParams.get('cursor');if(!cursor)return{r2:null,gh:1};
  try{if(cursor.length>3000)throw Error();const state=parse64(cursor);
    if(!state||!(state.r2===false||state.r2===null||typeof state.r2==='string'&&state.r2.length<=2048)||!(state.gh===false||Number.isInteger(state.gh)&&state.gh>=1&&state.gh<=10000))throw Error();
    return state;
  }catch{fail('Invalid history cursor.');}
}
const nextCursor=state=>state.r2===false&&state.gh===false?null:b64(enc.encode(JSON.stringify(state)));
async function records(env,prefix,cursor=null){if(cursor===false)return{items:[],next:false};const page=await env.BUCKET.list({prefix,limit:60,...(cursor?{cursor}:{})});return{items:(await Promise.all(page.objects.map(async x=>{const o=await env.BUCKET.get(x.key);return o?o.json():null;}))).filter(Boolean),next:page.truncated?page.cursor:false};}
const ghCache=new Map();
export async function github(path,env,fetcher=fetch){
  // R2 shares the cache across Worker instances. One open dashboard must not
  // spend GitHub's public API quota on every browser refresh.
  const ttl=path.startsWith('/releases')?900000:path.includes('/jobs?')?3600000:120000;
  const key='github-cache/'+encodeURIComponent(path);
  let old=ghCache.get(path);
  if(!old){const stored=await env.BUCKET.get(key);if(stored)old=await stored.json();}
  if(!old&&historySnapshot.data[path])old={at:Date.parse(historySnapshot.capturedAt),data:historySnapshot.data[path],snapshot:true};
  if(old&&!old.snapshot&&Date.now()-old.at<(old.active?120000:ttl)){ghCache.set(path,old);return old.data;}
  try{
    const r=await fetcher('https://api.github.com/repos/'+REPO+path,{headers:{Accept:'application/vnd.github+json','User-Agent':'GO1-Release-Desk','X-GitHub-Api-Version':'2022-11-28'},signal:AbortSignal.timeout(15000)});
    if(!r.ok)throw new Error('GitHub history is temporarily unavailable (HTTP '+r.status+').');
    const data=await r.json();
    // Active job steps change quickly; completed job history can be cached longer.
    const active=Array.isArray(data.jobs)&&data.jobs.some(j=>j.status!=='completed');
    const record={at:Date.now(),data,...(active?{active:true}:{})};
    ghCache.set(path,record);await env.BUCKET.put(key,JSON.stringify(record));return data;
  }catch(error){
    if(old&&(old.snapshot||Date.now()-old.at<86400000)){const data=Array.isArray(old.data)?[...old.data]:{...old.data};data.__go1Stale=true;data.__go1CachedAt=new Date(old.at).toISOString();return data;}
    throw new Error('GitHub history is temporarily unavailable.');
  }
}
async function releases(env,state){
 const current=await records(env,'versions/',state.r2);let historical=[],warning=null,gh=state.gh;
 if(gh!==false)try{const data=await github('/releases?per_page=30'+(gh>1?'&page='+gh:''),env);
  if(data.__go1Stale)warning='GitHub is unavailable. Showing release history saved '+data.__go1CachedAt+'.';
  historical=data.flatMap(r=>r.assets.filter(a=>a.name.endsWith('.dmg')).map(a=>({id:'legacy-'+a.id,version:r.tag_name,filename:a.name,bytes:a.size,publishedAt:r.published_at,sha256:a.digest?.replace(/^sha256:/,'')||null,legacy:true,bundledSpeech:false,notarized:false})));
  gh=data.length===30?gh+1:false;
 }catch(e){warning=e.message;}
 return{versions:[...current.items,...historical].sort((a,b)=>b.publishedAt.localeCompare(a.publishedAt)).map(({key,...v})=>({...v,download:'/api/download/'+v.id})),warning,nextCursor:nextCursor({r2:current.next,gh})};
}
async function builds(env,state){
 const saved=await records(env,'builds/',state.r2);let runs=[],warning=null,gh=state.gh;
 if(gh!==false)try{const data=await github('/actions/workflows/macos-build.yml/runs?per_page=30'+(gh>1?'&page='+gh:''),env);
  if(data.__go1Stale)warning='GitHub is unavailable. Showing workflow history saved '+data.__go1CachedAt+'.';
  runs=data.workflow_runs.map(r=>({id:String(r.id),attempt:String(r.run_attempt),title:r.display_title,status:r.conclusion||r.status,sha:r.head_sha,branch:r.head_branch,createdAt:r.created_at,url:r.html_url}));
  gh=data.workflow_runs.length===30?gh+1:false;
 }catch(e){warning=e.message;}
 const merged=runs.map(r=>({...r,...saved.items.find(s=>s.id===r.id&&s.attempt===r.attempt)}));for(const item of saved.items)if(!merged.some(r=>r.id===item.id&&r.attempt===item.attempt))merged.push(item);
 return{builds:merged.sort((a,b)=>b.createdAt.localeCompare(a.createdAt)),warning,nextCursor:nextCursor({r2:saved.next,gh})};
}
async function publish(req,env,path){
  const c=await validatePublisher(req,env),id=identity(c),staging='staging/'+id+'.json';
  if(path==='/api/ci/report'&&req.method==='POST'){
    const b=await readJson(req);if(!['building','success','failure','cancelled'].includes(b.status))fail('Invalid build state.');
    const record={id:c.run_id,attempt:c.run_attempt,status:b.status,sha:c.sha,branch:'main',version:String(b.version||'').slice(0,60),title:String(b.title||'macOS packaged build').slice(0,180),createdAt:new Date().toISOString(),url:`https://github.com/${REPO}/actions/runs/${c.run_id}`,error:String(b.error||'').slice(0,14000),steps:Array.isArray(b.steps)?b.steps.slice(0,50).map(s=>({name:String(s.name||'').slice(0,180),status:String(s.status||'').slice(0,30),error:String(s.error||'').slice(0,2000)})):[]};
    await env.BUCKET.put('builds/'+id+'.json',JSON.stringify(record));return json({ok:true});
  }
  if(path==='/api/ci/upload'&&req.method==='POST'){
    const b=await readJson(req);if(!/^GO1[-\w.]+\.dmg$/.test(b.filename)||!Number.isSafeInteger(b.bytes)||b.bytes<1024||b.bytes>1024*1024*1024||!/^[a-f0-9]{64}$/.test(b.sha256)||!/^\d+\.\d+\.\d+$/.test(b.version))fail('Invalid release manifest.');
    if(b.smokeStatus!=='passed')fail('Only a verified packaged build can be published.');
    const prev=await env.BUCKET.get(staging);if(prev){const old=await prev.json();try{await env.BUCKET.resumeMultipartUpload(old.key,old.uploadId).abort();}catch{}}
    const key='dmgs/'+id+'/'+b.filename,upload=await env.BUCKET.createMultipartUpload(key,{httpMetadata:{contentType:'application/x-apple-diskimage'},customMetadata:{sha256:b.sha256}});
    await env.BUCKET.put(staging,JSON.stringify({key,uploadId:upload.uploadId,bytes:b.bytes,sha256:b.sha256,filename:b.filename,version:b.version,notarized:b.notarized===true}));return json({uploadId:upload.uploadId});
  }
  const part=path.match(/^\/api\/ci\/part\/(\d{1,4})$/);
  if(part&&req.method==='PUT'){
    const obj=await env.BUCKET.get(staging);if(!obj)fail('No active upload.',404);const state=await obj.json();
    const number=Number(part[1]),length=Number(req.headers.get('content-length'));if(number<1||number>128||!Number.isInteger(length)||length<1||length>8*1024*1024)fail('Invalid upload part.');
    return json(await env.BUCKET.resumeMultipartUpload(state.key,state.uploadId).uploadPart(number,req.body));
  }
  if(path==='/api/ci/complete'&&req.method==='POST'){
    const obj=await env.BUCKET.get(staging);if(!obj)fail('No active upload.',404);const state=await obj.json(),{parts}=await readJson(req);
    if(!Array.isArray(parts)||!parts.length||parts.length>128||parts.some((p,i)=>p.partNumber!==i+1||typeof p.etag!=='string'))fail('Invalid part list.');
    await env.BUCKET.resumeMultipartUpload(state.key,state.uploadId).complete(parts);const head=await env.BUCKET.head(state.key);
    if(!head||head.size!==state.bytes){await env.BUCKET.delete(state.key);fail('Uploaded size does not match the build manifest.');}
    const record={id,version:'v'+state.version+' · build '+c.run_id,filename:state.filename,bytes:state.bytes,sha256:state.sha256,key:state.key,notarized:state.notarized,bundledSpeech:true,publishedAt:new Date().toISOString(),sha:c.sha};
    await env.BUCKET.put('versions/'+id+'.json',JSON.stringify(record));await env.BUCKET.delete(staging);return json({ok:true,id});
  }
  fail('Unknown publisher operation.',404);
}
async function download(req,env,id){
  if(/^legacy-\d+$/.test(id)){
    const asset=await github('/releases/assets/'+id.slice(7),env);if('legacy-'+asset.id!==id||!asset.name?.endsWith('.dmg')||!asset.browser_download_url?.startsWith('https://github.com/'+REPO+'/releases/download/'))fail('Version not found.',404);
    // Historical assets were already public; authenticated redirect lets the browser
    // download directly from GitHub, without proxying a large file through the Worker.
    return Response.redirect(asset.browser_download_url,302);
  }
  if(!/^\d{20}-\d{1,5}$/.test(id))fail('Version not found.',404);const manifest=await env.BUCKET.get('versions/'+id+'.json');if(!manifest)fail('Version not found.',404);const v=await manifest.json();
  if(env.BUCKET.signedDownload)return Response.redirect(await env.BUCKET.signedDownload(v.key,v.filename),302);
  const file=await env.BUCKET.get(v.key,req.headers.has('range')?{range:req.headers}:{});if(!file)fail('File unavailable.',404);
  const headers=new Headers({'Content-Type':'application/x-apple-diskimage','Content-Disposition':`attachment; filename="${v.filename}"`,'Accept-Ranges':'bytes','ETag':file.httpEtag,'X-Checksum-SHA256':v.sha256});let status=200;
  if(file.range){status=206;headers.set('Content-Range',`bytes ${file.range.offset}-${file.range.offset+file.range.length-1}/${file.size}`);headers.set('Content-Length',String(file.range.length));}else headers.set('Content-Length',String(file.size));
  return new Response(req.method==='HEAD'?null:file.body,{status,headers});
}
async function route(req,env){const path=new URL(req.url).pathname;
  if(path==='/admin'||path==='/admin.js'||path.startsWith('/api/admin/')||path.startsWith('/api/device/')||path.startsWith('/api/ai/')){const response=await handleAi(req,env,{login,authenticated,json,fail,readJson,sameOrigin});if(response)return response;}
  if(path==='/health')return json({ok:true});
  if(path==='/app.css')return new Response(CSS,{headers:{'Content-Type':'text/css'}});
  if(path==='/app.js')return new Response(CLIENT,{headers:{'Content-Type':'text/javascript'}});
  if(path==='/marketing.css')return new Response(MARKETING_CSS,{headers:{'Content-Type':'text/css'}});
  if(path==='/marketing.js')return new Response(MARKETING_JS,{headers:{'Content-Type':'text/javascript'}});
  if(path==='/'&&req.method==='GET')return new Response(LANDING,{headers:{'Content-Type':'text/html'}});
  if(path==='/downloads'&&req.method==='GET')return new Response(HTML,{headers:{'Content-Type':'text/html'}});
  if(path==='/api/login'&&req.method==='POST'){if(env.ACCOUNT_AUTH)fail('Use email or phone verification at /account.',403);return login(req,env);}
  if(path.startsWith('/api/ci/'))return publish(req,env,path);
  if(!(env.ACCOUNT_AUTH?await env.ACCOUNT_AUTH(req):await authenticated(req,env)))fail('Sign in with an approved account to continue.',401);
  if(path==='/api/logout'&&req.method==='POST'){sameOrigin(req);return json({ok:true},200,{'Set-Cookie':'__Host-go1=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0'});}
  if(path==='/api/session'&&req.method==='GET')return json({username:env.ACCOUNT_PROFILE?((await env.ACCOUNT_PROFILE(req))?.email||'Member'):env.LOGIN_USER});
  if(!['GET','HEAD'].includes(req.method))fail('Method not allowed.',405);
  if(path==='/api/releases')return json(await releases(env,pageState(req)));
  if(path==='/api/builds')return json(await builds(env,pageState(req)));
  const jobs=path.match(/^\/api\/builds\/(\d{1,20})\/jobs$/);
  if(jobs){const r=await github('/actions/runs/'+jobs[1]+'/jobs?per_page=30',env);return json({jobs:r.jobs.map(j=>({name:j.name,status:j.conclusion||j.status,steps:j.steps.map(s=>({name:s.name,status:s.conclusion||s.status})),url:j.html_url}))});}
  if(path.startsWith('/api/download/'))return download(req,env,path.slice('/api/download/'.length));
  fail('Not found.',404);
}
export default{async fetch(req,env){let r;try{r=await route(req,env);}catch(e){r=json({error:e.status?e.message:'The release service is temporarily unavailable. Please try again.'},e.status||503);}const h=new Headers(r.headers);h.set('Cache-Control','private, no-store');h.set('X-Content-Type-Options','nosniff');h.set('Referrer-Policy','no-referrer');h.set('X-Frame-Options','DENY');h.set('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");return new Response(r.body,{status:r.status,headers:h});}};
