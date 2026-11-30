'use strict';
const DEFAULT_FEATURES=Object.freeze({screenshots:true,cloudAI:true,liveGuidance:true,captureShortcut:false});
const CAPTURE_SHORTCUT='CommandOrControl+Shift+S';
function normalizeFeatures(input={}) {
  if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('Invalid feature settings.');
  const result={...DEFAULT_FEATURES};
  for(const [key,value] of Object.entries(input)){
    if(!Object.hasOwn(result,key)||typeof value!=='boolean')throw new Error('Invalid feature setting: '+key);
    result[key]=value;
  }
  return result;
}
function requireFeature(features,key){if(!features[key])throw new Error('This feature is disabled in Settings → Features.');}
module.exports={DEFAULT_FEATURES,CAPTURE_SHORTCUT,normalizeFeatures,requireFeature};
