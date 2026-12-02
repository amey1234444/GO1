'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {CloudClient,PORTAL_ORIGIN}=require('../src/practice/cloud-client');
const stream=value=>new Response(new ReadableStream({start(c){c.enqueue(new TextEncoder().encode(value));c.close();}}));
test('cloud client uses only fixed portal routes and keeps tokens in memory',async()=>{
 const calls=[];const client=new CloudClient({fetchImpl:async(url,options)=>{calls.push({url,options});return url.endsWith('/login')?Response.json({token:'test-token'}):url.endsWith('/status')?Response.json({enabled:true,provider:'groq',model:'test'}):stream('{"delta":"Hello"}\n{"done":true}');}});
 await client.login('user','password');assert.equal((await client.status()).signedIn,true);assert.equal(await client.generate({messages:[{role:'user',content:'Hi'}]}),'Hello');
 assert.ok(calls.every(x=>x.url.startsWith(PORTAL_ORIGIN+'/api/')));assert.equal(calls[2].options.headers.Authorization,'Bearer test-token');assert.equal(calls[2].options.redirect,'error');
 client.signOut();await assert.rejects(client.generate({messages:[]}),/Sign in/);
});
test('expired device auth clears token and incomplete streams fail',async()=>{
 const client=new CloudClient({fetchImpl:async()=>Response.json({error:'Sign in again'},{status:401})});client.token='old';await assert.rejects(client.generate({messages:[]}),/Sign in/);assert.equal(client.token,null);
 client.token='test';client.fetchImpl=async()=>stream('{"delta":"Partial"}\n');await assert.rejects(client.generate({messages:[]}),/did not complete/);
});
test('cloud cancellation stops readers before late data can publish',async()=>{
 const controller=new AbortController();let canceled=false;const client=new CloudClient({fetchImpl:async()=>new Response(new ReadableStream({cancel(){canceled=true;}}))});client.token='test';
 const pending=client.generate({messages:[],signal:controller.signal});await new Promise(resolve=>setImmediate(resolve));controller.abort(new Error('Stop and mask'));await assert.rejects(pending,/Stop and mask/);assert.equal(canceled,true);
});
test('approved website pairing uses selected HTTPS origin and no legacy credentials',async()=>{
 const calls=[],token='u_'+'a'.repeat(64),client=new CloudClient({fetchImpl:async(url,options)=>{calls.push({url,options});return Response.json(url.endsWith('device-redeem')?{token}:{enabled:true});}});
 await assert.rejects(client.connect('http://example.com','a'.repeat(48)),/HTTPS/);
 await assert.rejects(client.connect('https://user:secret@example.com','a'.repeat(48)),/HTTPS/);
 await client.connect('https://go1.example','b'.repeat(48));await client.status();
 assert.equal(calls[0].url,'https://go1.example/api/accounts/device-redeem');assert.deepEqual(JSON.parse(calls[0].options.body),{code:'b'.repeat(48)});assert.equal(calls[1].options.headers.Authorization,'Bearer '+token);
 client.signOut();assert.equal(client.token,null);
});
