// Exercise the installed bundle's controls in the script's disposable Photoshop document.
async function reviewRegions(folder) {
  const box=entry("conditioning"), all=selector=>Array.from(box.querySelectorAll(selector));
  const prompts=()=>all("textarea"), selects=()=>all("select"), numbers=()=>all('input[type="number"]');
  const change=(field,value,type="change")=>{
    if(!field)throw Error("未找到区域或控制层字段");
    field.value=String(value);
    field.dispatchEvent(new Event(type,{bubbles:true}));
  };
  const metadata=async()=>{
    const [reply]=await ps.action.batchPlay([{_obj:"get",_target:[
      {_property:"generatorSettings"},{_ref:"document",_id:source.id}]}],{});
    return JSON.parse(reply.generatorSettings?.photoshopAIDiffusionBindings?.json || "null");
  };
  const saved=async predicate=>{
    for(let i=0;i<60;i++){
      const state=await metadata();
      if(state && predicate(state))return state;
      await sleep(100);
    }
    throw Error("区域与控制层未写入文档："+JSON.stringify(await metadata()));
  };
  const ids=[];
  for(let i=0;i<2;i++){
    const fixture=await ps.app.open(await folder.getEntry("region-"+i+".png"));
    try{await fixture.duplicateLayers([fixture.layers[0]],source);}
    finally{await fixture.closeWithoutSaving();}
    const layer=source.layers[0];
    layer.name="同名区域";ids.push(layer.id);
  }
  document.dispatchEvent(new Event("pointerenter"));
  await sleep(400);
  for(let i=0;i<2;i++){
    const [selected]=await ps.action.batchPlay([{_obj:"select",_target:[{_ref:"layer",_id:ids[i]}],makeVisible:false}],{});
    if(selected._obj==="error" || source.activeLayers[0].id!==ids[i])throw Error("未选中区域源图层");
    click(entry("addRegion"));
    await waitFor(()=>prompts().length===i+1,5,"未绑定区域图层");
    change(prompts()[i],["石桥","流水"][i],"input");
  }
  change(numbers()[1],.25);
  click(entry("addControl"));
  if(selects()[2].value!=="scribble")throw Error("新控制层没有使用涂鸦默认值");
  const more=()=>box.querySelector(".controlMore");
  const expand=()=>{if(more()?.getAttribute("aria-expanded")==="false")click(more());};
  const preset=()=>box.querySelector(".controlPreset");
  change(selects()[2],"segmentation");
  change(selects()[3],ids[0]);
  if(more().getAttribute("aria-expanded")!=="false")throw Error("高级设置应默认收拢");
  change(preset(),4);
  await saved(s=>s.normal.controls[0]?.preset===4);
  expand();
  if(selects()[4].value!==String(ids[1]))throw Error("新控制层没有使用活动区域");
  const custom=box.querySelector(".controlCustom");
  custom.checked=true;
  custom.dispatchEvent(new Event("input",{bubbles:true}));
  await waitFor(()=>preset().disabled,3,"勾选自定义强度后预设滑块未禁用");
  if(!preset().disabled)throw Error("自定义强度时预设滑块仍可用");
  change(numbers()[2],.75);change(numbers()[3],.1);change(numbers()[4],.8);
  const checkControl=c=>c?.mode==="segmentation" && c.region===ids[1] && c.custom &&
    c.strength===.75 && c.start===.1 && c.end===.8;
  await saved(s=>s.normal.regions[1]?.prompt==="流水" && s.normal.regions[1].weight===.25 &&
    checkControl(s.normal.controls[0]) && s.normal.controls[0].layer===ids[0]);
  const selectMode=async index=>{click(entry("mode"));click(entry("modeMenu").children[index]);await sleep(150);};
  await selectMode(1);
  if(prompts().length)throw Error("普通区域串入编辑模式");
  click(entry("addRegion"));change(prompts()[0],"编辑区域","input");
  await saved(s=>s.edit.regions[0]?.prompt==="编辑区域");
  await selectMode(0);
  if(prompts().length!==2)throw Error("普通与编辑区域未分别保留");
  const originalId=source.id,psd=await folder.createFile("区域绑定.psd",{overwrite:false});
  await source.saveAs.psd(psd);await source.closeWithoutSaving();source=undefined;
  source=await ps.app.createDocument({width:64,height:64,fill:"white",name:"区域隔离测试"});
  document.dispatchEvent(new Event("pointerenter"));
  await waitFor(()=>!prompts().length && !selects().length,6,"空白文档继承了区域");
  await source.closeWithoutSaving();source=undefined;
  source=await ps.app.open(psd);document.dispatchEvent(new Event("pointerenter"));
  await waitFor(()=>prompts().length===2 && !!more(),8,"重开后未显示区域与控制层");
  if(more().getAttribute("aria-expanded")!=="false")throw Error("重开后高级设置未收拢");
  expand();
  if(!box.querySelector(".controlCustom")?.checked || !preset().disabled || Number(preset().value)!==4)throw Error("强度预设或自定义状态未恢复");
  const restored=await metadata(), linked=selects().map(s=>s.value);
  if(source.id===originalId || prompts().map(p=>p.value).join()!=="石桥,流水" ||
     linked.join()!==[ids[0],ids[1],"segmentation",ids[0],ids[1]].join() ||
     numbers().map(n=>Number(n.value)).join()!=="1,0.25,0.75,0.1,0.8" || !checkControl(restored.normal.controls[0]))
    throw Error("重开后图层、区域作用范围或参数不符："+JSON.stringify({ids,linked,restored,values:numbers().map(n=>n.value)}));
  await selectMode(1);
  if(prompts()[0]?.value!=="编辑区域")throw Error("重开后编辑区域未恢复");
  await selectMode(0);
  await source.saveAs.png(await folder.createFile("before.png",{overwrite:false}),{},true);
  const count=source.layers.length;
  expand();
  const button=all("button").find(b=>b.title==="Generate segmentation control layer from current regions");
  click(button);
  await waitFor(()=>source.layers.length===count+1,12,"从区域生成分割图失败");
  const newLayer=source.activeLayers[0];
  if(ids.includes(newLayer.id))throw Error("生成分割图覆盖了原始图层");
  await saved(s=>s.normal.controls[0]?.layer===newLayer.id && checkControl(s.normal.controls[0]));
  await source.saveAs.png(await folder.createFile("photoshop.png",{overwrite:false}),{},true);
  await saveMaskedLayers(source,folder);
  report.bindings={newDocument:source.id!==originalId,layerIds:ids,layerNames:ids.map(id=>Array.from(source.layers).find(l=>l.id===id)?.name),
    normal:restored.normal,edit:restored.edit,generatedLayer:newLayer.id,generatedName:newLayer.name,button:button.title,preset:Number(preset().value),custom:checkControl(restored.normal.controls[0])};
  report.passed=true;
}
