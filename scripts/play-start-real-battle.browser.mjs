import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { dirname, extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const require=createRequire(import.meta.url);
const {chromium,webkit}=require(process.env.PLAYWRIGHT_PACKAGE||'playwright');
const engine=process.env.BROWSER_ENGINE==='webkit'?webkit:chromium;
const root=resolve(process.env.GAME_PACKAGE||resolve(dirname(fileURLToPath(import.meta.url)),'../dist/public'));
const origin='https://chameleonjp-lab.github.io', base='/masumen/';
const types={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.json':'application/json','.png':'image/png','.svg':'image/svg+xml','.webp':'image/webp','.jpg':'image/jpeg','.woff2':'font/woff2'};
const browser=await engine.launch(engine===chromium?{
  executablePath:process.env.CHROMIUM_PATH,args:['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader'],
}:{});
async function waitFor(read,expected){
 for(let tries=0;tries<100;tries++){
   const value=await read();
   if(expected(value))return value;
   await new Promise(r=>setTimeout(r,40));
 }
 assert.fail('fixture transition did not complete');
}
try {
 {
   const slug='masumen',backup='chameleonjp-lab:pre-client-start-backup:v1:'+slug;
   const context=await browser.newContext({viewport:{width:402,height:700},locale:'ja-JP',serviceWorkers:'block'});
   const received=[],unexpected=[],errors=[];
   let onlineModule=false,failedImports=0,allowRecovery;
   const recoveryGate=new Promise(resolve=>{allowRecovery=resolve;});
   await context.routeWebSocket('**/*',socket=>socket.close());
   await context.exposeFunction('fixtureCapture',(slug,options)=>{received.push({slug,...options});return true;});
   await context.addInitScript(()=>{
     window.startAttempts=0;
     window.rankWrites=[];
     const fetch=window.fetch.bind(window);
     window.fetch=(input,options)=>{
       const path=new URL(input.url??input,location.href).pathname;
       if(/\/(start_masumen_play_v1|finish_masumen_play_v1|submit_score)$/.test(path)){
         window.rankWrites.push(path);
         return Promise.reject(new Error("fixture: unexpected write"));
       }
       return fetch(input,options);
     };
     const set=Storage.prototype.setItem;
     Storage.prototype.setItem=function(k,v){
       if(String(k).startsWith('chameleonjp-lab:pre-client-start:')){
         window.startAttempts++;
         throw new DOMException('fixture quota','QuotaExceededError');
       }
       return set.call(this,k,v);
     };
   });
   await context.route('**/*',async route=>{
     const request=route.request(),u=new URL(request.url());
     if(u.origin!==origin){
       if(request.method()==='POST')unexpected.push(u.origin);
       return route.abort();
     }
     if(u.pathname==='/chameleonjp_lab/play-start.js'){
       if(!onlineModule){failedImports++;return route.abort();}
       await recoveryGate;
       return route.fulfill({contentType:'text/javascript',body:'export const recordPlayStart=Object.assign(fixtureCapture,{batchOnlyProtocol:1,durable:fixtureCapture});'});
     }
     if(!u.pathname.startsWith(base))return route.abort();
     const path=resolve(root,u.pathname.slice(base.length)||'index.html');
     if(!path.startsWith(root+sep))return route.abort();
     const body=await readFile(path).catch(()=>null);
     if(!body)return route.fulfill({status:404});
     return route.fulfill({body,contentType:types[extname(path)]||'application/octet-stream'});
   });
   const load=async(search='')=>{
     const p=await context.newPage();
     p.on('pageerror',e=>errors.push(e.message));
     await p.goto(origin+base+search,{waitUntil:'domcontentloaded'});
     await p.locator('#masumen-player-name').waitFor();
     return p;
   };
   const ready=async p=>{
     await p.locator('#masumen-player-name').fill('');
     await p.locator('.name-gate__submit').click();
     await p.locator('.game-shell[data-mode="custom"]').waitFor({timeout:20000});
   };
   const battle=async p=>{
     const cards=p.locator('.signal-card');
     await cards.first().waitFor();
     if(await p.locator('.signal-card[aria-pressed="true"]').count()===0)await cards.first().click();
     await p.locator('.custom-console .engage-button').click();
     await p.locator('.game-shell[data-mode="battle"]').waitFor({timeout:20000});
   };
   const stored=p=>p.evaluate(backupName=>new Promise((resolve,reject)=>{
     const request=indexedDB.open(backupName);
     request.onupgradeneeded=()=>request.transaction.abort();
     request.onerror=()=>{if(request.error?.name==='AbortError')resolve([]);else reject(request.error);};
     request.onsuccess=()=>{
       const q=request.result.transaction('receipts').objectStore('receipts').getAll();
       q.onerror=()=>{request.result.close();reject(q.error);};
       q.onsuccess=()=>{request.result.close();resolve(q.result.map(value=>JSON.parse(value)));};
     };
   }),backup);
   const early=await load();
   await ready(early);
   assert.equal(received.length,0);assert.deepEqual(await stored(early),[]);
   await early.close();
   const play=await load();
   await ready(play);
   await battle(play);
   await waitFor(()=>failedImports,n=>n>=1);
   const [original]=await waitFor(()=>stored(play),rows=>rows.length===1);
   assert.equal(original.slug,slug); assert.match(original.id,/^[a-f0-9-]{36}$/);
   assert.ok(Number.isSafeInteger(original.startedAt));
   assert.equal(received.length,0);
   assert.ok(await play.evaluate(()=>window.startAttempts>0));
   await play.close();
   onlineModule=true;
   const opened=await load();
   assert.equal(received.length,0,'the mock has not acknowledged anything yet');
   allowRecovery();
   await waitFor(()=>received.length,n=>n>=1);
   assert.deepEqual(received,[{...original,legacyOwned:true}]);
   await waitFor(()=>stored(opened),rows=>rows.length===0);
   await opened.reload();
   await opened.locator('#masumen-player-name').waitFor();
   await opened.waitForTimeout(200);
   assert.equal(received.length,1);
   await opened.close();
   // A named demo enters battle under the automatic controller alone.
   const demo=await load('?demo&seed=12345');
   await demo.locator('#masumen-player-name').fill('Demo');
   await demo.locator('.name-gate__submit').click();
   await demo.locator('.game-shell[data-mode="battle"]').waitFor({timeout:20000});
   await demo.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
   assert.equal(await demo.evaluate(()=>window.startAttempts),0,'no new shared receipt for auto battle');
   assert.deepEqual(await demo.evaluate(()=>window.rankWrites),[],'no provisional ranked start');
   assert.deepEqual(await stored(demo),[]);
   assert.equal(received.length,1,'only the previous real battle');
   assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);
   console.log(engine.name()+': actual packaged battle, preparation 0; one original receipt recovered from home without replay');
   await context.close();
 }
}finally{await browser.close();}
