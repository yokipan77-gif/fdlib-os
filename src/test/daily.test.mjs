import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {browserPath} from '../browser.mjs';
import {rooms,isMedical} from '../catalog.mjs';
import {guardDaily,readDaily,selectDaily,submitDaily,parseDaily,receiptMatches} from '../daily.mjs';

const day='2027-01-01';
let browser;
before(async()=>{browser=await chromium.launch({executablePath:browserPath(),headless:true});});
after(async()=>{await browser?.close();});

function dataFor(room){
  const med=isMedical(room);
  const time={id:'100',status:1,start:'08:00',end:'22:00'};
  const date=[{day,times:[time]}];
  const list=(med?['3001','3002','3003']:['001','002','003']).map((name,i)=>({
    id:'s'+i,name,area:room.id,area_name:room.area,status:i===2?6:1,in_label:1,
  }));
  return {
    name:[room.building,room.floor,room.area].join('-'),list,
    meta:{params:med?{id:room.id}:{build_id:room.id},data:med?{
      name_merge:[room.building,room.floor,room.area].join('-'),type_name:'普通座位',date:{list:date}}:date},
    sample:{params:med?{id:room.id,day,start_time:time.start,end_time:time.end}:
      {area:room.id,day,segment:time.id,startTime:time.start,endTime:time.end},data:med?{list}:list},
  };
}
const main=rooms.find(r=>r.id==='6'&&!isMedical(r));
const east=rooms.find(r=>r.area.includes('(201室)'));
const medical=rooms.find(r=>r.area==='中文图书区');
for(const room of [main,east,medical]){
  test(room.area+' rejects changed date, region, duplicate seat, empty data, and stale time',()=>{
    for(const modify of [
      d=>d.sample.params.day='2027-01-02',d=>d.list[0].area='99',d=>d.list[0].area_name='别馆',
      d=>d.list[0].name=d.list[1].name,d=>d.list.length=0,
      d=>Object.assign(d.sample.params,{startTime:'07:00',start_time:'07:00'}),
    ]){
      const d=dataFor(room);modify(d);
      assert.throws(()=>parseDaily(room,day,d.meta,d.sample),{code:'MISMATCH'});
    }
  });
}

