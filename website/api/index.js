import {redisBucket} from '../server/redis-bucket.js';
import {accountService} from '../server/accounts.js';
import {ACCOUNT_HTML,ACCOUNT_JS,USERS_HTML,USERS_JS,ACCOUNT_CSS} from '../server/account-ui.js';
import worker from '../worker/index.js';
import {bucket} from '../server/bucket.js';
import {allow} from '../server/limits.js';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
let storage;
export default async function handler(req,res){
 const cancellation=new AbortController();res.once('close',()=>cancellation.abort());req.once('aborted',()=>cancellation.abort());
 try{
 const env=process.env;if(!env.PORTAL_ORIGIN)throw Error('Missing origin');
 const url=new URL(req.url,env.PORTAL_ORIGIN),headers=new Headers();if(url.origin!==new URL(env.PORTAL_ORIGIN).origin)throw Error('Invalid request origin');
 for(const [key,value] of Object.entries(req.headers))if(value!==undefined)headers.set(key,Array.isArray(value)?value.join(','):value);
 // Vercel overwrites x-vercel-forwarded-for; never trust client cf-connecting-ip.
 const ip=req.headers['x-vercel-forwarded-for'];if(!ip||typeof ip!=='string')throw Error('Missing trusted client identity');headers.set('cf-connecting-ip',ip.split(',')[0].trim());
 if(url.pathname.startsWith('/api/')){const limited=await allow(env,ip,url.pathname);if(!limited.allowed){res.setHeader('Retry-After',String(limited.retryAfter));res.statusCode=429;res.setHeader('Content-Type','application/json');return res.end(JSON.stringify({error:'Too many requests. Try again later.'}));}}
 if(url.pathname.startsWith('/api/ci/')&&url.pathname!=='/api/ci/report'){res.statusCode=503;return res.end('Vercel multipart publishing is not enabled. Use the existing release publisher.');}
 const limit=url.pathname==='/api/ai/generate'?3*1024*1024:24000;let size=0;const chunks=[];
 if(req.body!==undefined){const body=Buffer.isBuffer(req.body)?req.body:Buffer.from(typeof req.body==='string'?req.body:JSON.stringify(req.body));size=body.length;chunks.push(body);}else for await(const chunk of req){size+=chunk.length;if(size>limit)break;chunks.push(chunk);}
 if(size>limit){res.statusCode=413;return res.end('Request too large');}
 storage ||= env.S3_BUCKET?bucket(env):redisBucket(env);const request=new Request(url,{method:req.method,headers,signal:cancellation.signal,...(!['GET','HEAD'].includes(req.method)?{body:Buffer.concat(chunks)}:{})});
 const accounts=accountService(env);
 const pages={'/account.css':[ACCOUNT_CSS,'text/css'],'/account':[ACCOUNT_HTML,'text/html'],'/account.js':[ACCOUNT_JS,'text/javascript'],'/members':[USERS_HTML,'text/html'],'/members.js':[USERS_JS,'text/javascript']};
 const page=pages[url.pathname];
 const response=url.pathname==='/downloads'&&req.method==='GET'&&!await accounts.authorized(request)?Response.redirect(new URL('/account',url),302):page&&req.method==='GET'?new Response(page[0],{headers:{'Content-Type':page[1]}}):await accounts.route(request)||await worker.fetch(request,{...env,BUCKET:storage,ACCOUNT_AUTH:accounts.authorized,ACCOUNT_PROFILE:accounts.principal});
 res.setHeader('Cache-Control','private, no-store');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('X-Frame-Options','DENY');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");res.statusCode=response.status;for(const [key,value] of response.headers)res.setHeader(key,value);
 if(response.body)await pipeline(Readable.fromWeb(response.body),res);else res.end();
 }catch{if(res.headersSent||res.destroyed)return res.destroy();res.statusCode=503;res.setHeader('Cache-Control','no-store');res.end('Service temporarily unavailable');}
}
