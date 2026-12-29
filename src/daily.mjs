// Normal seat pages. Only the official UI creates requests. Never construct a booking payload.
import {SITE} from './config.mjs';
import {clean,Stop} from './policy.mjs';
import {MEDICAL,isMedical} from './catalog.mjs';

const endpoints={
  daily:{origin:SITE.origin,route:'/SeatScreening/1/seatSelect',id:'area',seats:'/api/seat/seat',
    meta:'/api/seat/date',confirm:'/api/seat/confirm',ok:1,root:'.SeatSelect',grid:'.grid-seat .btn',button:'.bottom button.confirm'},
  medical:{origin:MEDICAL,route:'/seat/appointment',id:'id',seats:'/v4/space/seat',
    meta:'/v4/space/map',confirm:'/v4/space/confirm',ok:0,root:'.seatAppointment',grid:'.seatList .seatItem',button:'.rightBox-footer .reserve-btn'},
};
const siteFor=room=>endpoints[isMedical(room)?'medical':'daily'];
const fullName=room=>[room.building,room.floor,room.area].join('-');
const ensure=(pass,message)=>{if(!pass)throw new Stop('MISMATCH',message+'，已停止。');};
const unknown=()=>new Stop('RESULT_UNKNOWN','提交结果不明确，请到对应馆的「我的中心」核对。');
const text=(root,selector)=>root.locator(selector).innerText().then(clean);
const pathOf=r=>new URL(r.url()).pathname.toLowerCase();
export function seatUrl(room,day){
  const site=siteFor(room);
  return site.origin+'/h5/index.html#'+site.route+'?'+site.id+'='+room.id+'&date='+day;
}

function samePage(page,room,day){
  const site=siteFor(room),url=new URL(page.url());
  if(url.origin!==site.origin||url.pathname!=='/h5/index.html')return false;
  const hash=new URL(url.hash.slice(1),site.origin);
  return hash.pathname===site.route&&hash.searchParams.getAll(site.id).join()===room.id&&
    hash.searchParams.getAll('date').join()===day;
}

// A page is used for exactly one sample. Only the expected read operations are allowed.
// The site owns the opaque confirmation body. Recheck the visible selection at dispatch.
export async function guardDaily(page,room,day,{submit=false,canSend=()=>false,onSent}={}){
  const site=siteFor(room);
  const state={sent:0,blocked:0,armed:false,check:null,changed:false};
  let samples=0;
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),path=url.pathname.toLowerCase();
    if(['GET','HEAD','OPTIONS'].includes(req.method()))return route.fallback();
    if(url.origin!==site.origin){
      state.blocked++;
      return route.abort('blockedbyclient');
    }
    if(path===site.seats&&++samples>1)state.changed=true;
    if(path===site.confirm&&req.method()==='POST'&&req.frame()===page.mainFrame()&&submit&&state.armed&&!state.sent){
      state.armed=false;
      const valid=await state.check?.().catch(()=>false);
      if(valid&&!state.changed&&samePage(page,room,day)&&canSend()){
        state.sent++;const passing=route.fallback();onSent?.();return passing;
      }
    }
    if(req.method()==='POST'&&(
      /^\/api\/seat\/(map|date|label|seat)$/.test(path)||
      /^\/reserve\/index\/(index|quickselect|list|detail)$/.test(path)||
      /^\/v4\/space\/(map|rule|label|seat|pick|index|pctopfor)$/.test(path)||
      /^\/(api|v4)\/index\/(time|config|lang|bookingrules|peizhi|category|notice|banner|reminder|subscribe)$/.test(path)
    ))return route.fallback();
    state.blocked++;
    return route.abort('blockedbyclient');
  });
  return state;
}

async function readResponse(response,site){
  if(!response)throw new Stop('DATA_TIMEOUT','未收到对应的座位数据，不能判断余量。');
  if(response.status()===429)throw new Stop('RATE_LIMITED','网站限流，已停止。');
  const value=await response.json().catch(()=>null);
  if([401,403].includes(response.status())||Number(value?.code)===10001)
    throw new Stop('AUTH_EXPIRED','登录已过期。');
  if(!response.ok()||value?.code==null||Number(value.code)!==site.ok||!value.data)
    throw new Stop('DATA_FAILED','官网未返回有效座位数据，不能判断余量。');
  return {params:response.request().postDataJSON(),data:value.data};
}

