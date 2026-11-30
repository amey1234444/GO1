'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {normalizeFeatures,requireFeature}=require('../src/workspace/features');
const {AiTiming}=require('../src/practice/timing');
test('feature settings merge defaults and reject unknown or nonboolean values',()=>{
 assert.equal(normalizeFeatures({screenshots:false}).screenshots,false);
 assert.equal(normalizeFeatures().captureShortcut,false);
 for(const input of [null,[],{screenshots:'false'},{unlisted:true}])assert.throws(()=>normalizeFeatures(input),/Invalid/);
 assert.throws(()=>requireFeature({screenshots:false},'screenshots'),/disabled/);
});
test('AI timing separates first output from total duration without retaining text',async()=>{
 let now=0;const timing=new AiTiming(()=>now),chunks=[];
 const result=await timing.measure(async emit=>{now=12;emit('');now=20;emit('secret');now=70;emit(' text');now=90;return 'result';},{provider:'cloud',onChunk:x=>chunks.push(x)});
 assert.equal(result,'result');assert.deepEqual(timing.snapshot(),{kind:'guidance',provider:'cloud',status:'completed',firstTokenMs:20,totalMs:90,characters:11});
 assert.equal(JSON.stringify(timing.snapshot()).includes('secret'),false);assert.deepEqual(chunks,['','secret',' text']);
});
test('interrupted timing preserves failure and masking prevents late metric restoration',async()=>{
 const timing=new AiTiming(()=>1),error=new Error('cancelled');
 await assert.rejects(timing.measure(async()=>{throw error;}),error);
 assert.equal(timing.snapshot().status,'interrupted');
 let finish;const work=timing.measure(()=>new Promise(resolve=>{finish=resolve;}));timing.clear();finish('done');await work;assert.equal(timing.snapshot(),null);
});
