import {getDocument,GlobalWorkerOptions} from '../vendor/documents/pdf.mjs';
GlobalWorkerOptions.workerSrc=new URL('../vendor/documents/pdf.worker.mjs',import.meta.url).href;
window.extractDocument=async(type,base64)=>{
 const bytes=Uint8Array.from(atob(base64),x=>x.charCodeAt(0));let text='';
 if(type==='docx')text=(await window.mammoth.extractRawText({arrayBuffer:bytes.buffer})).value;
 else{
  const task=getDocument({data:bytes,isEvalSupported:false,disableFontFace:true,cMapUrl:new URL('../vendor/documents/cmaps/',import.meta.url).href,cMapPacked:true,standardFontDataUrl:new URL('../vendor/documents/standard_fonts/',import.meta.url).href});let doc;
  try{doc=await task.promise;if(doc.numPages>100)throw Error('PDF exceeds 100 pages.');for(let n=1;n<=doc.numPages;n++){const page=await doc.getPage(n);const content=await page.getTextContent();text+=content.items.map(x=>typeof x.str==='string'?x.str+(x.hasEOL?'\n':' '):'').join('')+'\n\n';page.cleanup();if(text.length>100000)throw Error('Extracted text exceeds 100,000 characters.');}}finally{await task.destroy();}
 }
 text=text.trim();if(!text)throw Error('No selectable text found. Scanned images require OCR before import.');if(text.length>100000)throw Error('Extracted text exceeds 100,000 characters.');return text;
};