export function parseDaily(room,day,meta,sample){
  const med=isMedical(room),{data,params}=sample;
  const dates=med?meta.data.date?.list:meta.data;
  ensure(String(med?meta.params.id:meta.params.build_id)===room.id&&
    String(med?params.id:params.area)===room.id&&params.day===day,'区域或预约日与所选不符');
  if(med)ensure(clean(meta.data.name_merge)===clean(fullName(room))&&meta.data.type_name==='普通座位','医科馆房间名称或类型不符');
  const date=dates?.filter(d=>d.day===day);
  ensure(date?.length===1&&date[0].times?.length===1,'官网未提供唯一的目标时段');
  const time=date[0].times[0];
  ensure(time.start&&time.end&&Number(time.status)===1&&
    (med?params.start_time===time.start&&params.end_time===time.end:
      String(params.segment)===String(time.id)&&params.startTime===time.start&&params.endTime===time.end),'座位数据的时段不符');
  const list=med?data.list:data;
  ensure(Array.isArray(list)&&list.length>0&&list.every(s=>String(s.area)===room.id&&
    clean(s.area_name)===clean(room.area)&&s.id!=null&&String(s.id).trim()&&s.status!=null&&/^(?:B\d{3}|\d{3,4})$/.test(s.name)),
    '座位列表为空或包含不匹配的数据');
  ensure(new Set(list.map(s=>s.name)).size===list.length&&new Set(list.map(s=>String(s.id))).size===list.length,'座位标识重复');
  const free=list.filter(s=>Number(s.status)===1);
  return {room,day,time:time.start+'-'+time.end,names:list.map(s=>s.name),
    sample:{observedAt:Date.now(),free:free.length,total:list.length,
      available:free.filter(s=>Number(s.in_label)===1).map(s=>s.name)}};
}

async function verifyView(page,report,selected=false){
  const {room,day,time,candidate}=report,med=isMedical(room);
  ensure(samePage(page,room,day),'页面位置已改变');
  const root=page.locator(siteFor(room).root);
  if(med){
    const card=root.locator('.slick-current .card');
    ensure(await text(card,'.tag')===room.building&&await text(card,'.card-title')===clean(room.area+room.floor)&&
      await text(card,'.floor')===room.floor,'医科馆页面区域不符');
    const checked=(await root.locator('.selectDate .ant-radio-wrapper-checked').allInnerTexts()).map(clean);
    ensure(checked.length===2&&checked[0].slice(0,10)===day&&checked[1]===time,'医科馆日期或时间不符');
  }else{
    ensure(await text(root,'.seat-info .title')===clean(fullName(room)),'页面馆舍、楼层或区域不符');
    const label=Number(day.slice(5,7))+'月'+Number(day.slice(8))+'日';
    const active=await text(root,'.reg-date.active');
    ensure(active.replace(/(^|月)0/g,'$1').startsWith(label)&&await text(root,'.reg-time.active')===time,'页面日期或时间不符');
  }
  if(selected){
    const chosen=await text(root,med?'.rightBox-footer .leftText':'.seat-selected');
    ensure(chosen.replace(/^已选座位号?[:：]/,'')===candidate,'已选座号发生变化');
  }
  return true;
}

export async function readDaily(page,room,day){
  const site=siteFor(room);
  const read=path=>page.waitForResponse(r=>new URL(r.url()).origin===site.origin&&pathOf(r)===path&&
    r.request().method()==='POST').catch(()=>null);
  const meta=read(site.meta),sample=read(site.seats);
  await page.goto(seatUrl(room,day),{waitUntil:'commit'});
  const [a,b]=await Promise.all([meta,sample]);
  const report=parseDaily(room,day,await readResponse(a,site),await readResponse(b,site));
  const root=page.locator(site.root);
  await root.locator(isMedical(room)?'.slick-current .card-title':'.reg-time.active').waitFor();
  await verifyView(page,report);
  return report;
}

