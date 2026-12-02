'use strict';
class AiTiming {
  constructor(clock=()=>performance.now()){this.clock=clock;this.latest=null;this.epoch=0;}
  async measure(task,{kind='guidance',provider='local',onChunk=()=>{}}={}){
    const epoch=this.epoch,started=this.clock();let firstTokenMs=null,characters=0;
    try{const result=await task(delta=>{if(typeof delta==='string'&&delta){firstTokenMs??=Math.round(this.clock()-started);characters+=delta.length;}onChunk(delta);});
      if(epoch===this.epoch)this.latest={kind,provider,status:'completed',firstTokenMs,totalMs:Math.round(this.clock()-started),characters};return result;
    }catch(error){if(epoch===this.epoch)this.latest={kind,provider,status:'interrupted',firstTokenMs,totalMs:Math.round(this.clock()-started),characters};throw error;}
  }
  snapshot(){return this.latest?{...this.latest}:null;}
  clear(){this.epoch++;this.latest=null;}
}
module.exports={AiTiming};
