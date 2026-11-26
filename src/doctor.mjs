// Network check: no login, no seat selection, no submission, no system proxy changes.
import fs from 'node:fs';
import {performance} from 'node:perf_hooks';
import {pathToFileURL} from 'node:url';
import {SITE,loadConfig,PATHS} from './config.mjs';
import {browserPath} from './browser.mjs';

export async function runDoctor({log=console.log,error=console.error,fetchImpl=fetch}={}){
  log('网络检查不登录、不选座、不提交，也不修改系统代理。');
  try{
    const config=loadConfig();
    log('目标：'+config.area+'；优先级 '+config.seat_priority.join(' → '));
    log('浏览器：'+browserPath());
    const start=performance.now();
    const response=await fetchImpl(SITE.origin+'/h5/index.html',{signal:AbortSignal.timeout(10000),redirect:'error'});
    await response.arrayBuffer();
    if(!response.ok)throw new Error('HTTP '+response.status);
    log('网站直连可达：HTTP '+response.status+'，耗时 '+Math.round(performance.now()-start)+' ms。');
    log('浏览器配置：'+config.network_mode+'；凭据文件：'+(fs.existsSync(PATHS.password)?'存在（未读取）':'未保存'));
    log('此结果仅证明公开首页可达，不代表已登录或预约可用。');
    log('如果启用了 VPN 的 TUN/全局隧道，浏览器直连选项无法绕开网络路由；需要在 VPN 中把学校域名设为直连。');
    return true;
  }catch(e){
    error('检查未通过：'+(e.name==='TimeoutError'?'直连超时':e.message));
    error('请检查校园网络/学校访问要求及 VPN 分流；本程序不会更改系统网络配置。');
    return false;
  }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  if(!await runDoctor())process.exitCode=1;
}
