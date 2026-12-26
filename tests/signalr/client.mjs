import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';

const require = createRequire(new URL('../../src/web/package.json', import.meta.url));
const signal = require('@microsoft/signalr');
const WebSocket = require('ws');
const [mode, count, duration] = process.argv.slice(2);
const size = Number(count), seconds = Number(duration);
const host = spawn('dotnet', ['tests/bin/Release/net10.0/Bilsoft.Kuyumculuk.PriceTests.dll',
  'price-benchmark', mode === 'rest' ? 'rest' : 'hybrid'], {stdio:['pipe','pipe','inherit']});
const exit = once(host,'exit');
const lines = createInterface({input:host.stdout})[Symbol.asyncIterator]();
let queue = Promise.resolve();
function command(line) {
  queue = queue.then(()=>request(line));
  return queue;
}
async function request(line) {
  if (line) host.stdin.write(line + '\n');
  const next = await lines.next();
  if (next.done) throw new Error('Test host stopped');
  return JSON.parse(next.value);
}

const sockets = new Set();
const agent = new http.Agent({keepAlive:true, maxFreeSockets:600, timeout:65000});
const clients = [];
const errors = [];
let gets = 0, pushes = 0, base;
function bytes() {
  let total = 0;
  for (const socket of sockets) total += socket.bytesRead + socket.bytesWritten;
  return total;
}
function read(slug = 'demo') {
  gets++;
  return new Promise((resolve,reject)=>{
    const req = http.get(base + '/api/v2/public/stores/' + slug + '/prices', {agent}, res=>{
      const chunks = [];
      res.on('data',part=>chunks.push(part));
      res.on('error',reject);
      res.on('end',()=>{
        try {
          assert.equal(res.statusCode,200);
          resolve(JSON.parse(Buffer.concat(chunks)));
        } catch(e) { reject(e); }
      });
    });
    req.setTimeout(12000,()=>req.destroy(new Error('GET timeout')));
    req.on('socket', socket=>sockets.add(socket));
    req.on('error',reject);
  });
}
function sell(payload) {
  return payload.prices.find(p=>p.symbol==='XAU_FINE_GRAM' && p.direction==='SELL');
}
async function publish(amount, branch = 'a') {
  const result = await command(branch+' '+amount);
  assert.equal(result.status,'published');
  return result;
}
async function until(check) {
  for (let i=0;i<300;i++) {
    if (check()) return;
    await sleep(20);
  }
  throw new Error('Expected message or state was not received');
}
async function connect(slug, onPrice, onRestored) {
  let socket;
  class MeasuredSocket extends WebSocket {
    constructor(...args){
      super(...args);
      socket=this;
      this.on('upgrade', res=>sockets.add(res.socket));
    }
  }
  const link = new signal.HubConnectionBuilder()
    .withUrl(base+'/hubs/prices',{WebSocket:MeasuredSocket,
      transport:signal.HttpTransportType.WebSockets, skipNegotiation:true, withCredentials:false})
    .configureLogging(signal.LogLevel.None)
    .withAutomaticReconnect([700,1500,3000])
    .build();
  clients.push(link);
  link.on('Prices', payload=>{ pushes++; onPrice(payload); });
  link.onreconnected(async()=>{
    try {
      assert.equal(await link.invoke('Subscribe',slug),true);
      if (onRestored) onRestored(await read(slug));
    } catch(e){ errors.push(e.message); }
  });
  await link.start();
  assert.equal(await link.invoke('Subscribe',slug),true);
  return {link, drop:()=>socket.terminate()};
}

async function isolation() {
  const a=[], b=[];
  const first=await connect('demo',p=>a.push(p));
  await connect('demo-b',p=>b.push(p));
  await assert.rejects(first.link.invoke('Subscribe','demo-b'),/invalid_store/);
  await assert.rejects(connect('unknown',()=>errors.push('unknown store')), /invalid_store/);
  await publish(5100);
  await until(()=>a.length);
  assert.equal(b.length,0);
  await publish(6200,'b');
  await until(()=>b.length);
  await sleep(200);
  assert.deepEqual([a.length,b.length],[1,1]);
  for (const [slug,[payload]] of [['demo',a],['demo-b',b]]) {
    assert.deepEqual(Object.keys(payload).sort(),['prices','serverTime','streamVersion']);
    assert.deepEqual(payload.prices,(await read(slug)).prices);
  }
  assert.deepEqual([sell(a[0]).amount,sell(b[0]).amount],['5155.00','6325.00']);
  console.log('demo=5155.00, demo-b=6325.00. Tekil teslim, kamu REST alanları eşit. Bilinmeyen ve ikinci abonelik reddedildi.');
}

async function verifyChanges() {
  const messages=[];
  await connect('demo',payload=>messages.push(payload));
  async function change(cmd, expected) {
    const count=messages.length;
    assert.equal((await command(cmd)).status,expected);
    await until(()=>messages.length>count);
    const payload=messages.at(-1);
    assert.deepEqual(payload.prices,(await read()).prices);
    return payload;
  }
  assert.equal(sell(await change('rule','updated')).amount,'5100.00');
  assert.equal(sell(await change('manual','updated')).amount,'5222.50');
  assert.equal((await change('usd','accepted')).prices.find(p=>p.symbol==='USD_TRY').amount,'35.00');
  const filtered=await change('subset','updated');
  assert.deepEqual(filtered.prices.map(p=>p.symbol),['USD_TRY','USD_TRY']);
  assert.equal((await command('manual')).status,'conflict');
  assert.equal((await command('usd')).status,'accepted');
  await sleep(250);
  assert.equal(messages.length,4);
  console.log('Makas, manuel, döviz ve seçim kamu verisiyle eşit. Çakışma ve yinelenen gözlemde yeni yayın yok.');
}

