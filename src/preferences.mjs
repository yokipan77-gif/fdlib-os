import fs from 'node:fs';
import path from 'node:path';
import {PATHS,readJson,ALLOWED_SEATS} from './config.mjs';

// Menu preferences are separate from scheduled jobs and never contain login data.
export const menuFile=path.join(PATHS.local,'menu-target.json');
export const roomLabel=({building,floor,area})=>[building,floor,area].join(' · ');
export const roomKey=({building,floor,area})=>[building,floor,area].join('|');

export function roomField(input){
  const value=input.trim().replace(/（/g,'(').replace(/）/g,')');
  if(!value||value.length>64||/[|\p{Cc}\p{Cf}]/u.test(value))throw new Error('请按网页填写名称，最多 64 个字符。');
  return value;
}

export function seatList(input,room){
  const tokens=input.normalize('NFKC').trim().split(/[,、\s]+/);
  const seats=[];
  const known=roomKey(room)==='理科馆|二层|研习空间(203)';
  for(const token of tokens){
    const match=/^(\d{1,3})(?:-(\d{1,3}))?$/.exec(token);
    if(!match)throw new Error('请输入座位号，例如 8, 12, 37-39。');
    const from=Number(match[1]),to=Number(match[2]??match[1]);
    if(!from||from>to)throw new Error('座位从 1 开始，范围请按升序填写。');
    for(let n=from;n<=to;n++){
      const seat=String(n).padStart(3,'0');
      if(known&&!ALLOWED_SEATS.includes(seat))throw new Error('研习空间(203) 的座位范围为 001–046。');
      if(seats.includes(seat))throw new Error('座位号重复，请重新输入。');
      seats.push(seat);
      if(seats.length>5)throw new Error('一次最多选择 5 个不同座位。');
    }
  }
  return seats;
}

export function menuTarget(room,input){
  const target={building:roomField(room.building),floor:roomField(room.floor),area:roomField(room.area)};
  if(roomKey(target)==='理科馆|二层|203')target.area='研习空间(203)';
  target.seat_priority=seatList(input,target);
  target.parallel_workers=target.seat_priority.length;
  return target;
}

export function loadTarget(file=menuFile){
  if(!fs.existsSync(file))return {};
  const saved=readJson(file);
  return menuTarget(saved,saved.seat_priority.join(','));
}
export function saveTarget(target,file=menuFile){
  if(!target){fs.rmSync(file,{force:true});return;}
  const safe=menuTarget(target,target.seat_priority.join(','));
  fs.mkdirSync(path.dirname(file),{recursive:true});
  const temp=file+'.'+process.pid+'.tmp';
  fs.writeFileSync(temp,JSON.stringify(safe,null,2),'utf8');
  fs.renameSync(temp,file);
}
