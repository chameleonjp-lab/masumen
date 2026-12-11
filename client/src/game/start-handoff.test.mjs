import {createMasumenStartCapture} from './start-capture.mjs';
import {test} from 'vitest';
import assert from 'node:assert/strict';
import {makeStartHandoff} from './start-handoff.mjs';

const host={location:{origin:'https://chameleonjp-lab.github.io'},navigator:{onLine:true}};
const id='12345678-1234-4123-8123-123456789abc';
const time=Date.parse('2026-12-06T14:59:59Z');
function fixture(){
  const local=new Map(), committed=new Map();
  let fail=true;
  const storage={
    get length(){return local.size},key:i=>[...local.keys()][i],getItem:k=>local.get(k)??null,
    setItem(k,v){if(fail)throw new DOMException('full','QuotaExceededError');local.set(k,v)},
    removeItem:k=>local.delete(k),
  };
  const backup={
    async put(k,v){committed.set(k,v)},
    async list(p){return [...committed].filter(([k])=>k.startsWith(p)).map(([key,raw])=>({key,raw}));},
    async removeIfEqual(k,v){if(committed.get(k)===v)committed.delete(k);},
  };
  return {storage,backup,local,committed,recover:()=>{fail=false}};
}
const success=(seen,ack=true)=>({recordPlayStart:Object.assign((slug,o)=>{seen.push({slug,...o});return ack},{batchOnlyProtocol:1})});
const open=(f,load)=>makeStartHandoff({slug:'masumen',host,newId:()=>id,now:()=>time,enabled:true,load,...f});
test('quota and first import failure preserve the start in durable fallback until after close and collector acknowledgement',async()=>{
 const f=fixture(), seen=[];let imports=0;
 const first=open(f,()=>{imports++;throw Error('503')});
 await first.resume(); assert.equal(imports,0);
 first.recordStart(); await first.resume();
 assert.equal(imports,1); assert.equal(f.local.size,0); assert.equal(f.committed.size,1);
 const reopened=open(f,()=>success(seen,false));await reopened.resume();
 assert.equal(f.committed.size,1); assert.equal(seen.length,1);
 const later=open(f,()=>success(seen));await later.resume();await later.resume();
 assert.equal(f.committed.size,0);
 assert.deepEqual(seen,[{slug:'masumen',id,startedAt:time,legacyOwned:true},{slug:'masumen',id,startedAt:time,legacyOwned:true}]);
});
test('if both writes fail, the open tab holds one ID but does not claim durable storage',async()=>{
 const f=fixture(), seen=[];
 f.backup.put=async()=>{throw Error('unavailable')};
 const tab=open(f,()=>success(seen));
 assert.equal(tab.recordStart(),null); await tab.resume();
 assert.equal(f.local.size,0); assert.equal(f.committed.size,0); assert.equal(seen.length,0);
 f.recover(); await tab.resume(); await tab.resume();
 assert.deepEqual(seen,[{slug:'masumen',id,startedAt:time,legacyOwned:true}]);
});

