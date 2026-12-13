import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {chromium} from 'playwright-core';
import {browserPath,openReservation,tryAutoLogin} from '../src/browser.mjs';
import {SITE,loadConfig} from '../src/config.mjs';
import {observeStudy,installSubmissionGuard,enterStudy,openBoundStudy,inspectStudy,submitOnce,currentStudyCard,readCurrentStudy} from '../src/flow.mjs';

const fixture=fs.readFileSync(new URL('./fixtures/study.html',import.meta.url),'utf8');
const config={...loadConfig(),seat_priority:['039','037','038','040'],page_timeout_ms:3000};
let browser;
before(async()=>{browser=await chromium.launch({executablePath:browserPath(),headless:true,args:['--no-proxy-server']});});
after(async()=>{await browser?.close();});
test('UIS browser-filled credentials submit without reading local credentials',async t=>{
 const context=await browser.newContext();t.after(()=>context.close());
 await context.route('**/*',route=>route.fulfill({contentType:'text/html; charset=utf-8',body:'<input id="login-username" value="test-user"><input type="password" value="test-secret"><button onclick="window.clicked=(window.clicked||0)+1">登录</button>'}));
 const page=await context.newPage();await page.goto('https://id.fudan.edu.cn/');
 assert.equal(await tryAutoLogin(page),true);
 assert.equal(await page.evaluate(()=>window.clicked),1);
 await page.locator('input[type=password]').fill('');
 assert.equal(await tryAutoLogin(page),false);
 await page.locator('input[type=password]').fill('test-secret');
 await page.evaluate(()=>{const el=document.createElement('input');el.placeholder='验证码';document.body.append(el);});
 assert.equal(await tryAutoLogin(page),false);
 assert.equal(await page.evaluate(()=>window.clicked),1);
});
test('explicit UIS replaces a stale autofill pair on the official form only',async t=>{
 const context=await browser.newContext();t.after(()=>context.close());
 await context.route('**/*',route=>route.fulfill({contentType:'text/html; charset=utf-8',
   body:'<input id="login-username" value="previous"><input type="password" value="old"><button onclick="window.clicked=true">登录</button>'}));
 const page=await context.newPage();
 const credentials={username:'test-student',password:'test-only'};
 await page.goto('https://example.org/');
 assert.equal(await tryAutoLogin(page,credentials,true),false);
 assert.equal(await page.locator('input[type=password]').inputValue(),'old');
 await page.goto('https://id.fudan.edu.cn/');
 assert.equal(await tryAutoLogin(page,credentials,true),true);
 assert.equal(await page.locator('#login-username').inputValue(),credentials.username);
 assert.equal(await page.locator('input[type=password]').inputValue(),credentials.password);
 assert.equal(await page.evaluate(()=>window.clicked),true);
});
async function setup(t,opt={}){
 const context=await browser.newContext({viewport:{width:1440,height:1000}});
 t.after(()=>context.close());
 const calls={booking:[],details:[],documents:0};
 // Every request is fulfilled locally. These tests never contact Fudan or use stored credentials.
 await context.route('**/*',async route=>{
  const request=route.request(),u=new URL(request.url());
  if(u.pathname==='/h5/index.html'){calls.documents++;return route.fulfill({contentType:'text/html',body:fixture});}
  if(u.pathname==='/reserve/index/list')return route.fulfill({json:{code:opt.invalidLogin?10001:0,data:[]}});
  if(u.pathname==='/api/Study/StudyAreaDetail'){
   const params=request.postDataJSON();calls.details.push(params);
   const names=opt.names||['033','040','038','037','039'];
   const data={code:opt.detailFailure||(opt.failNextWeek&&params.begdate==='2026-11-09')?0:1,areainfo:{nameMerge:opt.room||'理科馆-二层-研习空间(203)'},
    data:names.map((name,i)=>({id:100+i,name,status:1,in_label:1}))};
   return route.fulfill({json:data});
  }
  if(u.pathname==='/api/Study/StudyAreaBook'){
   calls.booking.push(request.postDataJSON());
   return route.fulfill({json:{code:opt.bookFailure?0:1,msg:opt.bookFailure?'座位已被预约':'预约成功'}});
  }
  return route.fulfill({status:404,body:'Offline fixture: unknown route'});
 });
 await context.addInitScript(o=>{window.fixtureOptions=o;sessionStorage.setItem('token','offline-test-token');},opt);
 const guard=await installSubmissionGuard(context,{submit:Boolean(opt.submit)});
 const page=await context.newPage();
 page.setDefaultTimeout(3000);
 const observer=observeStudy(page);
 await page.goto(SITE.seats);
 return {page,guard,observer,calls};
}
async function prepared(t,opt={}){
 const s=await setup(t,opt);
 s.binding=await enterStudy(s.page,config,s.observer);
 return s;
}
const currentCard='研习座位\n当日未签到\n理科馆-二层-研习空间(203) : 025\n预约时间 : 2026-05-12 至 2026-05-12\n区域平面图';
test('a current card must be a study reservation in the exact room covering the requested date',()=>{
 const day='2026-05-12';
 assert.deepEqual(currentStudyCard(currentCard,config,day),{seat:'025',start:day,end:day});
 assert.equal(currentStudyCard(currentCard,config,'2026-05-13'),null);
 for(const card of [currentCard.replace('203','209'),currentCard.replace('研习座位','普通座位'),
   currentCard.replace('025','0251'),currentCard.replace('预约时间','其他日期')]){
   assert.equal(currentStudyCard(card,config,day),null);
 }
});
test('read-only confirmation uses a visible homepage card, without submitting or cancelling',async t=>{
 const s=await setup(t);
 await s.page.evaluate(text=>{
   window.addEventListener('hashchange',()=>{
     for(const hidden of [true,false]){
       const el=document.createElement('div');
       el.className='appointmentItem';el.hidden=hidden;el.innerText=text;
       document.body.append(el);
     }
   });
 },currentCard);
 assert.equal((await readCurrentStudy(s.page,config,'2026-05-12')).seat,'025');
 assert.equal(s.guard.sent,0);assert.equal(s.guard.blocked,0);assert.equal(s.calls.booking.length,0);
});
test('waits for delayed search navigation before opening studySelect203',async t=>{
 const s=await prepared(t);
 assert.deepEqual(s.binding,{area:'10'});
 assert.match(s.page.url(),/studySelect/);
 await s.page.waitForTimeout(350);
 assert.match(s.page.url(),/studySelect/);
 assert.equal(s.calls.booking.length,0);
});
test('other study location uses its own verified binding and seat ID through success',async t=>{
 const other={...config,building:'新馆',floor:'三层',area:'研习空间(209)',seat_priority:['077']};
 const title='新馆-三层-研习空间(209)';
 const s=await setup(t,{building:other.building,floor:other.floor,room:title,resultRoom:title,names:['018','077'],submit:true});
 const binding=await enterStudy(s.page,other,s.observer);
 assert.equal(binding.area,'99');
 const report=await inspectStudy(s.page,other,s.observer,'2026-11-09',{select:true});
 assert.equal(report.candidate,'077');
 assert.equal((await submitOnce(s.page,other,report,s.guard,{timeout:2000})).status,'success');
 assert.deepEqual(s.calls.booking,[{space:101,begdate:'2026-11-09',enddate:'2026-11-15'}]);
});
test('read-only inspect selects correct period but never selects or books a seat',async t=>{
 const s=await prepared(t);
 const r=await inspectStudy(s.page,config,s.observer,'2026-11-09');
 assert.equal(r.period.start,'2026-11-09');
 assert.equal(r.candidate,'039');
 assert.equal(r.selected,false);
 assert.equal(await s.page.evaluate(()=>window.selectionClicks||0),0);
 assert.equal(s.calls.booking.length,0);
});
test('dry run verifies selected039 and enabled button without submission',async t=>{
 const s=await prepared(t);
 const r=await inspectStudy(s.page,config,s.observer,'2026-11-09',{select:true});
 assert.equal(r.status,'ready');assert.equal(r.candidate,'039');
 assert.equal(s.calls.booking.length,0);
 // Even an unexpected submit click must be blocked by the network guard.
 await s.page.locator('.confirm').click();
 await s.page.waitForFunction(()=>window.submitClicks===1);
 await new Promise(resolve=>setTimeout(resolve,100));
 assert.equal(s.guard.blocked,1);assert.equal(s.calls.booking.length,0);
});
test('fallback is limited to allowed seats in user order',async t=>{
 const s=await prepared(t,{names:['033','040','038','037']});
 const r=await inspectStudy(s.page,config,s.observer,'2026-11-09',{select:true});
 assert.equal(r.candidate,'037');assert.equal(r.status,'ready');
});
test('full reports full without selecting or submitting',async t=>{
 const s=await prepared(t,{names:[]});
 const r=await inspectStudy(s.page,config,s.observer,'2026-11-09',{select:true});
 assert.equal(r.status,'full');assert.equal(r.free,0);
 assert.equal(await s.page.evaluate(()=>window.selectionClicks||0),0);
 assert.equal(s.calls.booking.length,0);
});
test('other seats available does not cause forbidden fallback',async t=>{
 const s=await prepared(t,{names:['033','034']});
 const r=await inspectStudy(s.page,config,s.observer,'2026-11-09',{select:true});
 assert.equal(r.status,'allowed_full');assert.equal(r.selected,false);
 assert.equal(s.calls.booking.length,0);
});
test('wrong room data stops rather than using a matching seat number elsewhere',async t=>{
 const s=await setup(t,{room:'理科馆-二层-研习空间(209)'});
 await assert.rejects(()=>enterStudy(s.page,config,s.observer),{code:'WRONG_ROOM'});
 assert.equal(s.calls.booking.length,0);
});
test('unpublished target week does not fall back to old week',async t=>{
 const s=await prepared(t);
 await assert.rejects(()=>inspectStudy(s.page,config,s.observer,'2026-11-16',{select:true}),{code:'PERIOD_UNAVAILABLE'});
 assert.equal(s.calls.booking.length,0);
});
test('disabled reservation button is not mistaken for full',async t=>{
 const s=await prepared(t,{notOpen:true});
 const r=await inspectStudy(s.page,config,s.observer,'2026-11-09',{select:true});
 assert.equal(r.status,'not_open');assert.equal(r.submitReady,false);
 assert.equal(s.calls.booking.length,0);
});
test('release refresh really reloads an identical route and reads fresh data',async t=>{
 const s=await prepared(t);
 const before=s.calls.documents,requests=s.calls.details.length;
 await openBoundStudy(s.page,config,s.observer,s.binding,'2026-11-09');
 assert.equal(s.calls.documents,before+1);
 assert.ok(s.calls.details.length>requests);
});
test('one explicit success is required and duplicate submit request is blocked',async t=>{
 const s=await prepared(t,{submit:true,doubleSubmit:true});
 const r=await inspectStudy(s.page,config,s.observer,'2026-11-09',{select:true});
 const result=await submitOnce(s.page,config,r,s.guard,{timeout:2000});
 assert.equal(result.status,'success');
 assert.equal(s.calls.booking.length,1);assert.equal(s.guard.sent,1);assert.equal(s.guard.blocked,1);
 assert.equal(s.calls.booking[0].begdate,'2026-11-09');
 assert.equal(s.calls.booking[0].space,r.expected.space);
});
test('explicit server rejection is failure and never triggers another seat',async t=>{
 const s=await prepared(t,{submit:true,bookFailure:true});
 const r=await inspectStudy(s.page,config,s.observer,'2026-11-09',{select:true});
 assert.equal((await submitOnce(s.page,config,r,s.guard,{timeout:2000})).status,'failed');
 assert.equal(s.calls.booking.length,1);
});
test('unknown result stops after one request without guessing success',async t=>{
 const s=await prepared(t,{submit:true,unknownHeader:true});
 const r=await inspectStudy(s.page,config,s.observer,'2026-11-09',{select:true});
 await assert.rejects(()=>submitOnce(s.page,config,r,s.guard,{timeout:1000}),{code:'RESULT_UNKNOWN'});
 assert.equal(s.calls.booking.length,1);assert.equal(s.guard.armed,false);
});
test('changed period before submit is rejected before any request',async t=>{
 const s=await prepared(t,{submit:true});
 const r=await inspectStudy(s.page,config,s.observer,'2026-11-09',{select:true});
 await s.page.locator('.reg-date').first().click();
 await assert.rejects(()=>submitOnce(s.page,config,r,s.guard,{timeout:1000}),{code:'WRONG_PERIOD'});
 assert.equal(s.calls.booking.length,0);
});
test('request guard rejects wrong seat ID even when armed',async t=>{
 const s=await prepared(t,{submit:true});
 const r=await inspectStudy(s.page,config,s.observer,'2026-11-09',{select:true});
 s.guard.armed=true;s.guard.expected={...r.expected,space:9999};
 await s.page.locator('.confirm').click();
 await new Promise(resolve=>setTimeout(resolve,100));
 assert.equal(s.guard.sent,0);assert.equal(s.guard.blocked,1);assert.equal(s.calls.booking.length,0);
});
test('failed target-period data never uses old displayed seats as fresh availability',async t=>{
 const s=await prepared(t,{failNextWeek:true});
 await assert.rejects(()=>inspectStudy(s.page,config,s.observer,'2026-11-09',{select:true}),{code:'DATA_FAILED'});
 assert.equal(s.calls.booking.length,0);
});
test('stale token and visible shell do not prove a successful login',async t=>{
 const s=await setup(t,{invalidLogin:true});
 await assert.rejects(()=>openReservation(s.page,{...config,headless:true,login_timeout_ms:600},()=>{}, {manual:true}),/超时/);
 assert.equal(s.calls.booking.length,0);
});
test('valid authenticated list response is required for login readiness',async t=>{
 const s=await setup(t);
 // No UserInfo is supplied, so this test must not write a fake saved session.
 await openReservation(s.page,{...config,headless:true,login_timeout_ms:1500},()=>{}, {manual:true});
 assert.equal(s.calls.booking.length,0);
});
test('restoring a token still enters normal login bootstrap before reservation data',async t=>{
 const s=await setup(t,{requireBootstrap:true});
 assert.equal(await s.page.locator('.roomItem').count(),0);
 await openReservation(s.page,{...config,headless:true,login_timeout_ms:2000},()=>{}, {manual:true});
 assert.equal(await s.page.evaluate(()=>sessionStorage.getItem('fixture-bootstrapped')),'1');
 assert.ok(await s.page.locator('.roomItem').count()>0);
 assert.equal(s.calls.booking.length,0);
});
test('UIS home with query parameters continues to authenticated seat list',async t=>{
 const s=await setup(t,{homeQuery:true});
 await openReservation(s.page,{...config,headless:true,login_timeout_ms:2000},()=>{}, {manual:true});
 assert.ok(s.page.url().includes('/SeatScreening/1'));
 assert.ok(await s.page.locator('.roomItem').count()>0);
 assert.equal(s.calls.booking.length,0);
});
test('no response UI after submit remains unknown and is never retried',async t=>{
 const s=await prepared(t,{submit:true,noResult:true});
 const r=await inspectStudy(s.page,config,s.observer,'2026-11-09',{select:true});
 await assert.rejects(()=>submitOnce(s.page,config,r,s.guard,{timeout:400}),{code:'RESULT_UNKNOWN'});
 assert.equal(s.calls.booking.length,1);
});
test('success for a different room is not reported as success',async t=>{
 const s=await prepared(t,{submit:true,resultRoom:'理科馆-二层-研习空间(209)'});
 const r=await inspectStudy(s.page,config,s.observer,'2026-11-09',{select:true});
 await assert.rejects(()=>submitOnce(s.page,config,r,s.guard,{timeout:1000}),{code:'RESULT_UNKNOWN'});
 assert.equal(s.calls.booking.length,1);
});
