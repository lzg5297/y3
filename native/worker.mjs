import {invoke} from './index.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';

const [root,dir,mode]=process.argv.slice(2);
const file=id=>path.join(dir,id);
async function handle(id){
  let result;
  try {
    const {configuration,name,input,expires}=JSON.parse(await fs.readFile(file(id+'.in'),'utf8'));
    if(!(expires>Date.now())) return;
    const data=await invoke(root,configuration,name,input);
    result={data};
  } catch(error){result={error:error.message}}
  await fs.writeFile(file(id+'.tmp'),JSON.stringify(result));
  await fs.rename(file(id+'.tmp'),file(id+'.out'));
}
if(mode!=='serve') await handle(mode);
else {
  console.log('Y3_READY');
  while(true){
    for(const item of await fs.readdir(dir)){
      if(!/^[a-f0-9-]+\.job$/.test(item)) continue;
      if(!await fs.unlink(file(item)).then(()=>true,()=>false)) continue;
      await handle(item.slice(0,-4));
    }
    await wait(150);
  }
}
