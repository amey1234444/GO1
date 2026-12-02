// Metadata-only storage for a no-object-storage deployment. Installers stay on GitHub Releases.
export function redisBucket(env,fetcher=fetch){
 const command=async(...args)=>{const r=await fetcher(env.REDIS_REST_URL,{method:'POST',headers:{Authorization:'Bearer '+env.REDIS_REST_TOKEN,'Content-Type':'application/json'},body:JSON.stringify(args),signal:AbortSignal.timeout(5000)});if(!r.ok)throw Error('Storage unavailable');const d=await r.json();if(d.error)throw Error('Storage unavailable');return d.result;};
 return{
 async get(key){const raw=await command('GET','go1:object:'+key);return raw===null?null:{json:async()=>JSON.parse(raw),body:raw,size:Buffer.byteLength(raw)};},
 async put(key,value){if(typeof value!=='string'||Buffer.byteLength(value)>1024*1024)throw Error('Metadata storage accepts JSON up to 1 MiB');const ttl=key.startsWith('limits/')?900:key.startsWith('cache/')?86400:null;return command('SET','go1:object:'+key,value,...(ttl?['EX',ttl]:[]));},
 async delete(key){return command('DEL','go1:object:'+key);},
 async list({prefix='',limit=50,cursor='0'}={}){const [next,keys]=await command('SCAN',cursor||'0','MATCH','go1:object:'+prefix+'*','COUNT',Math.min(limit,100));return{objects:keys.map(key=>({key:key.slice('go1:object:'.length)})),truncated:next!=='0',cursor:next};}
 };
}
