import test from 'node:test';
import assert from 'node:assert/strict';
import worker,{passwordHash,issueSession,authenticated,validatePublisher,github} from '../worker/index.js';
class Bucket {
  files=new Map();
  async put(key,value){this.files.set(key,value);}
  async get(key){const v=this.files.get(key);return v===undefined?null:{json:async()=>JSON.parse(v),body:v,size:v.length,httpEtag:'"test"'};}
  async delete(key){this.files.delete(key);}
  async list({prefix}){return{objects:[...this.files.keys()].filter(k=>k.startsWith(prefix)).map(key=>({key}))};}
}
const origin='https://portal.example';
const env={LOGIN_USER:'tester',PASSWORD_SALT:'test-salt',PASSWORD_HASH:await passwordHash('test-password','test-salt'),SESSION_SECRET:'test-only-secret-with-at-least-thirty-two-characters',PORTAL_ORIGIN:origin,BUCKET:new Bucket()};
const req=(path,init={})=>new Request(origin+path,init);
const login=(password='test-password',requestOrigin=origin)=>worker.fetch(req('/api/login',{method:'POST',headers:{Origin:requestOrigin,'Content-Type':'application/json'},body:JSON.stringify({username:'tester',password})}),env);
test('all release, history, diagnostic and download endpoints require server authentication',async()=>{
 for(const path of ['/api/releases','/api/builds','/api/builds/123/jobs','/api/download/legacy-123','/api/download/99999999999999999876-1'])assert.equal((await worker.fetch(req(path),env)).status,401,path);
});
test('login validates credentials and issues a secure HttpOnly cookie',async()=>{
 assert.equal((await login('wrong')).status,401);const response=await login();assert.equal(response.status,200);const cookie=response.headers.get('set-cookie');for(const s of ['HttpOnly','Secure','SameSite=Strict','Path=/'])assert.ok(cookie.includes(s));
 const session=await worker.fetch(req('/api/session',{headers:{Cookie:cookie.split(';')[0]}}),env);assert.equal(session.status,200);assert.deepEqual(await session.json(),{username:'tester'});
});
test('cross-origin login and logout are rejected',async()=>{
 assert.equal((await login('test-password','https://other.example')).status,403);
 const token=await issueSession(env);assert.equal((await worker.fetch(req('/api/logout',{method:'POST',headers:{Cookie:'__Host-go1='+token,Origin:'https://other.example'}}),env)).status,403);
});
test('tampered and expired sessions are rejected',async()=>{
 const token=await issueSession(env);assert.equal(await authenticated(req('/',{headers:{Cookie:'__Host-go1='+token}}),env),true);
 assert.equal(await authenticated(req('/',{headers:{Cookie:'__Host-go1='+token.slice(0,-4)+'AAAA'}}),env),false);
 const real=Date.now;try{Date.now=()=>real()+9*3600000;assert.equal(await authenticated(req('/',{headers:{Cookie:'__Host-go1='+token}}),env),false);}finally{Date.now=real;}
});
test('public assets do not contain secret values or browser-side credential comparisons',async()=>{
 for(const path of ['/','/app.js','/app.css']){const r=await worker.fetch(req(path),env);assert.equal(r.status,200);const body=await r.text();for(const secret of [env.SESSION_SECRET,env.PASSWORD_HASH,env.PASSWORD_SALT])assert.ok(!body.includes(secret));assert.match(r.headers.get('content-security-policy'),/frame-ancestors 'none'/);}
});
test('repeated failed logins are throttled',async()=>{
 const fresh={...env,BUCKET:new Bucket()};for(let i=0;i<10;i++){const r=await worker.fetch(req('/api/login',{method:'POST',headers:{Origin:origin},body:JSON.stringify({username:'tester',password:'wrong'})}),fresh);assert.equal(r.status,401);}
 const r=await worker.fetch(req('/api/login',{method:'POST',headers:{Origin:origin},body:'{}'}),fresh);assert.equal(r.status,429);
});
test('publisher endpoints reject missing and forged tokens',async()=>{
 for(const path of ['/api/ci/report','/api/ci/upload','/api/ci/complete'])assert.equal((await worker.fetch(req(path,{method:'POST'}),env)).status,401);
 await assert.rejects(validatePublisher(req('/api/ci/report',{headers:{Authorization:'Bearer eyJhbGciOiJub25lIn0.e30.x'}}),env),/signature/);
});
test('publisher accepts only a cryptographically signed main-branch GO1 workflow',async()=>{
 const pair=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',hash:'SHA-256',modulusLength:2048,publicExponent:new Uint8Array([1,0,1])},true,['sign','verify']);
 const jwk=await crypto.subtle.exportKey('jwk',pair.publicKey);jwk.kid='test-key';const base64=v=>Buffer.from(v).toString('base64url');
 const claims={iss:'https://token.actions.githubusercontent.com',aud:origin,sub:'repo:amey1234444/GO1:ref:refs/heads/main',repository:'amey1234444/GO1',repository_id:'1466998983',ref:'refs/heads/main',workflow_ref:'amey1234444/GO1/.github/workflows/macos-build.yml@refs/heads/main',event_name:'push',exp:Math.floor(Date.now()/1000)+300,nbf:Math.floor(Date.now()/1000)-10,run_id:'123456',run_attempt:'1',sha:'a'.repeat(40)};
 async function signed(c){const content=base64(JSON.stringify({alg:'RS256',kid:jwk.kid}))+'.'+base64(JSON.stringify(c));const sig=await crypto.subtle.sign('RSASSA-PKCS1-v1_5',pair.privateKey,new TextEncoder().encode(content));return req('/api/ci/report',{headers:{Authorization:'Bearer '+content+'.'+base64(sig)}});}
 const fetcher=async()=>({ok:true,json:async()=>({keys:[jwk]})});
 assert.equal((await validatePublisher(await signed(claims),env,fetcher)).run_id,'123456');
 for(const patch of [{ref:'refs/pull/1/merge'},{repository_id:'9876'},{aud:'https://wrong.example'},{event_name:'pull_request'},{workflow_ref:'amey1234444/GO1/.github/workflows/other.yml@refs/heads/main'}])await assert.rejects(validatePublisher(await signed({...claims,...patch}),env,fetcher),/not authorized/);
});
test('protected download streams stored bytes with a checksum and attachment disposition',async()=>{
 const id='99999999999999999876-1';const bucket=new Bucket();await bucket.put('versions/'+id+'.json',JSON.stringify({key:'dmgs/test',filename:'GO1-0.26.0.dmg',sha256:'a'.repeat(64)}));await bucket.put('dmgs/test','test-dmg');
 const token=await issueSession(env);const r=await worker.fetch(req('/api/download/'+id,{headers:{Cookie:'__Host-go1='+token}}),{...env,BUCKET:bucket});assert.equal(r.status,200);assert.equal(await r.text(),'test-dmg');assert.match(r.headers.get('content-disposition'),/attachment/);assert.equal(r.headers.get('x-checksum-sha256'),'a'.repeat(64));
});

