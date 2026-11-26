import {loadConfig} from './config.mjs';
import {launchBrowser,openReservation,saveSession} from './browser.mjs';
const config={...loadConfig(),headless:false};
let browser;
try{
  browser=await launchBrowser(config);
  console.log('预约浏览器直连。请完成复旦登录，成功后自动保存，无需回终端按回车。');
  await openReservation(browser.page,config,console.log,{manual:true});
  await saveSession(browser.page);
  console.log('预约页面已打开，会话已保存。下一步运行“检查预约.cmd”。');
}catch(error){console.error(error.message);process.exitCode=1;}
finally{if(browser)await browser.close();}
