// A PSJS has a separate permission grant. The project runner forwards these requests to the real Bridge.
const ps=require("photoshop"),fs=require("fs"),uxp=require("uxp"),sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const dir=config.dir,entry=id=>document.getElementById(id);
let serial=0,attempts=0,source,output,dialog,css,ioFolder,opened,lastError="";
const report={passed:false,host:uxp.host.version,mode:config.mode,archive:config.archive};
async function forward(url,options={}){
  const method=options.method || "GET",path=url.slice("http://127.0.0.1:7823".length),key=dir+"/"+String(++serial);
  if(method==="POST" && path==="/jobs" && ++attempts>1)throw Error("本次验收只允许单张任务");
  if(options.body){
    const file=await ioFolder.createFile(serial+".body",{overwrite:false});
    if(typeof options.body==="string")await file.write(options.body);
    else await file.write(options.body,{format:uxp.storage.formats.binary});
  }
  const number=key.slice(key.lastIndexOf("/")+1);
  fs.writeFileSync(key+".request",JSON.stringify({path,method}),"utf8");
  for(let i=0;i<1200;i++){
    const files=await ioFolder.getEntries();
    if(files.some(f=>f.name===number+".reply")){
      const {status}=JSON.parse(fs.readFileSync(key+".reply","utf8"));
      if(status>=400)lastError=fs.readFileSync(key+".data","utf8");
      return {ok:status>=200 && status<300,status,text:async()=>fs.readFileSync(key+".data","utf8"),
        json:async()=>JSON.parse(fs.readFileSync(key+".data","utf8")),arrayBuffer:async()=>(await ioFolder.getEntry(number+".data")).read({format:uxp.storage.formats.binary})};
    }
    await sleep(100);
  }
  throw Error("本地 Bridge 请求超时 "+path);
}
function bundled(name){
  if(!name.startsWith("./"))return require(name);
  const key=name.slice(2);
  if(!(key in modules)){modules[key]={};factories[key](modules[key],bundled,forward);}
  return modules[key];
}
async function waitFor(predicate,seconds,label){
  for(let i=0;i<seconds*5;i++){if(lastError)throw Error(lastError);if(predicate())return;await sleep(200);}
  throw Error(label+"："+entry("status").textContent);
}
function click(button){if(!button || button.disabled)throw Error("控件不可点击");button.dispatchEvent(new Event("click",{bubbles:true}));}
try{
  const folder=ioFolder=await uxp.storage.localFileSystem.getEntryWithUrl(config.folder);
  source=await ps.app.open(await folder.getEntry("input.png"));
  css=document.createElement("style");css.textContent=config.css;document.body.appendChild(css);
  dialog=document.createElement("dialog");dialog.innerHTML=config.html;document.body.appendChild(dialog);
  opened=dialog.uxpShowModal({title:"真实显卡验收",size:{width:422,height:430}});
  bundled("./entry.js");
  await waitFor(()=>!entry("generate").disabled && entry("style").getAttribute("data-selected-style"),45,"面板未就绪");
  if(config.mode==="upscale"){
    entry("upscaler").value=config.model;
    entry("factor").value="4";
    entry("refineUpscale").checked=false;
    click(entry("workspace"));click(entry("chooseUpscale"));
  }else{
    click(entry("style"));click(entry("styleMenu").querySelector('[data-style-id="'+config.style+'"]'));
    entry("positive").value="A blue ceramic teacup on a wooden table, soft window light, still life photograph";
  }
  dialog.close();await opened;opened=undefined;
  report.source={id:source.id,width:source.width,height:source.height};
  click(entry("generate"));
  await waitFor(()=>entry("history").querySelector(".historySelected") || entry("status").textContent.includes("显存"),240,"未收到生成图像");
  const selected=entry("history").querySelector(".historySelected");
  if(!selected)throw Error(entry("status").textContent);
  const before=new Set(Array.from(ps.app.documents,d=>d.id));
  if(ps.app.activeDocument.id!==source.id)throw Error("活动文档已切换");
  click(selected.querySelector(".historyApply").children[0]);
  await waitFor(()=>config.mode==="upscale"?ps.app.activeDocument.id!==source.id:source.layers.length>1,45,"未写入 Photoshop");
  if(config.mode==="upscale"){
    const active=ps.app.activeDocument;
    if(before.has(active.id) || active.name!=="Upscale 4×" || active.width!==512 || active.height!==512)
      throw Error("活动文档与预期的放大结果不符");
    output=active;
  }else output=source;
  await output.saveAs.png(await folder.createFile("photoshop.png",{overwrite:false}),{},true);
  report.result={width:output.width,height:output.height,layer:output.activeLayers[0].name,thumbnails:entry("history").querySelectorAll(".historyThumb").length};
  report.passed=true;
}catch(e){report.error=String(e);report.stack=String(e.stack || "");}
finally{
  try{if(dialog){if(opened){dialog.close();await opened;}dialog.remove();}if(css)css.remove();
    if(output && output.id!==source?.id)await output.closeWithoutSaving();if(source)await source.closeWithoutSaving();
  }catch(e){report.error=String(e);report.passed=false;}
  fs.writeFileSync(dir+"/host.json",JSON.stringify(report),"utf8");
}
