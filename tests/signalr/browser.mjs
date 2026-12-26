import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { createServer } from 'node:net';

async function wait(check, ms=6000) {
  const until=performance.now()+ms;
  while (performance.now()<until) {
    if (await check()) return;
    await sleep(30);
  }
  throw new Error('Browser condition timeout: '+check.toString());
}

export async function verify(api, publish, require, command) {
  const socket=createServer();
  socket.listen(0,'127.0.0.1');
  await once(socket,'listening');
  const port=socket.address().port;
  await new Promise(resolve=>socket.close(resolve));
  const origin='http://127.0.0.1:'+port;
  const web=spawn('node',['node_modules/next/dist/bin/next','start','--hostname','127.0.0.1','--port',String(port)],{
    cwd:process.env.PRICE_BENCH_WEB || 'src/web',
    env:{...process.env,PRICING_API_URL:api,PRICE_HUB_URL:api+'/hubs/prices'},
    stdio:['ignore','ignore','inherit']
  });
  const stopped=once(web,'exit');
  let browser;
  try {
    await wait(async()=>fetch(origin).then(r=>r.ok).catch(()=>false),12000);
    browser=await require('playwright').chromium.launch({channel:process.env.PLAYWRIGHT_CHANNEL});
    const pages=[];
    for(const path of ['tv','vitrin','tv/demo']) {
      const page=await browser.newPage();
      const info={page,path,reads:[],messages:0,opens:0,block:path==='tv/demo'};
      pages.push(info);
      page.on('request',r=>{if (r.url().endsWith('/demo/prices')) info.reads.push(Date.now());});
      await page.routeWebSocket('**/hubs/prices',ws=>{
        if(info.block) { void ws.close(); return; }
        info.opens++;
        info.ws=ws;
        const server=ws.connectToServer();
        server.onMessage(data=>{
          if (String(data).includes('"Prices"')) info.messages++;
          ws.send(data);
        });
      });
      await page.goto(origin+'/'+path);
    }
    const show=async (info,version,amount)=>{
      await info.page.locator('[data-testid="price-amount"][data-version="'+version+'"][data-amount="'+amount+'"][data-status="FRESH"]')
        .waitFor({state:'attached',timeout:7500});
    };
    const [tv,ticker,fallback]=pages;
    await Promise.all(pages.map(info=>show(info,1,'5050.00')));
    await wait(()=>tv.reads.length>=2 && ticker.reads.length>=2);
    await sleep(200);
    const boot=[tv.reads.length,ticker.reads.length];
    const first=await publish(5100);
    await Promise.all([tv,ticker].map(info=>show(info,2,'5155.00')));
    const delay=Date.now()-first.commitMs;
    assert(delay<2500);
    assert.deepEqual([tv.reads.length,ticker.reads.length],boot);
    assert(tv.messages>0 && ticker.messages>0);
    await show(fallback,2,'5155.00');
    const interval=fallback.reads[1]-fallback.reads[0];
    assert(interval>=4700 && interval<=5700);
    tv.block=true;
    await tv.ws.close({code:1012,reason:'reconnect'});
    await wait(()=>tv.reads.length>boot[0]);
    await sleep(200);
    await publish(5200);
    tv.block=false;
    await wait(()=>tv.opens>=2);
    await show(tv,3,'5255.00');
    const prior=tv.messages;
    await publish(5300);
    await show(tv,4,'5355.00');
    assert(tv.messages>prior);
    assert.equal((await command('manual')).status,'updated');
    await show(tv,1,'5222.50');
    await show(tv,4,'5355.00');
    // WebSocket açıkken yalnızca PostgreSQL bildirim bağlantısı kesilsin.
    const before={reads:tv.reads.length, messages:tv.messages, opens:tv.opens};
    assert.equal((await command('disconnect-listener')).closed,true);
    await wait(()=>tv.reads.length>before.reads);
    await sleep(200);
    await publish(5400);
    await show(tv,5,'5455.00');
    assert.equal(tv.messages,before.messages);
    assert(tv.reads.length>=before.reads+2);
    await publish(5500);
    await show(tv,6,'5555.00');
    assert(tv.messages>before.messages);
    assert.equal(tv.opens,before.opens);
    // Sağlıklı bağlantıdaki ilk periyodik GET'i v7 yayımlanıncaya dek beklet.
    const lastSync=tv.reads.at(-1);
    const hold=Promise.withResolvers();
    let heldVersion;
    await tv.page.route('**/demo/prices',async route=>{
      const response=await route.fetch();
      heldVersion=(await response.json()).prices.find(p=>p.symbol==='XAU_FINE_GRAM' && p.direction==='SELL').publicationVersion;
      await hold.promise;
      await route.fulfill({response});
    },{times:1});
    await wait(()=>heldVersion!==undefined,35000);
    const syncMs=tv.reads.at(-1)-lastSync;
    assert(syncMs>=29000 && syncMs<34000);
    assert.equal(heldVersion,6);
    try {
      const updated=await publish(5600);
      // 5600 × 1,01 = 5656. Kural bir üst 5 TL katına yuvarlar.
      assert.equal(updated.version,7);
      await show(tv,7,'5660.00');
      const finished=tv.page.waitForEvent('requestfinished',r=>r.url().endsWith('/demo/prices'));
      hold.resolve();
      await finished;
    } finally {
      hold.resolve();
    }
    await sleep(300);
    await show(tv,7,'5660.00');
    console.log(JSON.stringify({browser:browser.version(),delay,interval,boot,subscriptions:tv.opens,
      syncMs,ordering:'v7 SignalR ile geldi. Gecikmiş REST v6 görünümü geri almadı.',
      listener:'LISTEN kesildi. WebSocket açık kaldı. v5 REST, v6 SignalR ile geldi.',
      result:'TV ve vitrin v2 ek GET olmadan geldi. WebSocket engelliyken REST çalıştı. Kesinti sonrası v3 REST, v4 SignalR. Manuel süre bitince otomatik fiyat geri geldi.'}));
  } finally {
    await browser?.close();
    web.kill();
    await stopped;
  }
}
