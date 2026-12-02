'use strict';
(() => {
  const names=['screenshots','cloudAI','liveGuidance','captureShortcut'];let epoch=0;
  async function refresh(){const ticket=epoch;try{const info=await window.go1.featureSettings();if(ticket!==epoch||state.privacyActive)return;
    window.GO1Features=info.features;
    if(!info.features.screenshots&&oa.image)clearOa();
    $('assistConsent').disabled=!info.features.liveGuidance;
    if(!info.features.liveGuidance)$('assistConsent').checked=false;
    $('cloudRefresh').click();
    for(const name of names)$('feature-'+name).checked=info.features[name];
    $('featureStatus').textContent=info.features.captureShortcut?(info.shortcutRegistered?'Screenshot shortcut ready: '+info.shortcut:'Screenshot shortcut unavailable or screenshots disabled.'):'Screenshot shortcut is off.';
    if(info.managed)$('featureStatus').textContent+=' Administrator restrictions apply while connected.';
    const t=info.aiTiming;$('aiTiming').textContent=t?`${t.provider} ${t.kind} · ${t.status} · first text ${t.firstTokenMs===null?'not received':(t.firstTokenMs/1000).toFixed(2)+' s'} · total ${(t.totalMs/1000).toFixed(2)} s`:'No AI request measured in this app session yet.';
    updateOaControls();
  }catch(error){if(ticket===epoch&&!state.privacyActive)$('featureStatus').textContent=error.message;}}
  $('featureForm').addEventListener('submit',async event=>{event.preventDefault();try{const input=Object.fromEntries(names.map(name=>[name,$('feature-'+name).checked]));await window.go1.setFeatureSettings(input);await refresh();}catch(error){$('featureStatus').textContent=error.message;}});
  $('refreshAiTiming').addEventListener('click',refresh);
  window.go1.onCaptureShortcut(async()=>{
    if(state.privacyActive||oa.busy||oa.running||state.starting||state.stopping||state.recording){$('featureStatus').textContent='Finish the active capture before taking a screenshot.';return;}
    oa.busy=true;updateOaControls();const ticket=epoch;
    try{const displays=await window.go1.captureDisplays();const id=displays.some(d=>d.id===$('oaDisplay').value)?$('oaDisplay').value:displays[0]?.id;
      if(!id)throw new Error('No display available.');const result=await window.go1.captureDisplay(id);
      if(ticket!==epoch||state.privacyActive)return;await loadOaImage(result.dataUrl);oaStatus('Screenshot ready. Open Image studio to crop and review; nothing has been sent to AI.');
    }catch(error){if(ticket===epoch&&!state.privacyActive)oaStatus(error.message);}finally{oa.busy=false;updateOaControls();}
  });
  window.addEventListener('go1-workspace-mask',()=>{epoch++;$('aiTiming').textContent='';$('featureStatus').textContent='';});
  window.addEventListener('go1-privacy-resumed',refresh);
  window.addEventListener('go1-workspace-view',event=>{if(event.detail==='settings')void refresh();});
  void refresh();
})();
