// Terminal presentation helpers for FDLIB OS. Pure functions, no dependencies.
const ESC='\x1b[';

export function colorEnabled(output,env=process.env){
  if(env.NO_COLOR!==undefined&&env.NO_COLOR!=='')return false;
  if(env.FORCE_COLOR!==undefined)return env.FORCE_COLOR!=='0';
  return Boolean(output?.isTTY);
}
export function createTheme(enabled){
  const wrap=(open,close)=>value=>enabled?ESC+open+'m'+value+ESC+close+'m':String(value);
  return {enabled,bold:wrap(1,22),dim:wrap(2,22),red:wrap(91,39),green:wrap(92,39),yellow:wrap(93,39),
    blue:wrap(94,39),magenta:wrap(95,39),cyan:wrap(96,39),gray:wrap(90,39)};
}
export const stripAnsi=s=>String(s).replace(/\x1b\[[0-9;]*m/g,'').replace(/\x1b\][^\x07]*\x07/g,'');

function isWide(c){
  return (c>=0x1100&&c<=0x115f)||(c>=0x2e80&&c<=0xa4cf)||(c>=0xac00&&c<=0xd7a3)||(c>=0xf900&&c<=0xfaff)||
    (c>=0xfe30&&c<=0xfe4f)||(c>=0xff00&&c<=0xff60)||(c>=0xffe0&&c<=0xffe6)||(c>=0x20000&&c<=0x3fffd);
}
// Terminal column width: CJK and full-width punctuation occupy two columns.
export function displayWidth(s){let w=0;for(const ch of stripAnsi(s))w+=isWide(ch.codePointAt(0))?2:1;return w;}
export const padEnd=(s,width)=>s+' '.repeat(Math.max(0,width-displayWidth(s)));

export function formatDuration(ms){
  const total=Math.max(0,Math.round(ms/1000)),h=Math.floor(total/3600),m=Math.floor(total%3600/60),s=total%60;
  return h?h+'小时'+m+'分':m?m+'分'+s+'秒':s+'秒';
}
export function formatAge(ms){
  if(!Number.isFinite(ms)||ms<0)return '时间未知';
  const min=Math.floor(ms/60000);
  if(min<1)return '刚刚';
  if(min<60)return min+' 分钟前';
  const h=Math.floor(min/60);
  return h<48?h+' 小时前':Math.floor(h/24)+' 天前';
}
export function formatTime(iso){
  const t=Date.parse(iso);
  if(!Number.isFinite(t))return '—';
  return new Date(t).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false,month:'2-digit',day:'2-digit',
    hour:'2-digit',minute:'2-digit',second:'2-digit'});
}

const LETTERS={
  F:['███████╗','██╔════╝','█████╗  ','██╔══╝  ','██║     ','╚═╝     '],
  D:['██████╗ ','██╔══██╗','██║  ██║','██║  ██║','██████╔╝','╚═════╝ '],
  L:['██╗     ','██║     ','██║     ','██║     ','███████╗','╚══════╝'],
  I:['██╗','██║','██║','██║','██║','╚═╝'],
  B:['██████╗ ','██╔══██╗','██████╔╝','██╔══██╗','██████╔╝','╚═════╝ '],
  O:[' ██████╗ ','██╔═══██╗','██║   ██║','██║   ██║','╚██████╔╝',' ╚═════╝ '],
  S:['███████╗','██╔════╝','███████╗','╚════██║','███████║','╚══════╝'],
  ' ':['  ','  ','  ','  ','  ','  '],
};
export function bannerArt(text='FDLIB OS'){
  return LETTERS.F.map((_,row)=>[...text].map(ch=>LETTERS[ch][row]).join('').trimEnd());
}
export function banner(theme,{version,art=true}={}){
  const lines=[];
  if(art){
    const palette=[theme.cyan,theme.cyan,theme.blue,theme.blue,theme.magenta,theme.magenta];
    bannerArt().forEach((line,i)=>lines.push('  '+palette[i](line)));
    lines.push('');
  }
  lines.push('  '+theme.bold('复旦图书馆预约系统')+theme.gray('  ·  Fudan Library Seat OS v'+version));
  lines.push('  '+theme.gray('开发者：yoki'));
  return lines.join('\n');
}
export function section(theme,title,width=60){
  return theme.cyan('── ')+theme.bold(title)+' '+theme.cyan('─'.repeat(Math.max(2,width-displayWidth(title)-4)));
}
export function rows(theme,pairs){
  const width=Math.max(0,...pairs.map(([key])=>displayWidth(key)));
  return pairs.map(([key,value])=>'  '+theme.gray(padEnd(key,width))+'  '+value).join('\n');
}

const STATUS={
  success:['预约成功','green'],needs_review:['需要核对','yellow'],ready:['发现可约','green'],
  available:['发现可约','green'],unavailable:['已满/不可用','yellow'],full:['已满','yellow'],
  allowed_full:['指定座位不可用','yellow'],no_success:['未成功','yellow'],stopped:['已停止','gray'],
  INTERRUPTED:['手动停止','gray'],failed:['网站拒绝','yellow'],not_open:['未开放','yellow'],
  RESULT_UNKNOWN:['结果未知','red'],AUTH_EXPIRED:['登录失效','red'],SESSION_REQUIRED:['需要登录','red'],
  RATE_LIMITED:['被限流','red'],ERROR:['错误','red'],starting:['未完成','gray'],unreadable:['无法读取','red'],
};
export function statusLabel(theme,status){
  const [text,color]=STATUS[status]||[String(status||'未知'),'red'];
  return theme[color](text);
}
const MODES={submit:'预约','dry-run':'演练',check:'检查'};
export const modeLabel=mode=>MODES[mode]||String(mode||'—');

// Highlight engine log lines without changing their text.
export function paintLog(theme,line){
  const match=/^(\[[^\]]+\] )(.*)$/s.exec(line);
  const [stamp,body]=match?[match[1],match[2]]:['',line];
  const painted=/预约成功/.test(body)?theme.green(body):
    /失败|错误|失效|限流|未知|未完成|异常/.test(body)?theme.red(body):
    /拒绝|已满|不可用|停止|需要核对|超时/.test(body)?theme.yellow(body):body;
  return (stamp?theme.gray(stamp):'')+painted;
}
