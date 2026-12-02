'use strict';
const {normalizeFeatures}=require('./features');
function applyManagedFeatures(local,policy){
 const result=normalizeFeatures(local);
 if(!policy)return result;
 if(!policy.features||Object.keys(result).some(k=>typeof policy.features[k]!=='boolean'))throw new Error('Invalid administrator feature policy.');
 for(const key of Object.keys(result))result[key]=result[key]&&policy.features[key];
 return result;
}
module.exports={applyManagedFeatures};