for (const delayAt of ['empty snapshot', 'module import', 'second snapshot']) {
  test('new starts do not miss handoff during ' + delayAt, async () => {
    const latch = () => {
      let open;
      const promise = new Promise(resolve => { open = resolve; });
      return { promise, open };
    };
    const paused = latch(), entered = latch();
    const rows = new Map(), seen = [];
    const storage = {
      get length() { return rows.size; },
      key(index) { return [...rows.keys()][index]; },
      getItem(key) { return rows.get(key) ?? null; },
      setItem(key, raw) { rows.set(key, raw); },
      removeItem(key) { rows.delete(key); },
    };
    const ids = Array.from({length: 3}, (_, i) => '11111111-1111-4111-8111-00000000000' + (i + 1));
    let issued = 0, reads = 0;
    const backup = {
      async put() { throw Error('unexpected backup write'); },
      async removeIfEqual() {},
      async list() {
        reads++;
        if ((delayAt === 'empty snapshot' && reads === 1) || (delayAt === 'second snapshot' && reads === 2)) {
          entered.open(); await paused.promise;
        }
        return [];
      },
    };
    const ready = {recordPlayStart: Object.assign((slug, opts) => {
      seen.push(opts.id);
      if (delayAt === 'second snapshot' && seen.length === 1) client.recordStart();
      return true;
    }, { batchOnlyProtocol: 1 })};
    const client = makeStartHandoff({
      slug: 'wake_fixture', host, storage, backup, enabled:true,
      newId: () => ids[issued++], now: () => time,
      load: async () => { if (delayAt === 'module import') { entered.open(); await paused.promise; } return ready; },
    });
    let done;
    if (delayAt === 'empty snapshot') done = client.resume();
    else { client.recordStart(); done = client.resume(); }
    await entered.promise;
    client.recordStart();
    paused.open();
    await done; // No fresh lifecycle event or explicit resume.
    const expected = delayAt === 'empty snapshot' ? 1 : delayAt === 'module import' ? 2 : 3;
    assert.deepEqual(seen, ids.slice(0, expected));
    assert.equal(rows.size, 0);
  });
}


test('storage getter failure does not switch off staged capture or mint a second ID',()=>{
 const host=new EventTarget();
 Object.assign(host,{
  location:{origin:'https://chameleonjp-lab.github.io',pathname:'/masumen/'},
  navigator:{onLine:false},CustomEvent,crypto:{randomUUID:()=>id},
 });
 Object.defineProperty(host,'localStorage',{get(){throw new DOMException('blocked','SecurityError');}});
 const capture=createMasumenStartCapture({host:host,enabled:true});
 let warnings=0;
 host.addEventListener('lab-play-count-warning',()=>{warnings++;});
 assert.equal(capture.enabled,true);
 capture.recordStart();
 assert.equal(warnings,1);
 capture.dispose();
});

test('async collector confirmation survives rejected acknowledgement without a fresh ID',async()=>{
 const f=fixture(), seen=[];
 let acknowledge=false, syncCalls=0;
 const seed=success(seen,false).recordPlayStart;
 const durable=async (slug='',o={id:'',startedAt:0,legacyOwned:false})=>{
   seen.push({slug,...o}); return acknowledge;
 };
 const recordPlayStart=Object.assign(()=>{syncCalls++;return false;},{batchOnlyProtocol:seed.batchOnlyProtocol,durable});
 const game=open(f,()=>({recordPlayStart}));
 game.recordStart();await game.resume();
 assert.equal(syncCalls,0);
 assert.equal(f.committed.size,1);
 acknowledge=true;
 await game.resume();
 assert.equal(f.committed.size,0);
 assert.deepEqual(seen,[
   {slug:'masumen',id,startedAt:time,legacyOwned:true},
   {slug:'masumen',id,startedAt:time,legacyOwned:true},
 ]);
});

test('same-tab recovery escapes repeated cached import failures', async()=>{
 const f=fixture(), handed=[], seen=new Set();
 const client=open(f,(attempt)=>{
   if(seen.has(attempt))throw Error('cached failure');
   seen.add(attempt);
   if(seen.size===1)return {recordPlayStart(){throw Error('obsolete receiver must not be called');}};
   if(seen.size<=7)throw Error('temporary outage');
   return success(handed);
 });
 client.recordStart();
 for(let i=0;i<8;i++)await client.resume();
 assert.equal(seen.size,8);
 await Promise.all([client.resume(),client.resume(),client.resume()]);
 assert.equal(seen.size,8);
 assert.equal(f.local.size+f.committed.size,0);
 assert.deepEqual(handed,[{slug:'masumen',id,startedAt:time,legacyOwned:true}]);
});

