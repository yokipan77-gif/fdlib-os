import { ALLOWED_SEATS, SITE, isDate } from './config.mjs';

export class Stop extends Error {
  constructor(code,message) { super(message); this.code=code; }
}
export const clean=s=>String(s??'').replace(/（/g,'(').replace(/）/g,')').replace(/\s+/g,'').trim();
export const normalSeat=s=>/^\d{1,3}$/.test(String(s).trim())?String(Number(s)).padStart(3,'0'):null;
export function selectAllowed(available,priority) {
  const set=new Set(available.map(normalSeat));
  return priority.find(s=>ALLOWED_SEATS.includes(s)&&set.has(s))||null;
}
export function periodFor(label,target) {
  if(!isDate(target))return null;
  const dates=[...String(label).matchAll(/(?:(\d{4})[年/-])?(\d{1,2})[月/-](\d{1,2})日?/g)];
  if(dates.length!==2)return null;
  const year=Number(target.slice(0,4)),matches=[];
  for(const y of [year-1,year,year+1]){
    const toDate=(m,yr)=>String(m[1]||yr)+'-'+m[2].padStart(2,'0')+'-'+m[3].padStart(2,'0');
    const start=toDate(dates[0],y);
    let end=toDate(dates[1],Number(start.slice(0,4)));
    if(end<start&&!dates[1][1])end=toDate(dates[1],Number(start.slice(0,4))+1);
    if(isDate(start)&&isDate(end)&&start<=target&&target<=end)matches.push({start,end,label:String(label).trim()});
  }
  const unique=[...new Map(matches.map(p=>[p.start+'/'+p.end,p])).values()];
  return unique.length===1?unique[0]:null;
}
export function bookingRoute(raw) {
  const u=new URL(raw);
  const hash=new URL(u.hash.slice(1),SITE.origin);
  if(u.origin!==SITE.origin||hash.pathname!=='/SeatScreening/1/studySelect'||!/^\d+$/.test(hash.searchParams.get('area')||''))
    throw new Stop('WRONG_ROUTE','当前不是已核验的研习空间选座页面，停止操作。');
  return {area:hash.searchParams.get('area')};
}
export function assertScope(title,config) {
  if(clean(title)!==clean(config.building+'-'+config.floor+'-'+config.area))
    throw new Stop('WRONG_ROOM','页面房间与理科馆二层研习空间(203)不符，停止操作。');
}
export function classifyResult(header) {
  const s=clean(header);
  return s==='预约成功'?'success':s==='预约失败'?'failed':'unknown';
}
export const datePart=value=>String(value??'').slice(0,10);
export function matchesBooking(body,expected) {
  return Boolean(expected)&&String(body?.space)===String(expected.space)&&
    String(body?.begdate)===String(expected.begdate)&&String(body?.enddate)===String(expected.enddate);
}
