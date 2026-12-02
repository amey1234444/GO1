// Provider adapters run only on the server. No API key reaches a desktop client.
export const PROVIDERS = Object.freeze({
  openai: { label:'OpenAI', baseUrl:'https://api.openai.com/v1', protocol:'openai' },
  groq: { label:'Groq', baseUrl:'https://api.groq.com/openai/v1', protocol:'openai' },
  openrouter: { label:'OpenRouter', baseUrl:'https://openrouter.ai/api/v1', protocol:'openai' },
  gemini: { label:'Google Gemini', baseUrl:'https://generativelanguage.googleapis.com/v1beta/openai', protocol:'openai' },
  anthropic: { label:'Anthropic Claude', baseUrl:'https://api.anthropic.com/v1', protocol:'anthropic' },
  custom: { label:'Custom OpenAI-compatible', baseUrl:'', protocol:'openai' }
});
export function normalizeProvider(input) {
  if(!input || !Object.hasOwn(PROVIDERS,input.provider))throw new Error('Select a supported provider.');
  const preset=PROVIDERS[input.provider];
  const url=new URL(preset.baseUrl || input.baseUrl);
  if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash||url.port||url.hostname==='localhost'||url.hostname.endsWith('.local')||/^\d+\.\d+\.\d+\.\d+$/.test(url.hostname)||url.hostname.includes(':'))throw new Error('Use a public HTTPS API base URL without credentials, query parameters or a port.');
  const model=value=>{if(typeof value!=='string'||!value.trim()||value.length>150||/[\r\n\x00-\x1f]/.test(value))throw new Error('Enter the exact model ID supported by your provider.');return value.trim();};
  return {provider:input.provider,baseUrl:url.href.replace(/\/$/,''),model:model(input.model),visionModel:input.visionModel?model(input.visionModel):'',enabled:input.enabled===true,allowImages:input.allowImages===true};
}
export async function generateProviderText({config,apiKey,messages,imageBase64,signal,onChunk=()=>{},fetchImpl=fetch,timeoutMs=180000}) {
  const controller=new AbortController(), abort=()=>controller.abort(signal?.reason||new Error('Request cancelled.'));
  if(signal?.aborted)abort();else signal?.addEventListener('abort',abort,{once:true});
  const timer=setTimeout(()=>controller.abort(new Error('AI provider timed out.')),timeoutMs);
  let reader,response;
  const stopRead=()=>{if(reader)void reader.cancel().catch(()=>{});};controller.signal.addEventListener('abort',stopRead,{once:true});
  try{
    const anthropic=PROVIDERS[config.provider].protocol==='anthropic';
    const model=imageBase64?(config.visionModel||config.model):config.model;
    if(imageBase64&&!config.allowImages)throw new Error('Image requests are disabled by the administrator.');
    const copied=messages.map(m=>({...m}));
    if(imageBase64){const last=copied[copied.length-1];last.content=anthropic?[{type:'text',text:last.content},{type:'image',source:{type:'base64',media_type:'image/png',data:imageBase64}}]:[{type:'text',text:last.content},{type:'image_url',image_url:{url:'data:image/png;base64,'+imageBase64}}];}
    const body=anthropic?{model,stream:true,max_tokens:1200,system:copied.filter(m=>m.role==='system').map(m=>m.content).join('\n'),messages:copied.filter(m=>m.role!=='system')}:{model,stream:true,messages:copied,...(config.provider==='openai'?{max_completion_tokens:1600}:{max_tokens:1200})};
    const headers=anthropic?{'Content-Type':'application/json','x-api-key':apiKey,'anthropic-version':'2023-06-01'}:{'Content-Type':'application/json',Authorization:'Bearer '+apiKey};
    try{response=await fetchImpl(config.baseUrl+(anthropic?'/messages':'/chat/completions'),{method:'POST',headers,body:JSON.stringify(body),redirect:'error',signal:controller.signal});}
    catch{controller.signal.throwIfAborted();throw new Error('Could not reach the configured AI provider.');}
    // Do not forward arbitrary provider error bodies, which may echo credentials/prompts.
    if(!response.ok)throw new Error(`AI provider returned HTTP ${response.status}. Check the admin model, API key, quota and provider access.`);
    if(!response.body?.getReader)throw new Error('AI provider returned no stream.');
    controller.signal.throwIfAborted();reader=response.body.getReader();
    const decoder=new TextDecoder();let buffer='',eventLines=[],answer='',complete=false,finish='',bytes=0;
    const dispatch=()=>{
      if(!eventLines.length)return;const payload=eventLines.join('\n');eventLines=[];
      if(payload==='[DONE]'){complete=true;return;}
      let event;try{event=JSON.parse(payload);}catch{throw new Error('Invalid stream from AI provider.');}
      if(event.error||event.type==='error')throw new Error('AI provider reported a stream error. Check its service and quota.');
      let delta='';
      if(anthropic){if(event.type==='content_block_delta'&&event.delta?.type==='text_delta')delta=event.delta.text||'';if(event.type==='message_delta')finish=event.delta?.stop_reason||'';if(event.type==='message_stop')complete=true;}
      else{delta=event.choices?.[0]?.delta?.content||'';if(event.choices?.[0]?.finish_reason)finish=event.choices[0].finish_reason;}
      if(typeof delta==='string'&&delta){answer+=delta;if(answer.length>24000)throw new Error('AI answer exceeded its size limit.');onChunk(delta);}
    };
    const line=value=>{if(value.endsWith('\r'))value=value.slice(0,-1);if(!value){dispatch();return;}if(value.startsWith('data:'))eventLines.push(value.slice(5).replace(/^ /,''));};
    while(!complete){const {done,value}=await reader.read();controller.signal.throwIfAborted();if(done){buffer+=decoder.decode();if(buffer)line(buffer);dispatch();break;}bytes+=value.byteLength;if(bytes>2_000_000)throw new Error('AI stream exceeded its size limit.');buffer+=decoder.decode(value,{stream:true});let end;while((end=buffer.indexOf('\n'))!==-1){line(buffer.slice(0,end));buffer=buffer.slice(end+1);}}
    if(!complete)throw new Error('AI connection ended before the response completed.');
    if(['length','max_tokens'].includes(finish))throw new Error('AI response reached its token limit. Ask a shorter question.');
    if(!['stop','end_turn','stop_sequence'].includes(finish))throw new Error('AI provider did not finish with a supported text answer.');
    if(!answer.trim())throw new Error('AI provider returned an empty response.');
    return answer.trim();
  }finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);controller.signal.removeEventListener('abort',stopRead);if(reader){try{await reader.cancel();}catch{}reader.releaseLock();}else{try{await response?.body?.cancel();}catch{}}}
}
