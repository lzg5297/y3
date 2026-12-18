import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID,createHash} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';
const worker=fileURLToPath(new URL('./native/worker.mjs',import.meta.url));
async function request(host,name,input){
  const key=createHash('sha256').update(host.project).digest('hex').slice(0,24);
  const dir=path.join(host.data,key);
  await fs.mkdir(dir,{recursive:true});
  const store=JSON.parse(await fs.readFile(path.join(host.data,'store.json'),'utf8').catch(()=> '{}'));
  const configuration={editorPath:store.editorPath,mapPath:store[key]?.mapPath,helperPort:store[key]?.helperPort};
  const args=[worker,host.project,dir];
  const id=randomUUID(), file=ext=>path.join(dir,id+'.'+ext);
  let active=(await host.process.get('helper'))?.status==='running';
  const starting=!active && ['launch_game','restart_game'].includes(name);
  if(starting){
    await host.process.start('helper','node',[...args,'serve'],{ready:{pattern:'Y3_READY',timeoutMs:6000}});
    active=true;
  }
  try {
    await fs.writeFile(file('in'),JSON.stringify({name,input,configuration,expires:Date.now()+30000}));
    if(active){
      await fs.writeFile(file('job'),'');
      const deadline=Date.now()+30000;
      while(!await fs.stat(file('out')).catch(()=>null)){
        if(Date.now()>deadline) throw Error('Y3 助手响应超时。');
        await wait(100);
      }
    }else await host.run('node',[...args,id],{timeoutMs:30000});
    const {data,error}=JSON.parse(await fs.readFile(file('out'),'utf8'));
    if(active && ((starting && error) || (name==='stop_game' && !error))) await host.process.stop('helper');
    if(error) throw Error(error);
    if(name==='status') data.settingsKey=key;
    return data;
  }finally{
    await Promise.all(['job','in','out'].map(ext=>fs.rm(file(ext),{force:true})));
  }
}
const launch = {luaArgs:{type:'object'}};
const specs = [
  ['status','检查 Y3 地图、编辑器和游戏连接','read'],
  ['launch_game','启动 Y3 游戏','write',launch],
  ['restart_game','重启 Y3 游戏','write',launch],
  ['stop_game','停止本助手启动的游戏','write'],
  ['get_logs','读取助手、游戏或编辑器日志','read',{source:{type:'string',enum:['helper','game','editor']},lines:{type:'integer'}}],
  ['exec_lua','向已连接游戏发送 Lua 命令','write',{code:{type:'string'}},['code']],
  ['search_objects','按名称、编号或 #名称.字段 搜索物编','read',{query:{type:'string'},limit:{type:'integer'}},['query']],
  ['open_folder','打开地图目录','write']
];
export default specs.map(([name,summary,risk,properties={},required=[]])=>({
  name,summary,risk,scope:'project',agents:name!=='open_folder',
  input:{type:'object',properties,required},examples:name==='status'?[{input:{}}]:[],
  async run(input,host){
    const data=await request(host,name,input);
    return {text:data.text || JSON.stringify(data),data};
  }
}));