export async function selectDaily(page,report){
  const {room,candidate,sample}=report,site=siteFor(room),root=page.locator(site.root);
  await verifyView(page,report);
  ensure(sample.available.includes(candidate),'所选座号不在可用列表');
  await root.getByText('列表模式',{exact:true}).click();
  const grid=root.locator(site.grid);
  const seat=grid.getByText(candidate,{exact:true});
  // On the main site the number is a text node of the button itself.
  const option=isMedical(room)?seat:grid.filter({hasText:new RegExp('^\\s*'+candidate+'\\s*$')});
  await option.first().waitFor({state:'visible'});
  const visible=(await grid.allInnerTexts()).map(clean);
  ensure(visible.length===sample.available.length&&visible.every(n=>sample.available.includes(n))&&
    new Set(visible).size===visible.length&&await option.count()===1,'列表和本次余量不一致');
  await option.click();
  await verifyView(page,report,true);
  const button=root.locator(site.button);
  return await button.isEnabled()&&clean(await button.innerText())==='立即预约';
}

function checkNotice(message,report){
  const {room,day,time,candidate}=report;
  const selection='区域：'+fullName(room)+'座位：'+candidate+'时间：'+day+time.replace('-','~');
  ensure(clean(message).includes(clean(selection)),'使用须知中的区域、座号或时间不符');
}

export function receiptMatches(message,report){
  const {room,day,time,candidate}=report;
  const line=isMedical(room)?'时间：'+day+time.replace('-','~')+'地点：'+fullName(room)+'座位：'+candidate:
    '预约时间：'+day+time+'预约地点：'+fullName(room)+'：'+candidate;
  const content=clean(message),match=clean('预约成功'+line);
  const i=content.indexOf(match);
  return i>=0&&!content.includes('预约失败')&&!/[0-9A-Za-z]/.test(content[i+match.length]??'');
}

export async function submitDaily(page,report,guard,timeout){
  const {room}=report,site=siteFor(room),med=isMedical(room);
  const button=page.locator(site.root).locator(site.button);
  await verifyView(page,report,true);
  ensure(!guard.changed&&await button.isEnabled()&&clean(await button.innerText())==='立即预约','预约按钮或数据已变化');
  let action=button,notice;
  if(med){
    // The CLI displays the medical library's terms before the user starts a booking.
    await button.click();
    notice=page.locator('.ant-modal:visible').filter({hasText:'使用须知'});
    await notice.waitFor();
    checkNotice(await notice.innerText(),report);
    await notice.locator('.van-list').hover();
    await page.mouse.wheel(0,6000);
    action=notice.getByRole('button',{name:'已知晓',exact:true});
    await action.waitFor({timeout});
    checkNotice(await notice.innerText(),report);
  }
  guard.check=async()=>{
    if(med&&await notice.isVisible())checkNotice(await notice.innerText(),report);
    return verifyView(page,report,true);
  };
  const response=page.waitForResponse(r=>new URL(r.url()).origin===site.origin&&pathOf(r)===site.confirm&&
    r.request().method()==='POST',{timeout}).catch(()=>null);
  guard.armed=true;
  try{
    await action.click({timeout});
    const r=await response;
    if(!r?.ok()||guard.sent!==1||guard.changed)throw unknown();
    const result=await r.json();
    if(result?.code==null||Number(result.code)!==site.ok){
      if(result?.code!=null&&/座位(已被预约|已被占用|不可用)/.test(result.msg)&&Number(result.code)!==10001)
        return {status:'failed',message:'座位已被预约'};
      throw unknown();
    }
    await page.getByText('预约成功',{exact:true}).first().waitFor({timeout});
    if(!receiptMatches(await page.locator('body').innerText(),report))throw unknown();
    return {status:'success'};
  }catch(error){
    if(guard.sent)throw unknown();
    throw new Stop('NOT_SENT','官网未发出可核验的预约请求，已停止。');
  }finally{guard.armed=false;}
}