test('staged mode survives a legacy receiver and an OFF reopen without changing start identity',async()=>{
 const f=fixture(), seen=[];
 const old=success(seen);
 const pending=open({...f,batchMode:'default'},()=>old);
 pending.recordStart();await pending.resume();
 assert.deepEqual(seen,[]);
 assert.equal(f.committed.size,1);
 assert.match([...f.committed.keys()][0],/pre-client-start:v2:masumen:/);
 const modern=success(seen);
 Object.assign(modern.recordPlayStart,{durable:async (slug='', opts={})=>{seen.push({slug,...opts});return true;}});
 const reopened=open(f,()=>modern);
 await reopened.resume();await reopened.resume();
 assert.deepEqual(seen,[{slug:'masumen',id,startedAt:time,mode:'default',requireBatch:true}]);
 assert.equal(f.committed.size,0);
});

test('a partial storage read does not hand a possibly duplicated start to either route',async()=>{
 const f=fixture(), seen=[];
 const prefix='chameleonjp-lab:pre-client-start:';
 const legacy=prefix+'v1:masumen:'+id, staged=prefix+'v2:masumen:'+id;
 f.committed.set(legacy,JSON.stringify({id,slug:'masumen',startedAt:time}));
 f.committed.set(staged,JSON.stringify({id,slug:'masumen',startedAt:time,mode:'default'}));
 const list=f.backup.list;
 let denied=true;
 f.backup.list=async key=>{
   if(denied&&key.startsWith(prefix+'v1:'))throw Error('temporary read failure');
   return list(key);
 };
 const receiver=success(seen);
 Object.assign(receiver.recordPlayStart,{durable:async (slug='', opts={})=>{seen.push({slug,...opts});return true;}});
 const game=open(f,()=>receiver);
 await game.resume();
 assert.equal(f.committed.size,2);
 assert.deepEqual(seen,[]);
 denied=false;
 await game.resume();
 assert.equal(f.committed.size,2);
 assert.deepEqual(seen,[]);
});

for (const existing of ['v1', 'v2']) {
  test('an existing ' + existing + ' receipt prevents a second local copy on the other route', async () => {
    const current = new Map();
    const uuid = 'abcdef01-1234-4123-8123-123456789abc';
    const slug = 'masumen';
    const priorTime = 1765056000000;
    const key = 'chameleonjp-lab:pre-client-start:' + existing + ':' + slug + ':' + uuid;
    const raw = JSON.stringify({id:uuid,slug,startedAt:priorTime,...(existing==='v2' ? {mode:'default'} : {})});
    current.set(key, raw);
    const store = {
      get length(){return current.size;}, key:(index=0)=>[...current.keys()][index] ?? null,
      getItem:(k='')=>current.get(k)??null, setItem:(k='',v='')=>{current.set(k,v);}, removeItem:(k='')=>{current.delete(k);},
    };
    const handed = [];
    const receiver=Object.assign(()=>assert.fail('expected durable handoff'),{
      batchOnlyProtocol:1,durable:async (_slug='',payload={})=>{handed.push(payload);return false;},
    });
    const client=makeStartHandoff({slug,host,storage:store,newId:()=>uuid,now:()=>priorTime+3000,
      enabled:true,batchMode:existing==='v1'?'default':undefined,load:()=>({recordPlayStart:receiver})});
    assert.equal(client.recordStart(),null);
    await client.resume();
    assert.deepEqual([...current.entries()],[[key,raw]]);
    const options=existing==='v1'?{legacyOwned:true}:{mode:'default',requireBatch:true};
    assert.deepEqual(handed,[{id:uuid,startedAt:priorTime,...options}]);
  });
}

