'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {validateDocument}=require('../src/documents/validate');const {docx,pdf,zip}=require('./document-fixtures');const {AutomaticAnswerGate}=require('../src/practice/automatic-answer');const {SourceLiveSession}=require('../src/transcription/source-live');const {suggestQuestion}=require('../src/practice/question');const {prepareReview}=require('../src/practice/review-policy');
test('document preflight accepts PDF/DOCX and rejects malformed, encrypted and oversized archives',()=>{assert.equal(validateDocument('x.pdf',pdf()).type,'pdf');assert.equal(validateDocument('x.docx',docx()).type,'docx');assert.throws(()=>validateDocument('x.pdf',Buffer.from('not PDF')),/signature/);assert.throws(()=>validateDocument('x.docx',zip({'word/document.xml':'x'.repeat(21*1024*1024)})),/oversized/);assert.throws(()=>validateDocument('x.docx',zip({'other':'hello'})),/missing/);const bad=docx(),at=bad.indexOf(Buffer.from([0x50,0x4b,0x01,0x02]));bad.writeUInt16LE(1,at+8);assert.throws(()=>validateDocument('x.docx',bad),/Encrypted/);});
test('automatic guidance deduplicates, limits frequency and caps session cost',()=>{const gate=new AutomaticAnswerGate({maxRequests:2});assert.equal(gate.claim('Explain arrays?',0),true);assert.equal(gate.claim('Explain ARRAYS.',20000),false);assert.equal(gate.claim('Explain trees?',1),false);assert.equal(gate.claim('Explain trees?',20000),true);assert.equal(gate.claim('Explain graphs?',40000),false);gate.reset();assert.equal(gate.claim('Explain arrays?',40000),true);});
test('source-separated recognition serializes worker requests and preserves overlapping channel segments',async()=>{let active=0,max=0;const session=new SourceLiveSession({transcribeWindow:async()=>{max=Math.max(max,++active);await new Promise(r=>setTimeout(r,5));active--;return{language:'en',segments:[{startMs:0,endMs:500,text:'How does it work?'}]};}});for(const child of Object.values(session.children))child._submit({pcm:new Uint8Array(16000),startMs:0,endMs:1000});await Promise.all(Object.values(session.children).map(s=>s.queue));const result=await session.stop();assert.equal(max,1);assert.equal(result.segments.length,2);assert.deepEqual(new Set(result.segments.map(s=>s.source)),new Set(['microphone','system']));assert.match(result.text,/Microphone/);assert.equal(prepareReview(result).segments[0].source,'microphone');assert.equal(suggestQuestion({segments:[{source:'microphone',text:'What is an array?'}]}).detected,false);assert.throws(()=>session.append(new Uint8Array(4),'unknown'),/source/);});

test('DOCX forged expanded size cannot bypass the decompression budget', () => {
  const bad = zip({'word/document.xml': 'x'.repeat(10000)});
  const at = bad.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  bad.writeUInt32LE(10, at + 24);
  assert.throws(() => validateDocument('bomb.docx', bad), /oversized/);
});
test('cancelling separated capture suppresses queued worker calls', async () => {
  let release, started;
  const ready = new Promise(resolve => { started = resolve; });
  let calls = 0;
  const session = new SourceLiveSession({ transcribeWindow: async () => {
    calls++; started(); await new Promise(resolve => { release = resolve; }); return {text:'hello'};
  }});
  for (const child of Object.values(session.children)) child._submit({pcm:new Uint8Array(16000),startMs:0,endMs:1000});
  await ready; session.cancel(); release();
  await Promise.all(Object.values(session.children).map(child => child.queue));
  assert.equal(calls, 1);
  assert.equal(session.snapshot().segments.length, 0);
});
