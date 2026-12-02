'use strict';
const PORTAL_ORIGIN = 'https://go1-release-desk.velvetywoodpecker16.chatgpt.site';
class CloudClient {
  constructor({fetchImpl=fetch}={}) { this.fetchImpl=fetchImpl; this.token=null; this.origin=PORTAL_ORIGIN; }
  signOut(){this.token=null;}
  async connect(origin,code,signal){
    let url;try{url=new URL(origin);}catch{throw new Error('Enter the HTTPS address of your GO1 website.');}
    if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash||url.pathname!=='/')throw new Error('Use an HTTPS website origin without a path.');
    if(!/^[a-f0-9]{48}$/.test(code||''))throw new Error('Create a new connection code on your approved website account.');
    const response=await this.fetchImpl(url.origin+'/api/accounts/device-redeem',{method:'POST',headers:{'Content-Type':'application/json',Origin:url.origin},body:JSON.stringify({code}),redirect:'error',signal:signal||AbortSignal.timeout(15000)});
    const data=await response.json();if(!response.ok)throw new Error(data.error||'Connection failed.');
    if(!/^u_[a-f0-9]{64}$/.test(data.token||''))throw new Error('Invalid connection response.');
    signal?.throwIfAborted();this.origin=url.origin;this.token=data.token;return {signedIn:true};
  }
  async login(username,password,signal){
    if(typeof username!=='string'||typeof password!=='string'||username.length>160||!password||password.length>256)throw new Error('Enter your GO1 username and password.');
    const response=await this.fetchImpl(PORTAL_ORIGIN+'/api/device/login',{method:'POST',headers:{'Content-Type':'application/json',Origin:PORTAL_ORIGIN},body:JSON.stringify({username,password}),redirect:'error',signal:signal||AbortSignal.timeout(15000)});
    const data=await response.json();if(!response.ok)throw new Error(data.error||'GO1 sign-in failed.');
    if(typeof data.token!=='string'||data.token.length>4096)throw new Error('Invalid GO1 sign-in response.');
    signal?.throwIfAborted();this.origin=PORTAL_ORIGIN;this.token=data.token;
    return {signedIn:true};
  }
  async policy(){
    if(!this.token||this.origin===PORTAL_ORIGIN)return null;
    const r=await this.fetchImpl(this.origin+'/api/accounts/policy',{headers:{Authorization:'Bearer '+this.token},redirect:'error',signal:AbortSignal.timeout(10000)});
    if(!r.ok)throw new Error('Device policy unavailable.');return (await r.json()).policy;
  }
  async status(){
    if(!this.token)return {signedIn:false,enabled:false};
    const response=await this.fetchImpl(this.origin+'/api/ai/status',{headers:{Authorization:'Bearer '+this.token},redirect:'error',signal:AbortSignal.timeout(15000)});
    if(response.status===401){this.signOut();return {signedIn:false,enabled:false};}
    const data=await response.json();if(!response.ok)throw new Error(data.error||'Cloud AI status unavailable.');return {...data,signedIn:true};
  }
  async generate({messages,imageBase64,signal,onChunk=()=>{},timeoutMs=210000}){
    if(!this.token)throw new Error('Sign in under Settings → Cloud AI to use the administrator’s provider.');
    const controller=new AbortController(),cancel=()=>controller.abort(signal?.reason||new Error('AI request cancelled.'));
    if(signal?.aborted)cancel();else signal?.addEventListener('abort',cancel,{once:true});
    const timer=setTimeout(()=>controller.abort(new Error('Cloud AI timed out.')),timeoutMs);let reader,response;
    const stopRead=()=>{if(reader)void reader.cancel().catch(()=>{});};controller.signal.addEventListener('abort',stopRead,{once:true});
    try{
      response=await this.fetchImpl(this.origin+'/api/ai/generate',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+this.token},body:JSON.stringify({messages,...(imageBase64?{imageBase64}:{})}),redirect:'error',signal:controller.signal});
      if(!response.ok){if(response.status===401)this.signOut();const data=await response.json().catch(()=>({}));throw new Error(data.error||`Cloud AI returned HTTP ${response.status}.`);}
      if(!response.body?.getReader)throw new Error('Cloud AI returned no stream.');controller.signal.throwIfAborted();reader=response.body.getReader();
      const decoder=new TextDecoder();let pending='',answer='',done=false,bytes=0;
      const consume=line=>{if(!line.trim())return;let item;try{item=JSON.parse(line);}catch{throw new Error('Invalid cloud response.');}if(item.error)throw new Error(String(item.error));if(typeof item.delta==='string'){answer+=item.delta;if(answer.length>24000)throw new Error('Cloud answer exceeded its size limit.');onChunk(item.delta);}if(item.done===true)done=true;};
      while(!done){const part=await reader.read();controller.signal.throwIfAborted();if(part.done){pending+=decoder.decode();consume(pending);break;}bytes+=part.value.byteLength;if(bytes>1_000_000)throw new Error('Cloud stream exceeded its size limit.');pending+=decoder.decode(part.value,{stream:true});let pos;while((pos=pending.indexOf('\n'))!==-1){consume(pending.slice(0,pos));pending=pending.slice(pos+1);}}
      if(!done||!answer.trim())throw new Error('Cloud AI did not complete a text answer.');return answer.trim();
    }finally{clearTimeout(timer);signal?.removeEventListener('abort',cancel);controller.signal.removeEventListener('abort',stopRead);if(reader){try{await reader.cancel();}catch{}reader.releaseLock();}else{try{await response?.body?.cancel();}catch{}}}
  }
}
module.exports={CloudClient,PORTAL_ORIGIN};
