'use strict';
const path=require('node:path'),{pathToFileURL}=require('node:url');
const {validateDocument}=require('./validate');
async function importDocument(payload,{BrowserWindow,validate=()=>{}}){
 validate();const {type,bytes}=validateDocument(payload?.name,payload?.bytes);
 if(type==='txt'||type==='md'){const text=bytes.toString('utf8');if(text.includes('\0')||text.length>100000)throw Error('Invalid text or more than 100,000 characters.');return text;}
 const win=new BrowserWindow({show:false,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,partition:'document-import-'+require('node:crypto').randomUUID()}});
 win.setContentProtection(true);win.webContents.setWindowOpenHandler(()=>({action:'deny'}));win.webContents.on('will-navigate',e=>e.preventDefault());
 const ses=win.webContents.session;ses.setPermissionRequestHandler((_,__,cb)=>cb(false));ses.setPermissionCheckHandler(()=>false);
 const root=pathToFileURL(path.join(__dirname,'../')).href;
 ses.webRequest.onBeforeRequest((details,cb)=>cb({cancel:!details.url.startsWith(root)&&!details.url.startsWith('blob:')}));
 let timer,guard;
 try{return await Promise.race([(async()=>{await win.loadFile(path.join(__dirname,'import.html'));const text=await win.webContents.executeJavaScript(`window.extractDocument(${JSON.stringify(type)},${JSON.stringify(bytes.toString('base64'))})`);validate();return text;})(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Document parsing exceeded 30 seconds.')),30000);guard=setInterval(()=>{try{validate();}catch(e){reject(e);}},100);})]);}
 finally{clearTimeout(timer);clearInterval(guard);if(!win.isDestroyed())win.destroy();}
}
module.exports={importDocument};