test('transient import failure retries while the same page stays open, with one bounded timer',async()=>{
  const f=fixture(), seen=[], timers=new Map();
  let imports=0,clock=time,count=0;
  const clockHost={...host,setTimeout:(fn,ms)=>{timers.set(++count,{fn,ms});return count},
    clearTimeout:key=>timers.delete(key)};
  const tab=makeStartHandoff({slug:'masumen',host:clockHost,newId:()=>id,now:()=>clock,enabled:true,
    load:async()=>{if(++imports<=2) throw Error('503 fixture'); return success(seen)},...f});
  const tick=async expected=>{
    assert.equal(timers.size,1);
    const [key,{fn,ms}]=timers.entries().next().value;
    assert.equal(ms,expected);
    timers.delete(key); clock+=ms;
    fn(); await tab.resume();
  };
  await tab.resume(); assert.equal(timers.size,0,'empty home does not start a timer');
  tab.recordStart(); await tab.resume();
  assert.equal(imports,1);
  assert.equal(f.committed.size,1);
  assert.equal(timers.size,1,'failed module import must schedule retry even without a network event');
  await tab.resume(); assert.equal(imports,1,'ordinary events do not bypass backoff');
  await tick(15_000); assert.equal(imports,2);
  await tick(30_000); assert.equal(imports,3);
  assert.deepEqual(seen,[{slug:'masumen',id,startedAt:time,legacyOwned:true}]);
  assert.equal(f.committed.size,0); assert.equal(timers.size,0);
  tab.dispose();
});

test('staged retry caps delay, does not import offline, and stops on dispose',async()=>{
  const f=fixture(), timers=new Map(), pending=[];
  let counter=0, imports=0;
  const controlled={...host,navigator:{onLine:true},
    setTimeout:(fn,ms)=>{timers.set(++counter,fn);pending.push(ms);return counter},
    clearTimeout:key=>timers.delete(key)};
  const tab=makeStartHandoff({slug:'masumen',host:controlled,newId:()=>id,now:()=>time,
    enabled:true,load:async()=>{imports++;throw Error('fixture transient')},...f});
  const tick=async()=>{
    assert.equal(timers.size,1);
    const [k,fn]=timers.entries().next().value;
    timers.delete(k); fn(); await tab.resume();
  };
  tab.recordStart(); await tab.resume();
  for(let i=0;i<7;i++) await tick();
  assert.deepEqual(pending,[15_000,30_000,60_000,120_000,240_000,300_000,300_000,300_000]);
  assert.equal(imports,8);
  controlled.navigator.onLine=false;
  await tick(); assert.equal(imports,8); assert.equal(timers.size,0);
  controlled.navigator.onLine=true; await tab.resume();
  assert.equal(imports,9); assert.equal(timers.size,1);
  tab.dispose(); assert.equal(timers.size,0); await tab.resume(); assert.equal(imports,9);
  assert.equal(f.committed.size,1,'dispose leaves unhanded-off valid data intact');
});

async function verifyConcurrentRecovery() {
 const slug = "masumen", startedAt = 1796828399000, id = '33333333-3333-4333-8333-333333333333';
 const key='chameleonjp-lab:pre-client-start:v1:'+slug+':'+id;
 for(const changed of [false,true]){
  const data=new Map([[key,JSON.stringify({id,slug,startedAt})]]),seen=[],checks=[];
  const backup={
   async list(prefix){return [...data].filter(([k])=>k.startsWith(prefix)).map(([key,raw])=>({key,raw}));},
   async removeIfEqual(key,raw){if(data.get(key)===raw)data.delete(key);},
  };
  const denied={get length(){throw Error('fixture denies LocalStorage');},getItem(){throw Error('fixture denies LocalStorage');}};
  const host={location:{origin:'https://chameleonjp-lab.github.io'},navigator:{onLine:true,locks:{
   async request(key,options,run){checks.push(key);return run({name:key});},
  }}};
  let release,atImport;
  const gate=new Promise(resolve=>{release=resolve;});
  const entered=new Promise(resolve=>{atImport=resolve;});
  const sender=who=>({recordPlayStart:Object.assign(()=>false,{batchOnlyProtocol:1,durable:async(slug,record)=>{
    seen.push({who,slug,...record});return true;
  }})});
  const create=load=>makeStartHandoff({slug,host,storage:denied,backup,enabled:true,legacyOnly:true,load});
  const later=create(async()=>{atImport();await gate;return sender('later');});
  const wait=later.resume();await entered;
  try{
   await create(()=>sender('first')).resume();
   assert.equal(data.has(key),false);
   if(changed)data.set(key,JSON.stringify({id,slug,startedAt:startedAt+1000}));
  }finally{release();}
  await wait;
  assert.deepEqual(checks,[key,key]);
  assert.deepEqual(seen,[{who:'first',slug,id,startedAt,legacyOwned:true}]);
  assert.equal(data.has(key),changed);
  if(changed)assert.equal(JSON.parse(data.get(key)).startedAt,startedAt+1000);
 }
}

