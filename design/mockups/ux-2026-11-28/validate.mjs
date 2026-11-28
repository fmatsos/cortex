import { chromium } from '@playwright/test';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
const dir=fileURLToPath(new URL('.',import.meta.url));
const browser=await chromium.launch({channel:'chrome',headless:true,args:['--no-sandbox']});
const page=await browser.newPage({viewport:{width:1540,height:1120}});
const errors=[],requests=[],checks=[];
page.on('pageerror',e=>errors.push(e.message));
page.on('request',r=>{if(!r.url().startsWith('file:')&&!r.url().startsWith('data:'))requests.push(r.url())});
const source=await readFile(dir+'mockup.html','utf8');
new Function(source.match(/<script>([\s\S]*?)<\/script>/)[1]);
assert(!/[\p{Extended_Pictographic}\u2500-\u257f]/u.test(source.replace(/base64,[A-Za-z0-9+/=]+/g,'')),'No emoji/pictograms/box drawing');
await page.goto(new URL('mockup.html',import.meta.url).href);
await page.evaluate(()=>document.fonts.ready);
const screenNames=await page.locator('#screen-select option').evaluateAll(els=>els.map(e=>e.value));
await mkdir(dir+'screenshots',{recursive:true});
const measures=[];
for(const theme of ['light','dark']){
 await page.evaluate(themeName=>theme(themeName),theme);
 for(const [frame,width] of [['phone',390],['tablet',820],['desktop',1440]]){
  await page.locator(`.frames [data-frame=${frame}]`).click();
  for(const screen of screenNames){
   await page.evaluate(()=>{state.space='veille'});
   await page.selectOption('#screen-select',screen);
   if(screen==='command')await page.keyboard.press('Escape');
   const metrics=await page.evaluate(()=>{
    const main=document.querySelector('#main-scroll'),device=document.querySelector('#device');
    const ids=[...document.querySelectorAll('[id]')].map(el=>el.id);
    return {device:Math.round(device.getBoundingClientRect().width),overflow:main.scrollWidth>main.clientWidth+1,bodyOverflow:document.documentElement.scrollWidth>innerWidth+1,duplicateIds:ids.filter((id,i)=>ids.indexOf(id)!==i),h1:document.querySelectorAll('main h1').length,smallTargets:[...document.querySelectorAll('main button,main a,.app-header button,.bottom-nav a,.bottom-nav button')].filter(el=>{const r=el.getBoundingClientRect();return r.width>0&&r.height>0&&(r.height<43.5||r.width<43.5)}).map(el=>({text:el.textContent.slice(0,40),w:el.getBoundingClientRect().width,h:el.getBoundingClientRect().height}))};
   });
   assert.equal(metrics.device,width);
   assert(!metrics.overflow,`${frame}/${theme}/${screen}: horizontal content overflow`);
   assert(!metrics.bodyOverflow,`${frame}/${theme}/${screen}: horizontal document overflow`);
   assert.equal(metrics.duplicateIds.length,0,`duplicate ids: ${metrics.duplicateIds}`);
   assert(metrics.h1>0);
   assert.equal(metrics.smallTargets.length,0,`small targets ${frame}/${screen}: ${JSON.stringify(metrics.smallTargets)}`);
   measures.push({theme,frame,screen,width,overflow:false});
   if((frame==='phone'&&['home','search','article','add','assistant','activity'].includes(screen))||(frame==='desktop'&&['home','search','assistant'].includes(screen)))await page.locator('#device').screenshot({path:dir+`screenshots/${screen}-${frame}-${theme}.png`});
  }
 }
}
checks.push('96 screen/theme/frame combinations: widths, no overflow, unique IDs, headings, isolated touch targets >=44px');
await page.setViewportSize({width:390,height:844});await page.locator('.frames [data-frame=real]').click();
for(const screen of screenNames){await page.selectOption('#screen-select',screen);if(screen==='command')await page.keyboard.press('Escape');assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'actual phone width overflow')}
checks.push('16 screens at real 390px browser width');
await page.setViewportSize({width:1540,height:1120});await page.locator('.frames [data-frame=phone]').click();
await page.selectOption('#screen-select','search');
await page.locator('#query').fill('mémoire et réunions');await page.locator('#query').press('Enter');
await page.locator('[data-action=scope]').click();
await page.locator('#overlay input[value=archives]').check();await page.getByRole('button',{name:'Appliquer le périmètre'}).click();
assert.equal(await page.locator('#query').inputValue(),'mémoire et réunions');
assert(await page.locator('[data-action=scope]').textContent().then(t=>t.includes('Tous mes espaces')));
await page.locator('.result-title').first().click();await page.locator('main [data-screen=search]').first().click();assert.equal(await page.locator('#query').inputValue(),'mémoire et réunions');
checks.push('Search → scope → article → results preserves query and scope during visit');
await page.locator('[data-action=ask]').click();assert(await page.locator('.question').textContent().then(t=>t.includes('mémoire et réunions')));
await page.locator('#question').fill('Quelles décisions conserver ?');await page.locator('.composer button[type=submit]').click();await page.locator('[data-action=stop-answer]').click();assert.equal(await page.locator('[data-action=stop-answer]').count(),0);
checks.push('Assistant handoff, explicit send and stop');
await page.selectOption('#screen-select','add');await page.locator('#note-title').fill('Décision vérifiable');await page.locator('#note-body').fill('## Décision\nConserver la source originale.');await page.locator('[data-action=editmode][data-value=preview]').click();assert(await page.locator('.prose').textContent().then(t=>t.includes('Décision vérifiable')));await page.locator('[data-action=editmode][data-value=write]').click();assert.equal(await page.locator('#note-body').inputValue(),'## Décision\nConserver la source originale.');
await page.locator('#import-md').setInputFiles({name:'note.md',mimeType:'text/markdown',buffer:Buffer.from('# Note importée\n\nUn autre texte.')});await page.locator('#overlay [data-action=close-dialog]').last().click();assert.equal(await page.locator('#note-title').inputValue(),'Décision vérifiable');
await page.locator('[data-action=addtab][data-value=resource]').click();await page.locator('[data-action=resource-mode][data-value=files]').click();await page.locator('#files').setInputFiles({name:'compte-rendu.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4 demo')});assert(await page.locator('.file-list').textContent().then(t=>t.includes('compte-rendu.pdf')));await page.locator('[data-action=remove-file]').click();assert.equal(await page.locator('.file-list li').count(),0);
await page.locator('[data-action=addtab][data-value=note]').click();await page.locator('form[data-form=capture] button[type=submit]').click();await page.locator('main [data-screen=queue]').click();await page.locator('[data-action=queue-start]').click();await page.locator('[data-action=queue-network]').click();assert(await page.locator('.warning').textContent().then(t=>t.includes('Suivi interrompu')));await page.locator('[data-action=queue-reconnect]').click();await page.waitForFunction(()=>!state.queueRunning,{},{timeout:12000});assert(await page.locator('main').textContent().then(t=>t.includes('Le wiki a été reconstruit')));
checks.push('Capture draft, preview, protected import, attachments, receipt, queue network recovery and completion');
for(const tab of ['news','log','tags','review']){await page.selectOption('#screen-select','activity');await page.locator(`[data-action=activity][data-value=${tab}]`).click();assert.equal(await page.locator('[role=tab][aria-selected=true]').getAttribute('data-value'),tab)}
checks.push('All activity tabs');
await page.selectOption('#screen-select','spaces');await page.locator('#space-filter').fill('introuvable');assert(await page.locator('#spaces-empty').isVisible());await page.locator('#space-filter').fill('Réunions');await page.locator('[data-action=open-space][data-value=reunions]').click();assert(await page.locator('h1').textContent().then(t=>t.includes('décisions')));
checks.push('Space filter, empty result and switching');
await page.selectOption('#screen-select','home');await page.locator('[data-action=command]').click();await page.keyboard.press('ArrowDown');assert.equal(await page.evaluate(()=>document.activeElement.dataset.action),'command-search');await page.keyboard.press('Escape');assert.equal(await page.evaluate(()=>document.activeElement.dataset.action),'command');
for(const kind of ['scope','spaces','account','more']){await page.evaluate(k=>openDialog(k),kind);assert(await page.locator('#overlay').isVisible());await page.keyboard.press('Escape')}
checks.push('Command arrow navigation, Escape and focus return; scope/space/account/navigation dialogs');
const contrast=await page.evaluate(()=>{
 const rgb=hex=>(hex.length===3?hex.split('').map(c=>c+c).join(''):hex).match(/\w\w/g).map(x=>parseInt(x,16)/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4),lum=h=>rgb(h.slice(1)).reduce((n,v,i)=>n+v*[.2126,.7152,.0722][i],0),ratio=(a,b)=>{const x=lum(a),y=lum(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05)};
 return ['light','dark'].flatMap(mode=>{theme(mode);const s=getComputedStyle(document.documentElement),v=k=>s.getPropertyValue('--'+k).trim();return [['fg','bg'],['dim','bg'],['primary','bg'],['on-primary','primary'],['on-accent','accent'],['on-warning','warning']].map(([a,b])=>({theme:mode,pair:a+'/'+b,ratio:ratio(v(a),v(b))}))});
});
for(const row of contrast)assert(row.ratio>=4.5,JSON.stringify(row));checks.push('12 text/token contrast pairs >=4.5:1');
await page.emulateMedia({colorScheme:'dark'});await page.evaluate(()=>theme('system'));assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()),'#171c1b');await page.evaluate(()=>theme('light'));assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()),'#fff');checks.push('System dark theme and manual light override');
assert.deepEqual(errors,[]);assert.deepEqual(requests,[]);
const result={status:'passed',browser:'system Chrome via Playwright',checks,screenCombinations:measures.length,realWidthScreens:screenNames.length,contrast,consoleErrors:errors,externalRequests:requests,limits:['Source review only for existing app; no application build or app test suites run.','No screen-reader or real-device assessment; token contrast and browser geometry checks are not an exhaustive accessibility audit.'],screens:measures};
await writeFile(dir+'validation.json',JSON.stringify(result,null,2)+'\n');await browser.close();console.log(JSON.stringify({status:result.status,checks:checks.length,combinations:measures.length,externalRequests:requests.length,consoleErrors:errors.length},null,2));
