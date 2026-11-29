import test from 'node:test';
import assert from 'node:assert/strict';
import {ALLOWED_SEATS,PATHS,readJson,loadConfig,scheduledRelease} from '../src/config.mjs';
import {networkArgs} from '../src/browser.mjs';
import {parseMode} from '../src/book.mjs';
import {selectAllowed,periodFor,bookingRoute,assertScope,classifyResult,matchesBooking} from '../src/policy.mjs';

test('default seats are 042-046 and selection follows exact priority order',()=>{
 const defaults=['042','043','044','045','046'];
 assert.deepEqual(readJson(PATHS.configExample).seat_priority,defaults);
 assert.ok(loadConfig().seat_priority.every(s=>ALLOWED_SEATS.includes(s)));
 assert.equal(selectAllowed(['033','046','044','43','42'],defaults),'042');
 assert.equal(selectAllowed(['033','046','044','043'],defaults),'043');
 assert.equal(selectAllowed(['033','046','044'],defaults),'044');
 assert.equal(selectAllowed(['033','046'],defaults),'046');
 assert.equal(selectAllowed(['033','034'],defaults),null);
});
test('study periods include target date; different weeks cannot be substituted',()=>{
 assert.deepEqual(periodFor('11月09日 - 11月15日','2026-11-09'),{start:'2026-11-09',end:'2026-11-15',label:'11月09日 - 11月15日'});
 assert.equal(periodFor('11月02日 - 11月08日','2026-11-09'),null);
 assert.equal(periodFor('2026-11-09 - 2026-11-15','2027-11-09'),null);
 assert.equal(periodFor('01月01日 - 12月31日','not-a-date'),null);
 assert.equal(periodFor('预约周期未加载','2026-11-09'),null);
});
test('cross-year period is assigned to the right year',()=>{
 assert.equal(periodFor('12月28日 - 01月03日','2027-01-01').start,'2026-12-28');
 assert.equal(periodFor('2026-12-28 - 2027-01-03','2027-01-01').end,'2027-01-03');
});
test('ordinary-seat route and wrong room are rejected',()=>{
 assert.throws(()=>bookingRoute('https://libsrs.fudan.edu.cn/h5/index.html#/SeatScreening/1/seatSelect?area=10'),{code:'WRONG_ROUTE'});
 assert.throws(()=>bookingRoute('https://example.com/#/SeatScreening/1/studySelect?area=10'),{code:'WRONG_ROUTE'});
 assert.throws(()=>assertScope('理科馆-二层-研习空间(209)',loadConfig()),{code:'WRONG_ROOM'});
 assertScope('理科馆-二层-研习空间（203）',loadConfig());
});
test('only explicit success counts, not lack of a failure keyword',()=>{
 assert.equal(classifyResult('预约成功'),'success');
 assert.equal(classifyResult('预约失败'),'failed');
 for(const s of ['请求处理中','预约地点','已收到',''])assert.equal(classifyResult(s),'unknown');
});
test('submission guard binds seat ID and full period',()=>{
 const expected={space:123,begdate:'2026-11-09',enddate:'2026-11-15'};
 assert.equal(matchesBooking({...expected,authorization:'not-retained'},expected),true);
 assert.equal(matchesBooking({...expected,space:124},expected),false);
 assert.equal(matchesBooking({...expected,begdate:'2026-11-02'},expected),false);
});
test('Monday window uses Shanghai time and rejects late catch-up',()=>{
 const cfg=loadConfig();
 assert.equal(scheduledRelease(cfg,new Date('2026-11-08T23:55:00Z')).toISOString(),'2026-11-09T00:00:00.000Z');
 assert.throws(()=>scheduledRelease(cfg,new Date('2026-11-09T00:02:00Z')),/错过/);
 assert.throws(()=>scheduledRelease(cfg,new Date('2026-11-08T23:40:00Z')),/15分钟/);
 assert.throws(()=>scheduledRelease(cfg,new Date('2026-11-10T00:00:00Z')),/不是/);
});
test('default invocation cannot book; submission must be explicit',()=>{
 assert.equal(parseMode([]),'check');
 assert.equal(parseMode(['--check']),'check');
 assert.equal(parseMode(['--parallel']),'check');
 assert.equal(parseMode(['--parallel','--submit','--headless']),'submit');
 assert.equal(parseMode(['--dry-run']),'dry-run');
 assert.equal(parseMode(['--submit']),'submit');
 assert.throws(()=>parseMode(['--now']));
 assert.throws(()=>parseMode(['--submit','--dry-run']));
 assert.equal(parseMode(['--submit','--now','--seat=042']),'submit');
 assert.throws(()=>parseMode(['--seat=042','--seat=043']));
 assert.throws(()=>parseMode(['--seat=099']));
});
test('direct networking is scoped to browser launch args',()=>{
 assert.deepEqual(networkArgs({network_mode:'direct'}),['--no-proxy-server']);
 assert.deepEqual(networkArgs({network_mode:'system'}),[]);
});
