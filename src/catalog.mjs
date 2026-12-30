import {isDate,targetDate} from './config.mjs';
import {clean,Stop} from './policy.mjs';

export const STUDY_READ_ONLY='理科馆研习空间（203）仅支持查询和监测，未提交预约。输入 5 可选择其他区域。';
export const campuses=['江湾','邯郸','张江','枫林'];
export const MEDICAL='https://mlibic.fudan.edu.cn';
export const rules={
  daily:{text:'每日 21:30 放后天',time:'21:30',days:2,url:'https://library.fudan.edu.cn/e7/9a/c42779a518042/page.htm'},
  study:{text:'周一 08:00 放本周',time:'08:00',url:'https://library.fudan.edu.cn/64/a3/c42797a746659/page.htm'},
  medical:{text:'每日 12:00 放明天',time:'12:00',days:1,url:'https://library.fudan.edu.cn/medical/f7/0d/c42989a521997/page.psp'},
  b1:{text:'每日 00:00 仅放当天',time:'00:00',days:0,url:'https://library.fudan.edu.cn/medical/f7/0d/c42989a521997/page.psp'},
};
export const zhangjiang=[
  '张江馆 · 生活组团 2-101 综合阅览室、B1 研习室',
  '个人座位线上放位时间待核实，暂不提交。B1 有 4 间可约研讨室，具体放位时间待核实。',
  '新馆说明 https://library.fudan.edu.cn/55/56/c42796a808278/page.htm',
  '图书馆空间预约总入口 https://libsrs.fudan.edu.cn/h5/index.html#/home',
  '张江读者服务中心 021-68313587',
].join('\n');

// Seat-map labels observed 2026-12-29. Do not infer a range from the free/total counter.
// IDs are scoped to their own site. Only the location and seat names are saved by the menu.
const ordinary=(building,floor,area,id,last)=>({building,floor,area,id,kind:'daily',ranges:[[1,last]]});
const med=(floor,area,id,first,last)=>({building:'医科馆',floor,area,id,
  kind:floor==='B1层'?'b1':'medical',ranges:Array.isArray(first)?first:[[first,last]]});
export const rooms=[
  ordinary('江湾馆','一层','人文艺术阅览室(106室)',34,110),
  ordinary('江湾馆','二层','B204参考阅览室',24,68),
  ordinary('江湾馆','二层','B206文科借阅室',25,128),
  ordinary('江湾馆','三层','B304理科借阅区',26,82),
  ordinary('江湾馆','三层','B306理科借阅区',62,147),
  ordinary('文科馆','二层','政经法阅览室(211)',6,284),
  ordinary('文科馆','三层','报刊阅览室(311)',7,270),
  ordinary('文科馆','四层','特藏阅览室(406)',11,9),
  ordinary('文科馆','四层','参考阅览室(411)',3,208),
  ordinary('理科馆','一层','基础科学借阅室I(101室)',16,132),
  ordinary('理科馆','一层','应用学科借阅室(102室)',18,120),
  ordinary('理科馆','二层','外国教材中心(东借阅室)(201室)',14,123),
  ordinary('理科馆','二层','外国教材中心(202室)',13,120),
  {...ordinary('理科馆','二层','研习空间(203)',10,46),kind:'study'},
  med('B1层','自修A区',9,1,72),
  med('B1层','自修B区',10,73,324),
  med('B1层','自修C区',11,345,596),
  med('二层','开放讨论区',14,2078,2093),
  med('二层','电脑角',13,2034,2063),
  med('三层','中文图书区',15,[[3001,3020],[3029,3040],[3228,3235]]),
  med('三层','阅览A区-1',16,3160,3219),
  med('三层','阅览A区-2',17,3098,3145),
  med('三层','阅览B区',18,3049,3080),
  med('四层','图书A区-1',19,4001,4020),
  med('四层','图书B区',20,4029,4040),
  med('四层','图书C区-2',21,4061,4080),
  med('五层','安静阅览A区',22,5081,5120),
  med('五层','安静阅览B区',23,5043,5066),
  med('六层','人文艺术阅览区',24,6065,6096),
  med('六层','静思区',26,6005,6012),
  med('六层','灵动区',75,6109,6120),
].map(room=>({...room,id:String(room.id),campus:room.building==='江湾馆'?'江湾':room.building==='医科馆'?'枫林':'邯郸'}));

export function findRoom(settings){
  return rooms.find(r=>['building','floor','area'].every(k=>clean(r[k])===clean(settings[k])));
}
export const isMedical=room=>room.campus==='枫林';
export const seatName=(room,n)=>(room?.kind==='b1'?'B':'')+String(n).padStart(3,'0');
export const seatHint=room=>room.ranges.map(pair=>pair.map(n=>seatName(room,n)).join('–')).join('、');
export const todayBJ=(now=new Date())=>targetDate({target_date:'today'},now);
const dayShift=(day,n)=>new Date(Date.parse(day)+n*86400000).toISOString().slice(0,10);
const sinceMonday=day=>(new Date(day).getUTCDay()+6)%7;
export function datesFor(room,now=new Date()){
  const today=todayBJ(now);
  if(room.kind==='study')return [today,dayShift(today,7-sinceMonday(today))];
  // B1 offers no advance reservation, only today's date.
  return Array.from({length:rules[room.kind].days+1},(_,i)=>dayShift(today,i));
}
// A midnight wait never requests tomorrow's B1 seat from today's system.
export function menuDates(room,now=new Date()){
  const days=datesFor(room,now);
  return room.kind==='b1'?[...days,dayShift(days[0],1)]:days;
}
export function releaseAt(room,day){
  if(!isDate(day))throw new Stop('BAD_DATE','目标日期无效，请输入 9 重新选择。');
  const rule=rules[room.kind];
  const start=dayShift(day,-(rule.days??sinceMonday(day)));
  return Date.parse(start+'T'+rule.time+':00+08:00');
}
export const beijingMinute=ms=>new Date(ms+8*3600000).toISOString().slice(0,16).replace('T',' ');
export function checkDay(room,day,now=new Date()){
  if(!datesFor(room,now).includes(day)&&!(room.kind==='study'&&isDate(day)&&day>=todayBJ(now)&&
      releaseAt(room,day)===releaseAt(room,todayBJ(now))))
    throw new Stop('BAD_DATE','日期已过期或超出本区可约范围，请用 9 重新选择。');
}
export function listCampus(campus){
  if(campus==='张江')return zhangjiang;
  const entries=rooms.filter(r=>r.campus===campus);
  return [campus+' · 按北京时间放位',...entries.map((r,i)=>
    '  '+String(i+1).padStart(2)+'  '+[r.building,r.floor,r.area].join(' ')+'   '+rules[r.kind].text+(r.kind==='study'?' · 仅查询和监测':'')),
    ...(campus==='枫林'?['  B1 只在使用当天预约。六层页面另列预约时段 08:00–22:00。']:[]),
    ...new Set(entries.map(r=>'  '+rules[r.kind].url))].join('\n');
}