class MultipartBucket extends Bucket {
  uploads=new Map();
  async head(key){const v=this.files.get(key);return v===undefined?null:{size:v.length};}
  async createMultipartUpload(key){const uploadId=crypto.randomUUID();this.uploads.set(uploadId,{key,parts:new Map()});return{uploadId};}
  resumeMultipartUpload(key,id){
    const state=this.uploads.get(id);assert.equal(state.key,key);
    return {
      uploadPart:async(number,stream)=>{const bytes=new Uint8Array(await new Response(stream).arrayBuffer());state.parts.set(number,bytes);return{partNumber:number,etag:'part-'+number};},
      complete:async(parts)=>{const buffers=parts.map(p=>{assert.equal(p.etag,'part-'+p.partNumber);return state.parts.get(p.partNumber);});this.files.set(key,Buffer.concat(buffers));this.uploads.delete(id);},
      abort:async()=>{this.uploads.delete(id);}
    };
  }
}
test('signed CI publishes complete uploads only and reports failures behind authentication',async()=>{
 const pair=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',hash:'SHA-256',modulusLength:2048,publicExponent:new Uint8Array([1,0,1])},true,['sign','verify']);
 const jwk=await crypto.subtle.exportKey('jwk',pair.publicKey);jwk.kid='multipart-key';const b64=v=>Buffer.from(v).toString('base64url');
 const claims={iss:'https://token.actions.githubusercontent.com',aud:origin,sub:'repo:amey1234444/GO1:ref:refs/heads/main',repository:'amey1234444/GO1',repository_id:'1466998983',ref:'refs/heads/main',workflow_ref:'amey1234444/GO1/.github/workflows/macos-build.yml@refs/heads/main',event_name:'push',exp:Math.floor(Date.now()/1000)+300,nbf:Math.floor(Date.now()/1000)-10,run_id:'123457',run_attempt:'1',sha:'b'.repeat(40)};
 const payload=b64(JSON.stringify({alg:'RS256',kid:jwk.kid}))+'.'+b64(JSON.stringify(claims));
 const token=payload+'.'+b64(await crypto.subtle.sign('RSASSA-PKCS1-v1_5',pair.privateKey,new TextEncoder().encode(payload)));
 const bucket=new MultipartBucket(),fresh={...env,BUCKET:bucket};
 const signed=(path,body,method='POST')=>req(path,{method,headers:{Authorization:'Bearer '+token,'Content-Length':String(typeof body==='string'?Buffer.byteLength(body):body.length)},body});
 // Verify and cache the genuine test signing key without replacing production validation.
 await validatePublisher(signed('/api/ci/report','{}'),fresh,async()=>({ok:true,json:async()=>({keys:[jwk]})}));
 const call=(path,body)=>worker.fetch(signed(path,JSON.stringify(body)),fresh);
 const manifest={filename:'GO1-0.26.0-arm64.dmg',version:'0.26.0',bytes:2048,sha256:'c'.repeat(64),smokeStatus:'passed',notarized:false};
 assert.equal((await call('/api/ci/upload',{...manifest,smokeStatus:'failed'})).status,400);
 assert.equal((await call('/api/ci/upload',manifest)).status,200);
 assert.equal((await call('/api/ci/complete',{parts:[{partNumber:2,etag:'part-2'}]})).status,400);
 const part=await worker.fetch(signed('/api/ci/part/1',new Uint8Array(2048).fill(7),'PUT'),fresh);assert.equal(part.status,200);
 const completed=await call('/api/ci/complete',{parts:[await part.json()]});assert.equal(completed.status,200);const {id}=await completed.json();
 assert.equal((await worker.fetch(req('/api/download/'+id),fresh)).status,401);
 const cookie='__Host-go1='+await issueSession(fresh);
 const download=await worker.fetch(req('/api/download/'+id,{headers:{Cookie:cookie}}),fresh);assert.equal(download.status,200);assert.equal((await download.arrayBuffer()).byteLength,2048);
 assert.equal((await call('/api/ci/complete',{parts:[]})).status,404);
 // A truncated upload is deleted and never added to the release catalogue.
 assert.equal((await call('/api/ci/upload',{...manifest,filename:'GO1-0.26.0-truncated.dmg'})).status,200);
 const short=await worker.fetch(signed('/api/ci/part/1',new Uint8Array(1024),'PUT'),fresh);
 assert.equal((await call('/api/ci/complete',{parts:[await short.json()]})).status,400);
 assert.equal([...bucket.files.keys()].filter(k=>k.startsWith('versions/')).length,1);
 assert.equal([...bucket.files.keys()].filter(k=>k.includes('truncated.dmg')).length,0);
 assert.equal((await call('/api/ci/report',{status:'failure',version:'0.26.0',error:'Vision validation failed',steps:[{name:'Real vision',status:'failed'}]})).status,200);
 const stored=await bucket.get([...bucket.files.keys()].find(k=>k.startsWith('builds/')));assert.equal((await stored.json()).error,'Vision validation failed');
});