test('a stale tab cannot reissue an already acknowledged legacy start',verifyConcurrentRecovery);

test('a cold storage read failure retries without a new game or import',async()=>{
 const f=fixture(), seen=[], timers=new Map(); let seq=0, calls=0, denied=true;
 const context={...host,setTimeout(fn,ms){timers.set(++seq,{fn,ms});return seq;},clearTimeout(k){timers.delete(k);}};
 const k='chameleonjp-lab:pre-client-start:v1:masumen:'+id;
 f.committed.set(k,JSON.stringify({id,slug:'masumen',startedAt:time}));
 const list=f.backup.list;
 f.backup.list=async prefix=>{if(denied)throw Error('first scan denied');return list(prefix);};
 const game=open({...f,host:context},index=>{assert.equal(index,0);calls++;return success(seen);});
 await game.resume();
 assert.deepEqual(seen,[]);
 assert.deepEqual([...timers.values()].map(x=>x.ms),[15000]);
 denied=false;
 await game.resume();await game.resume();
 assert.deepEqual(seen,[],'navigation must not shorten storage retry');
 const [[token,timer]]=[...timers];timers.delete(token);timer.fn();
 await game.resume();
 assert.equal(calls,1);assert.equal(f.committed.size,0);
 assert.deepEqual(seen,[{slug:'masumen',id,startedAt:time,legacyOwned:true}]);
 game.dispose(); assert.equal(timers.size,0);
});

test('an unreadable local twin stays pending while an independent start is delivered',async()=>{
 const f=fixture(), seen=[], timers=new Map();let seq=0;
 const context={...host,setTimeout(fn,ms){timers.set(++seq,{fn,ms});return seq;},clearTimeout(k){timers.delete(k);}};
 const k='chameleonjp-lab:pre-client-start:v1:masumen:'+id;
 const otherId='12345678-1234-4123-8123-123456789abd', other=k.slice(0,-id.length)+otherId;
 const before=JSON.stringify({id,slug:'masumen',startedAt:time});
 const after=JSON.stringify({id,slug:'masumen',startedAt:time+120000});
 f.local.set(k,after);f.committed.set(k,before);
 f.committed.set(other,JSON.stringify({id:otherId,slug:'masumen',startedAt:time+5}));
 const read=f.storage.getItem;let hidden=true;
 f.storage.getItem=key=>{if(hidden&&key===k)throw Error('temporary local key denied');return read(key);};
 const game=open({...f,host:context},()=>success(seen));
 await game.resume();
 assert.deepEqual(seen,[{slug:'masumen',id:otherId,startedAt:time+5,legacyOwned:true}]);
 assert.equal(f.committed.get(k),before);
 assert.equal(f.local.get(k),after);
 assert.deepEqual([...timers.values()].map(x=>x.ms),[15000]);
 hidden=false;
 const [[token,timer]]=[...timers];timers.delete(token);timer.fn();
 await game.resume();
 assert.equal(seen.length,1,'conflicting dates remain pending after restoring access');
 assert.equal(f.committed.get(k),before);
 assert.equal(f.local.get(k),after);
 game.dispose();
});
