import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {readFile} from "node:fs/promises";
const {chromium,webkit}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PACKAGE||"playwright");
const engine=process.env.BROWSER_ENGINE==="webkit"?webkit:chromium;
const origin="https://chameleonjp-lab.github.io", same=origin+"/masumen/";
const keyPrefix="chameleonjp-lab:pre-client-start:v1:masumen:";
const expected=1796914799000;
const sourceFiles=new Set(["start-capture.mjs","start-handoff.mjs","start-backup.mjs"]);
const browser=await engine.launch(engine===chromium&&process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH,args:["--no-sandbox"]}:{executablePath:process.env.WEBKIT_PATH});
try {
 const context=await browser.newContext({serviceWorkers:"block"});
 const seen=[];
 let up=false, blockedImports=0;
 await context.route("**/*",async route=>{
   const url=new URL(route.request().url());
   if(url.origin!==origin)return route.abort();
   if(url.pathname==="/chameleonjp_lab/play-start.js"){
    if(!up){blockedImports++;return route.abort();}
    return route.fulfill({contentType:"text/javascript",body:`
      export const recordPlayStart=Object.assign(()=>{throw Error("Expected async ownership");},{
        batchOnlyProtocol:1,durable:(slug,o)=>globalThis.receive({slug,...o})
      });`});
   }
   if(url.pathname==="/masumen/"||url.pathname==="/not-masumen/")return route.fulfill({
     contentType:"text/html",body:`<script type="module">import {createMasumenStartCapture} from "/masumen/start-capture.mjs";window.capture=createMasumenStartCapture();</script>`
   });
   const filename=url.pathname.split("/").at(-1);
   if(url.pathname==="/masumen/"+filename&&sourceFiles.has(filename))return route.fulfill({contentType:"text/javascript",body:await readFile(new URL("../client/src/game/"+filename,import.meta.url))});
   return route.abort();
 });
 await context.exposeFunction("receive",x=>{seen.push(x);return true;});
 await context.addInitScript(now=>{
   Date.now=()=>now;
   const set=Storage.prototype.setItem;
   Storage.prototype.setItem=function(k,v){
    if(k.startsWith("chameleonjp-lab:pre-client-start:"))throw new DOMException("Test quota","QuotaExceededError");
    return set.call(this,k,v);
   };
 },expected);
 const foreign=await context.newPage();
 await foreign.goto(origin+"/not-masumen/");await foreign.waitForFunction(()=>window.capture);
 assert.equal(await foreign.evaluate(()=>window.capture.enabled),false);
 await foreign.close();
 const first=await context.newPage();await first.goto(same);
 await first.waitForFunction(()=>window.capture);
 assert.equal(await first.evaluate(()=>window.capture.enabled),true,"published page should preserve a start before the shared module loads");
 await first.evaluate(()=>window.capture.recordStart());
 await first.waitForFunction(async prefix=>{
   const result=await new Promise((resolve,reject)=>{
    const open=indexedDB.open("chameleonjp-lab:pre-client-start-backup:v1:masumen");
    open.onupgradeneeded=()=>open.transaction.abort();
    open.onerror=()=>resolve(false);
    open.onsuccess=()=>{
     const r=open.result.transaction("receipts").objectStore("receipts").getAllKeys();
     r.onerror=()=>{open.result.close();reject(r.error)};
     r.onsuccess=()=>{open.result.close();resolve(r.result.length===1&&r.result[0].startsWith(prefix));};
    };
   });
   return result;
 },keyPrefix);
 const saved=await first.evaluate(async ()=>{
   const db=await new Promise((resolve,reject)=>{
    const request=indexedDB.open("chameleonjp-lab:pre-client-start-backup:v1:masumen");
    request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
   });
   try {
    return await new Promise((resolve,reject)=>{
     const read=db.transaction("receipts").objectStore("receipts").getAll();
     read.onsuccess=()=>resolve(read.result.map(raw=>JSON.parse(raw)));read.onerror=()=>reject(read.error);
    });
   } finally {db.close();}
 });
 assert.equal(saved.length,1);
 assert.deepEqual(saved[0],{slug:"masumen",id:saved[0].id,startedAt:expected});
 for(let i=0;i<100&&!blockedImports;i++)await new Promise(r=>setTimeout(r,20));
 assert.equal(blockedImports,1,"shared module must actually fail before the tab is closed");
 await first.close();
 up=true;
 const second=await context.newPage();await second.goto(same);await second.waitForFunction(()=>window.capture);
 for(let i=0;i<100&&seen.length===0;i++)await new Promise(r=>setTimeout(r,20));
 assert.equal(seen.length,1);
 assert.deepEqual(seen[0],{slug:"masumen",id:saved[0].id,startedAt:expected,legacyOwned:true});
 assert.match(seen[0].id,/^[0-9a-f-]{36}$/);
 await second.reload();await second.waitForFunction(()=>window.capture);
 await second.evaluate(()=>window.dispatchEvent(new Event("online")));
 await second.waitForTimeout(150);
 assert.equal(seen.length,1,"the acknowledged start must not be handed off again after reload");
 console.log(engine.name()+": failed import + blocked local journal + close/reopen, original one legacy start recovered");
 await second.close();
 up=false;
 const failedBefore=blockedImports;
 const samePage=await context.newPage();
 await samePage.clock.install();
 await samePage.addInitScript(()=>{
   const native=window.setTimeout.bind(window);
   window.startRetryScheduled=0;
   window.setTimeout=(fn,ms,...args)=>{
     if(ms===15000) window.startRetryScheduled++;
     return native(fn,ms,...args);
   };
 });
 await samePage.goto(same);
 await samePage.waitForFunction(()=>window.capture);
 const [startFloor,startCeiling]=await samePage.evaluate(()=>{
   const lower=Date.now(); window.capture.recordStart(); return [lower,Date.now()];
 });
 for(let i=0;i<100&&blockedImports===failedBefore;i++)await new Promise(r=>setTimeout(r,20));
 assert.equal(blockedImports,failedBefore+1);
 await samePage.waitForFunction(()=>window.startRetryScheduled===1);
 up=true;
 assert.equal(seen.length,1);
 await samePage.clock.runFor(15000);
 for(let i=0;i<100&&seen.length===1;i++)await new Promise(r=>setTimeout(r,20));
 assert.equal(seen.length,2,"transient import recovers in the same open tab without lifecycle events");
 assert.ok(seen[1].startedAt>=startFloor && seen[1].startedAt<=startCeiling);
 assert.equal(seen[1].legacyOwned,true);
 assert.notEqual(seen[0].id,seen[1].id);
 await samePage.clock.runFor(60000);
 assert.equal(seen.length,2);
 console.log(engine.name()+": separate open-tab start recovered after 15s with no page reopen or network event");
 await samePage.close();
 up=false;
 const beforeStorage=blockedImports;
 const withReceipt=await context.newPage();await withReceipt.goto(same);await withReceipt.waitForFunction(()=>window.capture);
 await withReceipt.evaluate(at=>{Date.now=()=>at;window.capture.recordStart();},expected);
 for(let i=0;i<100&&blockedImports===beforeStorage;i++)await new Promise(r=>setTimeout(r,20));
 assert.equal(blockedImports,beforeStorage+1);
 const originalId=await withReceipt.evaluate(async()=>{
   const open=indexedDB.open('chameleonjp-lab:pre-client-start-backup:v1:masumen');
   const db=await new Promise((resolve,reject)=>{open.onsuccess=()=>resolve(open.result);open.onerror=()=>reject(open.error);});
   try {
     const rows=await new Promise((resolve,reject)=>{
       const r=db.transaction('receipts').objectStore('receipts').getAll();
       r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
     });
     return JSON.parse(rows[0]).id;
   }finally{db.close();}
 });
 await withReceipt.close();up=true;
 const fault=await context.newPage();
 await fault.addInitScript(()=>{
   const original=window.indexedDB;let allow=false;
   Object.defineProperty(window,'indexedDB',{configurable:true,get(){
     if(!allow)throw new DOMException('temporary read denial','SecurityError');
     return original;
   }});
   window.restoreIndexedDB=()=>{allow=true;};
   const native=window.setTimeout.bind(window);
   window.setTimeout=(fn,ms,...args)=>{
     if(ms===15000&&!window.runStartStorageRetry){window.runStartStorageRetry=()=>fn(...args);return 0;}
     return native(fn,ms,...args);
   };
 });
 await fault.goto(same);await fault.waitForFunction(()=>window.capture);
 await fault.waitForFunction(()=>typeof window.runStartStorageRetry==='function',null,{timeout:3500});
 await fault.evaluate(()=>{window.restoreIndexedDB();window.dispatchEvent(new Event('online'));});
 await fault.waitForTimeout(100);
 assert.equal(seen.length,2,'recovering storage or going online cannot bypass the current retry');
 await fault.evaluate(()=>window.runStartStorageRetry());
 for(let i=0;i<100&&seen.length===2;i++)await new Promise(r=>setTimeout(r,20));
 assert.equal(seen.length,3);
 assert.deepEqual(seen[2],{slug:'masumen',id:originalId,startedAt:expected,legacyOwned:true});
 await fault.reload();await fault.waitForFunction(()=>window.capture);
 await fault.evaluate(()=>{window.restoreIndexedDB();window.runStartStorageRetry?.();});
 await fault.waitForTimeout(150);
 assert.equal(seen.length,3);
 console.log(engine.name()+': temporary IndexedDB read denial on a cold reopen retries without minting IDs or losing the prior day');
} finally {await browser.close();}