// All resources, including the confirmation URL, are fulfilled locally even if the guard regresses.
async function setup(t,room,{mode='ok',submit=true,canSend=()=>true}={}){
  const context=await browser.newContext({serviceWorkers:'block'});
  t.after(()=>context.close());
  const med=isMedical(room),ok=med?0:1;
  const {meta,sample,list,name}=dataFor(room),choices=list.slice(0,2).map(s=>s.name);
  const confirm=med?'/v4/space/confirm':'/api/Seat/confirm';
  const paths=med?['/v4/Space/map','/v4/Space/seat']:['/api/Seat/date','/api/Seat/seat'];
  let writes=0;
  const markup=med?
    '<div class="seatAppointment"><div class="slick-current"><div class="card"><span class="tag">医科馆</span>'+
    '<div class="card-title">'+room.area+'<p class="floor">'+room.floor+'</p></div></div></div>'+
    '<div class="selectDate"><div class="ant-radio-wrapper-checked">'+day+' 今天</div>'+
    '<div class="ant-radio-wrapper-checked">08:00 - 22:00</div></div>':
    '<div class="SeatSelect"><div class="seat-info"><div class="title">'+name+'</div></div>'+
    '<span class="reg-date active">01月01日 今天</span><span class="reg-time active">08:00 - 22:00</span>';
  const html='<meta charset="utf-8">'+markup+'<button onclick="show()">列表模式</button>'+
    '<div id="grid" class="'+(med?'seatList':'grid-seat')+'"></div>'+
    '<div class="'+(med?'rightBox-footer':'bottom')+'"><span id="chosen" class="'+(med?'leftText':'seat-selected')+'">-</span>'+
    '<button id="book" class="'+(med?'reserve-btn':'confirm')+'" onclick="bookSeat()">立即预约</button></div></div>'+
    '<div id="result"></div><script>'+
    'const state='+JSON.stringify({med,confirm,paths,meta:meta.params,sample:sample.params,name,choices,mode,day})+';'+
    '('+function(){
      const box=document.getElementById('result');
      let value;
      window.post=(url,data)=>fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}).then(r=>r.json()).catch(()=>null);
      window.post(state.paths[0],state.meta);
      window.post(state.paths[1],state.sample);
      window.show=()=>{
        for(const n of state.choices){
          const el=document.createElement('button');
          el.className=state.med?'seatItem':'btn';
          if(state.med)el.innerHTML='<span>'+n+'</span>';else el.textContent=n;
          el.onclick=()=>{value=n;document.getElementById('chosen').textContent='已选座位：'+value;};
          document.getElementById('grid').append(el);
        }
      };
      async function send(){
        if(state.mode==='changed')document.getElementById('chosen').textContent='已选座位：099';
        const response=await window.post(state.confirm,{opaque:'offline'});
        if(state.mode==='double')await window.post(state.confirm,{opaque:'offline'});
        if(!response||state.mode==='silent')return;
        box.innerHTML='<h3>预约成功</h3><p>'+(state.med?'时间：':'预约时间：')+
          state.day+(state.med?' 08:00~22:00地点：':' 08:00-22:00预约地点：')+
          state.name+(state.med?'座位：':'：')+(state.mode==='wrong'?value+'0':value)+'</p>';
      }
      window.bookSeat=()=>{
        if(!state.med)return send();
        box.innerHTML='<div class="ant-modal"><div class="van-list">使用须知 区域：'+state.name+
          ' 座位：'+(state.mode==='notice'?'3999':value)+' 时间：'+state.day+
          ' 08:00~22:00</div><button id="agree">已知晓</button></div>';
        document.getElementById('agree').onclick=send;
      };
    }.toString()+')()</script>';
  await context.route('**/*',route=>{
    const req=route.request(),path=new URL(req.url()).pathname;
    if(path==='/h5/index.html')return route.fulfill({contentType:'text/html',body:html});
    if(paths.includes(path))return route.fulfill({json:{code:ok,data:path===paths[0]?meta.data:sample.data}});
    if(path===confirm){
      writes++;
      if(mode==='lost')return route.abort();
      return route.fulfill({json:mode==='conflict'?{code:9,msg:'座位已被预约'}:{code:ok,msg:'预约成功'}});
    }
    return route.fulfill({status:404,body:'offline'});
  });
  const page=await context.newPage();
  page.setDefaultTimeout(3800);
  const guard=await guardDaily(page,room,day,{submit,canSend});
  const report=await readDaily(page,room,day);
  assert.equal(report.sample.free,2);
  assert.equal(report.sample.total,3);
  assert.deepEqual(report.sample.available,choices);
  report.candidate=choices[1];
  return {page,guard,report,writes:()=>writes,send:()=>submitDaily(page,report,guard,1200),confirm};
}

for(const room of [main,east,medical]){
  test(room.area+' read and watch block all confirmation attempts, including unrelated writes',async t=>{
    const f=await setup(t,room,{submit:false});
    assert.equal(await f.page.locator('#chosen').innerText(),'-');
    for(const path of [f.confirm,'/api/Seat/cancel','/v4/space/leave','/api/study/studyareabook'])
      await f.page.evaluate(url=>window.post(url,{}),path);
    assert.equal(f.writes(),0);assert.equal(f.guard.blocked,4);
  });
  test(room.area+' verifies the selected seat, time and receipt, suppressing a duplicate post',async t=>{
    const f=await setup(t,room,{mode:'double'});
    assert.ok(await selectDaily(f.page,f.report));
    assert.equal((await f.send()).status,'success');
    assert.equal(f.writes(),1);assert.equal(f.guard.blocked,1);
  });
}
test('ordinary and medical failures never become a success',async t=>{
  for(const [room,mode,count] of [[main,'lost',1],[medical,'wrong',1],[main,'changed',0],[medical,'notice',0],[main,'cutoff',0]]){
    const f=await setup(t,room,{mode,canSend:()=>mode!=='cutoff'});
    await selectDaily(f.page,f.report);
    await assert.rejects(f.send(),{code:count?'RESULT_UNKNOWN':mode==='notice'?'MISMATCH':'NOT_SENT'});
    assert.equal(f.writes(),count);
  }
});
test('exact rejection is distinguished from a matching text fragment in an unrelated result',async t=>{
  const f=await setup(t,main,{mode:'conflict'});
  await selectDaily(f.page,f.report);
  assert.equal((await f.send()).status,'failed');
  assert.equal(receiptMatches('预约成功 预约时间：2027-01-02 08:00-22:00 预约地点：文科馆-二层-政经法阅览室(211)：002',f.report),false);
});