test('GitHub cache survives worker restarts and preserves stale history during upstream failure',async()=>{
 const bucket=new Bucket(),fresh={...env,BUCKET:bucket};let calls=0;
 const path='/actions/runs/cache-test/jobs?per_page=30';
 const data={jobs:[{name:'macOS',status:'completed',conclusion:'success'}]};
 await bucket.put('github-cache/'+encodeURIComponent(path),JSON.stringify({at:Date.now(),data}));
 const fetcher=async()=>{calls++;throw new Error('upstream unavailable');};
 assert.deepEqual(await github(path,fresh,fetcher),data);assert.equal(calls,0);
 const real=Date.now;
 try{Date.now=()=>real()+3600001;const stale=await github(path,fresh,fetcher);assert.equal(stale.__go1Stale,true);assert.deepEqual(stale.jobs,data.jobs);assert.equal(calls,1);}finally{Date.now=real;}
});
test('release history has a real dated fallback and never invents successful builds',async()=>{
 const data=await github('/releases?per_page=30',{...env,BUCKET:new Bucket()},async()=>({ok:false,status:403}));
 assert.ok(Array.isArray(data));assert.ok(data.length>0);assert.equal(data.__go1Stale,true);
 for(const release of data){assert.ok(release.published_at);for(const asset of release.assets)assert.match(asset.browser_download_url,/^https:\/\/github\.com\/amey1234444\/GO1\/releases\/download\//);}
});

test('release pagination reaches older storage and GitHub pages without exposing object keys',async()=>{
 const bucket=new Bucket(),local={...env,BUCKET:bucket};let requested=[];
 bucket.list=async({prefix,cursor})=>{requested.push({prefix,cursor});return{objects:[],truncated:!cursor,cursor:'older-storage'};};
 const releases=Array.from({length:30},(_,i)=>({tag_name:'v1.'+i,published_at:'2026-01-01T00:00:00Z',assets:[{id:i+1,name:'GO1.dmg',size:1000}]}));
 for(const [path,data] of [['/releases?per_page=30',releases],['/releases?per_page=30&page=2',[{...releases[0],tag_name:'v0.1',assets:[{id:99,name:'GO1-old.dmg',size:10}]}]]])await bucket.put('github-cache/'+encodeURIComponent(path),JSON.stringify({at:Date.now(),data}));
 const cookie='__Host-go1='+await issueSession(local);
 const a=await (await worker.fetch(req('/api/releases',{headers:{Cookie:cookie}}),local)).json();assert.equal(a.versions.length,30);assert.ok(a.nextCursor);assert.ok(a.versions.every(v=>!v.key));
 const b=await (await worker.fetch(req('/api/releases?cursor='+a.nextCursor,{headers:{Cookie:cookie}}),local)).json();assert.equal(b.versions[0].id,'legacy-99');assert.equal(b.nextCursor,null);assert.equal(requested[1].cursor,'older-storage');
 assert.equal((await worker.fetch(req('/api/releases?cursor=invalid',{headers:{Cookie:cookie}}),local)).status,400);
});
test('older GitHub DMG download is resolved by asset identity and remains authenticated',async()=>{
 const bucket=new Bucket(),local={...env,BUCKET:bucket};await bucket.put('github-cache/'+encodeURIComponent('/releases/assets/99'),JSON.stringify({at:Date.now(),data:{id:99,name:'GO1-old.dmg',browser_download_url:'https://github.com/amey1234444/GO1/releases/download/v0.1/GO1-old.dmg'}}));
 const r=await worker.fetch(req('/api/download/legacy-99',{headers:{Cookie:'__Host-go1='+await issueSession(local)}}),local);assert.equal(r.status,302);assert.match(r.headers.get('location'),/v0.1/);
});
test('public product page and protected download UI use separate routes and CSP-compatible assets',async()=>{
 const landing=await(await worker.fetch(req('/'),env)).text(),desk=await(await worker.fetch(req('/downloads'),env)).text();
 assert.match(landing,/marketing.js/);assert.match(desk,/loginForm/);assert.doesNotMatch(landing,/style=|onclick=/);
 for(const path of ['/marketing.js','/marketing.css'])assert.equal((await worker.fetch(req(path),env)).status,200);
});
