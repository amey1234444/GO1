'use strict';
(() => {
  let epoch=0;
  function render(status){window.GO1CloudMode=status.mode;$('aiMode').value=status.mode;
    $('aiDestination').textContent=status.mode==='cloud'?'● Offline speech · cloud AI':'● Speech & AI local';
    $('cloudStatus').textContent=status.mode==='local'?'Local Ollama selected. No cloud AI requests will be sent.':!status.signedIn?'Cloud mode selected. Sign in to request answers.':!status.enabled?'Signed in. The administrator has not enabled cloud AI yet.':`Connected: ${status.provider} · ${status.model}. Cloud requests share the context described above.`;
    if(status.mode==='cloud'){$('oaModel').value=status.visionModel||status.model||'';$('oaModel').disabled=true;$('imageProviderNotice').textContent=status.allowImages?'Reviewed images will be sent to the administrator’s cloud provider when you click Analyse.':'Cloud image analysis is disabled by the administrator.';}
    else{$('oaModel').disabled=false;$('imageProviderNotice').textContent='Images are sent only to local Ollama. Enter the exact installed vision model name.';}
    updateOaControls();
  }
  async function refresh(){const ticket=epoch;try{const status=await window.go1.cloudStatus();if(ticket===epoch&&!state.privacyActive)render(status);}catch(error){if(ticket===epoch&&!state.privacyActive)$('cloudStatus').textContent=error.message||String(error);}}
  $('cloudLoginForm').addEventListener('submit',async event=>{event.preventDefault();if(!$('cloudConsent').checked||state.privacyActive)return;const ticket=epoch;$('cloudLoginButton').disabled=true;
    try{await window.go1.cloudLogin({origin:$('cloudWebsite').value.trim(),manage:$('cloudManage').checked,username:$('cloudUsername').value,password:$('cloudPassword').value});if(ticket===epoch)await refresh();}
    catch(error){if(ticket===epoch&&!state.privacyActive)$('cloudStatus').textContent=error.message||String(error);}
    finally{$('cloudPassword').value='';$('cloudLoginButton').disabled=false;}
  });
  $('aiMode').addEventListener('change',async()=>{try{if($('aiMode').value==='cloud'&&!$('cloudConsent').checked)throw new Error('Confirm cloud context sharing before enabling cloud AI.');await window.go1.cloudMode($('aiMode').value);await refresh();}catch(error){$('aiMode').value=window.GO1CloudMode||'local';$('cloudStatus').textContent=error.message;}});
  $('cloudLogout').addEventListener('click',async()=>{try{await window.go1.cloudMode('signout');await refresh();}catch(error){$('cloudStatus').textContent=error.message;}});
  $('cloudRefresh').addEventListener('click',refresh);
  window.addEventListener('go1-workspace-mask',()=>{epoch++;$('cloudPassword').value='';$('cloudUsername').value='';$('cloudWebsite').value='';$('cloudStatus').textContent='';});
  window.addEventListener('go1-privacy-resumed',refresh);void refresh();
})();
