import {createHmac} from 'node:crypto';
const LUA="local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],ARGV[1]) end; return n";
export function policy(path){if(/login|otp|register/.test(path))return{group:'authentication',limit:10,seconds:900};if(path.startsWith('/api/ai/'))return{group:'ai',limit:30,seconds:60};return{group:'api',limit:120,seconds:60};}
export async function allow(env,ip,path,fetcher=fetch){
 if(!env.REDIS_REST_URL||!env.REDIS_REST_TOKEN||!env.RATE_LIMIT_SECRET)throw Error('Rate limiting is not configured');
 const p=policy(path),key='go1:limit:'+p.group+':'+createHmac('sha256',env.RATE_LIMIT_SECRET).update(ip).digest('hex');
 const r=await fetcher(env.REDIS_REST_URL,{method:'POST',headers:{Authorization:'Bearer '+env.REDIS_REST_TOKEN,'Content-Type':'application/json'},body:JSON.stringify(['EVAL',LUA,1,key,p.seconds]),signal:AbortSignal.timeout(3000)});
 if(!r.ok)throw Error('Rate limiter unavailable');const value=await r.json();if(value.error||!Number.isInteger(value.result))throw Error('Rate limiter unavailable');return{allowed:value.result<=p.limit,retryAfter:p.seconds};
}
