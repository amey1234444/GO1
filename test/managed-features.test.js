'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {applyManagedFeatures}=require('../src/workspace/managed-features');
test('admin permissions restrict features but cannot enable locally disabled tools',()=>{
 const local={screenshots:true,cloudAI:true,liveGuidance:false,captureShortcut:false};
 const policy={features:{screenshots:false,cloudAI:true,liveGuidance:true,captureShortcut:true}};
 assert.deepEqual(applyManagedFeatures(local,policy),{screenshots:false,cloudAI:true,liveGuidance:false,captureShortcut:false});
 assert.equal(local.screenshots,true);assert.deepEqual(applyManagedFeatures(local,null),local);
});
test('malformed administrator policy is rejected',()=>{assert.throws(()=>applyManagedFeatures({},{}),/Invalid administrator/);assert.throws(()=>applyManagedFeatures({},{features:{screenshots:'false'}}),/Invalid administrator/);});
