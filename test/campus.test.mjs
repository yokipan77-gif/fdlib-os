import test from 'node:test';
import assert from 'node:assert/strict';
import {rooms,isMedical,campuses,listCampus,datesFor,releaseAt,checkDay,seatName,findRoom} from '../src/catalog.mjs';
import {seatList,menuTarget} from '../src/preferences.mjs';
import {executeOrdered} from '../src/ordered.mjs';
import {BatchGate,executeBatch} from '../src/parallel-batch.mjs';
import {Stop} from '../src/policy.mjs';

const first=kind=>rooms.find(r=>r.kind===kind);
test('campus directory covers all observed locations with site-local IDs and reversible labels',()=>{
  assert.deepEqual(campuses,['江湾','邯郸','张江','枫林']);
  assert.deepEqual(campuses.map(k=>rooms.filter(r=>r.campus===k).length),[5,9,0,17]);
  assert.match(listCampus('张江'),/待核实[\s\S]*https:/);
  assert.equal(new Set(rooms.map(r=>[isMedical(r),r.id].join('/'))).size,31);
  for(const r of rooms){
    assert.ok(listCampus(r.campus).includes(r.area));
    for(const n of r.ranges.flat()){
      const name=seatName(r,n);
      const selected=menuTarget(r,name);
      assert.equal(findRoom(selected),r);
      assert.deepEqual(selected.seat_priority,[name]);
    }
  }
});
test('B1 and upper floor numbers preserve prefixes, disjoint ranges and priorities',()=>{
  const b=rooms.find(r=>r.area==='自修B区'),s=rooms.find(r=>r.area==='中文图书区');
  assert.deepEqual(seatList('b074, B073, 75-B076',b),['B074','B073','B075','B076']);
  assert.deepEqual(seatList('3235 3001-3002',s),['3235','3001','3002']);
  for(const seats of ['B072','B325','B073,73','073-080'])assert.throws(()=>seatList(seats,b));
  for(const seats of ['001','B001','3021','3020-3029','3236'])assert.throws(()=>seatList(seats,s));
  assert.throws(()=>seatList('083',rooms.find(r=>r.area.includes('B304'))));
});
const examples=[
  ['daily','2027-01-01','2026-12-30T21:30:00+08:00'],
  ['study','2027-01-03','2026-12-28T08:00:00+08:00'],
  ['medical','2027-01-01','2026-12-31T12:00:00+08:00'],
  ['b1','2027-01-01','2027-01-01T00:00:00+08:00'],
];
for(const [kind,day,stamp] of examples)test(kind+' guards -1/0/+1 second in Shanghai including year boundaries',async()=>{
  const expected=Date.parse(stamp);
  for(const room of rooms.filter(r=>r.kind===kind)){
    const notBefore=releaseAt(room,day);
    assert.equal(notBefore,expected);
    for(const diff of [-1000,0,1000]){
      const times=[],reads=[],delays=[];
      let now=expected+diff;
      const result=await executeOrdered({seats:['x'],notBefore,now:()=>now,delay:async ms=>{delays.push(ms);now+=ms;},
        read:async()=>{reads.push(now);return {candidate:'x'};},
        send:async(report,sent)=>{times.push(now);sent();return {status:'success'};}});
      assert.deepEqual(delays,diff<0?[1000]:[]);
      assert.deepEqual(times,[Math.max(expected,expected+diff)]);
      assert.deepEqual(reads,times);
      assert.equal(result.submitted,1);
    }
  }
});
test('only the specified dates are selectable, independent of Windows time zone',()=>{
  const now=new Date('2026-12-31T15:59:00Z');
  assert.deepEqual(datesFor(first('b1'),now),['2026-12-31']);
  assert.deepEqual(datesFor(first('medical'),now),['2026-12-31','2027-01-01']);
  assert.deepEqual(datesFor(first('daily'),now),['2026-12-31','2027-01-01','2027-01-02']);
  assert.deepEqual(datesFor(first('study'),now),['2026-12-31','2027-01-04']);
  assert.throws(()=>checkDay(first('b1'),'2027-01-01',now));
  assert.throws(()=>checkDay(first('daily'),'2026-12-31',new Date('2026-12-31T16:00Z')));
  assert.throws(()=>releaseAt(first('study'),'2026-02-29'));
});
test('paired control: two available seats, responses delayed one tick, new flow admits only the first',async()=>{
  const seats=['011','010'],old=[],next=[];
  const workers=seats.map(seat=>({seat,context:{close:async()=>{}},guard:{sent:0,blocked:0}}));
  const simulated=()=>new Promise(resolve=>setImmediate(()=>resolve({status:'success'})));
  const legacy=await executeBatch(workers,new BatchGate(seats),{mode:'submit',deadlineMs:3000,
    refresh:async()=>{},inspect:async()=>({status:'ready',submitReady:true}),
    submit:async w=>{old.push(w.seat);w.guard.sent++;return simulated();}});
  const ordered=await executeOrdered({seats,read:async p=>({candidate:p[0]}),
    send:async(r,sent)=>{next.push(r.candidate);sent();return simulated();}});
  assert.deepEqual(old,seats);assert.equal(legacy.needsReview,true);
  assert.deepEqual(next,['011']);assert.deepEqual(ordered.winners,['011']);
});
test('a definite seat conflict reads a fresh snapshot before trying the next candidate',async()=>{
  const seen=[],submitted=[];
  const result=await executeOrdered({seats:['011','010'],delay:async()=>{},
    read:async p=>{seen.push(p);return {candidate:p[0]};},
    send:async(r,sent)=>{sent();submitted.push(r.candidate);
      return submitted.length===1?{status:'failed',message:'座位已被预约'}:{status:'success'};}});
  assert.deepEqual(seen,[['011','010'],['010']]);assert.deepEqual(submitted,['011','010']);
  assert.equal(result.submitted,2);assert.deepEqual(result.winners,['010']);
});
test('missing response, invalid fallback, stop during read and rate limiting never admit another request',async()=>{
  for(const issue of ['unknown','invalid','abort','rate','policy']){
    const controller=new AbortController();
    let writes=0;
    const result=await executeOrdered({seats:['001','002'],signal:controller.signal,
      read:async()=>{
        if(issue==='rate')throw new Stop('RATE_LIMITED','limited');
        if(issue==='abort')controller.abort();
        return {candidate:issue==='invalid'?'099':'001'};
      },send:async(r,sent)=>{
        writes++;sent();
        if(issue==='policy')return {status:'failed',message:'不符合预约资格'};
        throw new Error('no response');
      }});
    assert.equal(writes,['unknown','policy'].includes(issue)?1:0);
    if(issue==='unknown')assert.equal(result.needsReview,true);
    if(issue==='rate')assert.equal(result.stopReason,'RATE_LIMITED');
    assert.notEqual(result.status,'success');
  }
});
test('watch never selects even when free, and waiting is cancellable before any read',async()=>{
  for(const waiting of [true,false]){
    const ctl=new AbortController();let reads=0,writes=0;
    const result=await executeOrdered({seats:['001'],monitor:!waiting,notBefore:waiting?Date.now()+60000:0,
      signal:ctl.signal,delay:async()=>ctl.abort(),read:async()=>{reads++;return {candidate:'001'};},
      send:async()=>{writes++;}});
    assert.equal(reads,waiting?0:1);assert.equal(writes,0);assert.equal(result.stopReason,'INTERRUPTED');
  }
});