async function reconnect() {
  const events=[];
  let restored;
  const c=await connect('demo',p=>events.push(sell(p).publicationVersion),p=>{restored=sell(p);});
  await publish(5100);
  await until(()=>events.length===1);
  const start=performance.now();
  c.drop();
  await until(()=>c.link.state===signal.HubConnectionState.Reconnecting);
  await publish(5200);
  await until(()=>restored);
  assert.equal(restored.publicationVersion,3);
  assert.equal(restored.amount,'5255.00');
  const ms=Math.round(performance.now()-start);
  await publish(5300);
  await until(()=>events.length===2);
  assert.deepEqual(events,[2,4]);
  console.log('WebSocket kesildi. v3 REST ile '+ms+' ms içinde alındı. Yeniden abonelikte v4 SignalR ile geldi.');
}

function stats(values) {
  const sorted=[...values].sort((a,b)=>a-b);
  return {n:sorted.length,p50:sorted[Math.ceil(sorted.length*.5)-1],
    p95:sorted[Math.ceil(sorted.length*.95)-1],max:sorted.at(-1)};
}

async function load() {
  const rest=mode==='rest';
  const users=Array.from({length:size},()=>new Map());
  const schedule=seconds===45 ? [12400] : [900,7200,13600];
  function accept(user,payload) {
    const row=sell(payload);
    if (!row || row.status!=='FRESH' || payload.prices.length!==14) {
      errors.push('Invalid quote');
      return;
    }
    if (!user.has(row.publicationVersion)) user.set(row.publicationVersion,{at:Date.now(),amount:row.amount});
  }
  // Initial connections and REST synchronisation are reported separately from steady-state traffic.
  for (let i=0; i<size; i+=20) {
    await Promise.all(users.slice(i,i+20).map(async user=>{
      if (!rest) await connect('demo', p=>accept(user,p));
      accept(user,await read());
      assert.equal(user.get(1).amount,'5050.00');
    }));
  }
  await sleep(250);
  const initial=await command('stats');
  const setupBytes=bytes(), setupGets=gets, setupPushes=pushes;
  const start=performance.now();
  const at=ms=>sleep(Math.max(0,start+ms-performance.now()));
  const samples=[initial.rss], changes=[];
  const sample=async ms=>{await at(ms);samples.push((await command('stats')).rss);};
  // Space control commands out to keep stdin/stdout request-reply pairs sequential.
  const sampling=(async()=>{
    for(let ms=500;ms<seconds*1000;ms+=1000)await sample(ms);
  })();
  const changesTask=(async()=>{
    for (const [i,t] of schedule.entries()) {
      await at(t);
      changes.push(await publish(5100+i*100));
    }
  })();
  const poll=users.map(async (user,i)=>{
    const phase=5000*(i+.5)/size;
    for (let ms=rest?phase:30000;ms<seconds*1000;ms+=rest?5000:30000) {
      await at(ms);
      accept(user,await read());
    }
  });
  await Promise.all([changesTask,sampling,...poll,at(seconds*1000)]);
  const end=await command('stats'), elapsed=performance.now()-start;
  samples.push(end.rss);
  const tcpBytes=bytes()-setupBytes;
  const observations=changes.map(({commitMs,version},i)=>users.map(user=>{
    const item=user.get(version);
    assert(item,'Missed version '+version);
    assert.equal(item.amount,['5155.00','5255.00','5355.00'][i]);
    return item.at-commitMs;
  }));
  const latency=stats(observations.flat());
  assert(latency.n===size*changes.length && latency.max<6000 && Math.min(...observations.flat())>=-1);
  assert.equal(gets-setupGets,size*(rest?seconds/5:Math.floor(seconds/30)));
  assert.equal(pushes-setupPushes,rest?0:size*changes.length);
  console.log(JSON.stringify({mode,size,seconds,elapsedMs:Math.round(elapsed),setupBytes,setupGets,
    tcpBytes,gets:gets-setupGets,pushes:pushes-setupPushes,
    cpuMs:Math.round(end.cpu-initial.cpu),cpuPct:+(100*(end.cpu-initial.cpu)/elapsed).toFixed(2),
    peakRssMiB:+(Math.max(...samples)/1048576).toFixed(1),latency,events:observations.map(stats)}));
}

try {
  base=(await command()).url;
  assert.match(base,/^http:\/\/127\.0\.0\.1:\d+$/);
  await publish(5000);
  await sleep(250);
  if (mode==='isolation') await isolation();
  else if (mode==='reconnect') await reconnect();
  else if (mode==='changes') await verifyChanges();
  else if (mode==='browser') await (await import('./browser.mjs')).verify(base,publish,require,command);
  else await load();
  assert.deepEqual(errors,[]);
} finally {
  await Promise.allSettled(clients.map(link=>link.stop()));
  agent.destroy();
  host.stdin.end('stop\n');
  assert.equal((await exit)[0],0);
}
