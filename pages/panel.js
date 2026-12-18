const $=id=>document.getElementById(id);
const call=async(name,input={})=>(await omg.call('y3_'+name,input)).data;
let key,running=false,busy=false;
function notify(text,tone='bad'){
  $('message').hidden=!text;
  $('message').setAttribute('tone',tone);
  $('message').textContent=text;
}
async function update(){
  const s=await call('status');
  if(!key){
    const config=await omg.store.get(s.settingsKey)||{};
    $('editorPath').value=await omg.store.get('editorPath')||'';
    $('mapPath').value=config.mapPath||'';
    $('helperPort').value=String(config.helperPort||0);
    key=s.settingsKey;
    $('save').disabled=false;
  }
  const connected=s.helper.clients.length>0;
  running=s.game.running||s.helper.listening;
  $('launch_game').disabled=!s.map||!s.editor.found||s.game.running;
  $('restart_game').disabled=!s.map||!s.editor.found;
  $('stop_game').disabled=!running;
  $('send').disabled=!connected;
  $('open_folder').disabled=!s.map;
  $('state').setAttribute('tone',connected?'good':s.map?'neutral':'warning');
  $('state').textContent=s.map?`${s.map.name} · ${s.map.id} · ${connected?'已连接 '+s.helper.clients.map(c=>c.name).join('、'):s.game.running?'等待连接':'未运行'}`:'未识别到 Y3 地图';
  $('details').replaceChildren();
  const info=s.map?[s.map.dir,`${s.cloudScript?'云脚本':'本地脚本'}${s.helper.port?' · 端口 '+s.helper.port:''}`]:[s.targetError?.startsWith('地图目录')?s.targetError:'请在「设置」中指定含 header.map 的地图目录，或打开 Y3 项目。'];
  for(const text of [...info,s.editor.path?'编辑器：'+s.editor.path:s.editor.error]){
    const line=document.createElement('div');line.textContent=text;$('details').append(line);
  }
  omg.state($('state').textContent);
}
async function logs(){
  const source=$('source').value;
  const data=await call('get_logs',{source,lines:300});
  if(source!==$('source').value)return;
  const text=data.text||data.note||'启动游戏后，这里会显示连接状态和游戏输出。';
  if($('log').textContent!==text){$('log').textContent=text;$('log').scrollTop=$('log').scrollHeight}
}
async function run(task){
  if(busy)return;
  busy=true;notify('');
  try{await task()}catch(e){notify(e.message||String(e))}finally{busy=false}
}
function click(id,fn){$(id).onclick=()=>run(async()=>{
  $(id).busy=true;try{await fn()}finally{$(id).busy=false}
})}
async function refresh(){await update();await logs()}
for(const name of ['launch_game','restart_game','stop_game','open_folder'])click(name,async()=>{await call(name);await refresh()});
click('refresh',refresh);click('read',logs);$('source').onchange=()=>run(logs);
click('save',async()=>{
  const helperPort=Number($('helperPort').value);
  if(!Number.isInteger(helperPort)||helperPort<0||helperPort>65535)throw Error('端口范围为 0–65535。');
  await omg.store.set('editorPath',$('editorPath').value.trim());
  await omg.store.set(key,{mapPath:$('mapPath').value.trim(),helperPort});
  await update();notify('设置已保存','good');
});
click('send',async()=>{
  const result=await call('exec_lua',{code:$('lua').value});
  if(result.error)throw Error(result.error);
  $('source').value='helper';await logs();
});
click('search',async()=>{
  $('results').replaceChildren();
  const data=await call('search_objects',{query:$('query').value});
  $('results').textContent=`扫描 ${data.scanned} 个对象，${data.truncated?'仅显示前':'找到'} ${data.count} 项`;
  for(const item of data.results){
    const line=document.createElement('div');
    line.textContent=`${item.typeLabel} · ${item.name} #${item.key}\n${item.field?item.field+' = '+item.value+'\n':''}${item.file}`;
    $('results').append(line);
  }
});
$('query').onkeydown=e=>{if(e.key==='Enter')$('search').click()};
run(refresh);
setInterval(async()=>{
  if(busy||document.hidden||!running)return;
  try{await update();if($('source').value==='helper')await logs()}catch(e){notify(e.message)}
},2500);
