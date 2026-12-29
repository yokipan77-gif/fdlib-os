// 小阅. Two square pixels per terminal cell; a dot lets the terminal background show through.
export const PET_WIDTH=26, PET_ROWS=10;
const palette={
  o:'82;106;149', w:'255;248;230', s:'201;213;236', p:'255;160;161',
  d:'32;42;68', b:'76;146;227', a:'113;221;242', y:'255;208;105', h:'255;101;144',
  t:'137;177;210', f:'255;255;255',
};
const head=[
  '..oo.........oo..',
  '..owo.......owo..',
  '.owpwo.....owpwo.',
  '.owppwooooowppwo.',
  '.owwwwwwwwwwwwwo.',
  'owwwwwwwwwwwwwwwo',
  'owwwwwwwwwwwwwwwo',
  'owwwwwwwwwwwwwwwo',
  'owwwwwwwwwwwwwwwo',
  'oswppwwwwwwwppwso',
  '.oswwwwwwwwwwwso.',
  '..ossswwwwwssso..',
  '...oooossssooo...',
];
const book=[
  '.ooooooo...ooooooo.',
  'owwwwwwwo.owwwwwwwo',
  'awtttttwwowwtttttwa',
  'awwwwwwwwowwwwwwwwa',
  'abbbbbbwwowwbbbyyba',
  '.oooooobbbbboooyyo.',
  '........ooo....y.y.',
];
const tail=[
  ['...ooo','..owwo','..oswo','...owo','...owo','..owso','oowso.','wsoo..'],
  ['..ooo.','.owwo.','.oswo.','..owo.','...owo','..owso','oowso.','wsoo..'],
  ['......','......','...ooo','..owwo','..oswo','...owo','oowso.','wsoo..'],
];
const heart=['.hh.hh.','hwhhhhh','hhhhhhh','.hhhhh.','..hhh..','...h...'];
const star=['..y..','..y..','yywyy','..y..','..y..'];
const nap=['aaa','..a','.a.','a..','aaa'];
const question=['.yy.','y..y','..y.','.y..','....','.y..'];

function scanLine(top,bottom){
  let out='',last='';
  for(let i=0;i<PET_WIDTH;i++){
    const a=top[i],b=bottom[i];
    const fg=a==='.'?b:a,bg=a==='.'?'.':b;
    if(last!==fg+bg){
      out+=fg==='.'?'\x1b[0m':'\x1b[38;2;'+palette[fg]+';'+(bg==='.'?'49':'48;2;'+palette[bg])+'m';
      last=fg+bg;
    }
    out+=a===b?' ':a==='.'?'▄':'▀';
  }
  return out+'\x1b[0m';
}

// Frames depend only on the local animation clock and a public UI state.
export function petFrame(frame,mood='idle'){
  const pixels=Array.from({length:PET_ROWS*2},()=>Array(PET_WIDTH).fill('.'));
  const stamp=(x,y,pattern)=>pattern.forEach((line,row)=>{
    for(let i=0;i<line.length;i++)if(line[i]!=='.')pixels[y+row][x+i]=line[i];
  });
  const phase=frame%8,happy=mood==='pet'||mood==='success',busy=mood==='search';
  const sleepy=mood==='waiting',awake=mood==='typing'||mood==='choose';
  const blink=sleepy||(!happy&&!awake&&[12,13,32].includes(frame%39));
  const lift=happy?[0,1,2,2,1,0,0,0][phase]:awake?1:Number(frame%18<6);
  const y=2-lift,x=3;
  stamp(19,9,tail[happy?phase%2:[0,0,1,1,0,0,2,2][phase]]);
  stamp(4,12,['oaaaaaaaaaaaaao','ossssssssssssso','owwwwwwwwwwwwwo']);
  stamp(x,y,head);
  const look=busy?[-1,-1,0,1,1,1,0,-1][phase]:awake?-1:0;
  for(const col of [4,11]){
    if(happy)stamp(x+col-1,y+6,['.d.','d.d']);
    else if(blink)stamp(x+col-1,y+8,['ddd']);
    else stamp(x+col+look,y+6,['fd','dd','dd']);
  }
  stamp(x+7,y+8,['.d.',happy?'dpd':'d.d']);
  stamp(2,13,book);
  if(busy||(!sleepy&&frame%26>=22)){
    const page=frame%4;
    stamp([13,12,10,8][page],13,['.a.','awa','awa','.a.']);
  }
  for(const col of [3,16])stamp(col,12,['.oo.','owwo','osso','.oo.']);
  if(happy)stamp(19,phase<4?0:1,mood==='success'?star:heart);
  else if(sleepy)stamp(21,phase<4?1:0,nap);
  else if(mood==='alert')stamp(21,1,question);
  else if(busy){
    stamp(18,phase<4?5:6,['.aaa.','a..wa','a...a','a...a','.aaa.','.....b','......b']);
  }else if(frame%16<5)stamp(20,1,star);
  else if(frame%16<10)stamp(22,3,['y']);
  return Array.from({length:PET_ROWS},(_,i)=>scanLine(pixels[2*i],pixels[2*i+1]));
}
