// Exercise the installed bundle's controls in the script's disposable Photoshop document.
async function reviewRegions(folder) {
  const box=entry("conditioning"), all=selector=>Array.from(box.querySelectorAll(selector));
  const field=entry("regionalPositive"), selects=()=>all("select");
  const isRegional=()=>entry("prompts").getAttribute("data-region-active")==="true";
  const choices=()=>Array.from(entry("prompts").querySelectorAll(".regionChoice"));
  const selectPreview=async(id,text)=>{
    const hit=choices().find(b=>b.getAttribute("data-region")===String(id));click(hit);
    await waitFor(()=>id===0 ? !isRegional() : isRegional() && field.value===text && source.activeLayers[0].id===id,5,"点击预览未切换到指定区域");
  };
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
  const baseId=source.layers[0].id, ids=[];
  const selectLayer=async id=>{
    const [r]=await ps.action.batchPlay([{_obj:"select",_target:[{_ref:"layer",_id:id}],makeVisible:false}],{});
    if(r._obj==="error" || source.activeLayers[0].id!==id)throw Error("未选中目标测试图层");
  };
  const link=()=>entry("regionAbove").querySelector(".regionLink");
  const setLinked=async(id,on)=>{
    await selectLayer(id);
    await waitFor(()=>field.value==="流水" && link()?.getAttribute("data-layer")===String(id) && !link().disabled && link().getAttribute("aria-pressed")===String(!on),5,"区域链条与图层选择不同步");
    click(link());
    await saved(s=>s.normal.regions[1].layers.includes(id)===on);
  };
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
    await waitFor(()=>isRegional() && choices().length===i+1,5,"未绑定区域图层");
    change(field,["石桥","流水"][i],"input");
  }
  await selectPreview(ids[0],"石桥");
  await selectPreview(0);
  const common="雨后的河岸";
  change(entry("positive"),common,"input");
  await selectPreview(ids[1],"流水");
  if(entry("positive").value!==common)throw Error("区域切换覆盖了通用提示词");
  const regionOptions=()=>entry("regionAbove").querySelector(".regionOptions");
  click(regionOptions());
  change(entry("regionAbove").querySelector('input[type="number"]'),.25);
  click(regionOptions());
  click(entry("addControl"));
  if(selects()[0].value!=="scribble")throw Error("新控制层没有使用涂鸦默认值");
  const more=()=>box.querySelector(".controlMore");
  const expand=()=>{if(more()?.getAttribute("aria-expanded")==="false")click(more());};
  const preset=()=>box.querySelector(".controlPreset");
  change(selects()[0],"segmentation");
  change(selects()[1],ids[0]);
  if(more().getAttribute("aria-expanded")!=="false")throw Error("高级设置应默认收拢");
  change(preset(),4);
  await saved(s=>s.normal.controls[0]?.preset===4);
  expand();
  if(selects()[2].value!==String(ids[1]))throw Error("新控制层没有使用活动区域");
  if(!box.querySelector(".controlAmount")?.disabled || box.querySelector(".intervalStart")?.getAttribute("aria-disabled")!=="true")
    throw Error("使用预设时高级滑块应显示并禁用");
  const custom=box.querySelector(".controlCustom");
  custom.checked=true;
  custom.dispatchEvent(new Event("input",{bubbles:true}));
  await waitFor(()=>preset().disabled,3,"勾选自定义强度后预设滑块未禁用");
  if(!preset().disabled)throw Error("自定义强度时预设滑块仍可用");
  dialog.style.height="690px";dialog.style.overflowY="auto";
  opened=dialog.uxpShowModal({title:"控制层高级设置验收",size:{width:422,height:690}});
  await waitFor(()=>box.querySelector(".intervalTrack")?.getBoundingClientRect().width>40,4,"展开后范围滑块没有可见宽度");
  change(box.querySelector(".controlAmount"),38);
  const low=box.querySelector(".intervalStart"),high=box.querySelector(".intervalEnd");
  const track=box.querySelector(".intervalTrack");
  const key=(field,value)=>field.dispatchEvent(new KeyboardEvent("keydown",{key:value,bubbles:true}));
  const read=()=>[low,high].map(el=>Number(el.getAttribute("aria-valuenow")));
  await waitFor(()=>track.getBoundingClientRect().width>40 && low.getBoundingClientRect().width>0,4,"区间控件没有获得可点击的尺寸");
  const bounds=track.getBoundingClientRect();
  async function drag(handle,step){
    await sleep(100);
    const rect=handle.getBoundingClientRect();
    const send=(target,type,x)=>{
      const e=new Event(type,{bubbles:true,cancelable:true});
      Object.assign(e,{button:0,pointerId:9,clientX:x,clientY:rect.top+rect.height/2});
      target.dispatchEvent(e);
    };
    send(track,"pointerdown",rect.left+rect.width/2);
    send(document,"pointermove",bounds.left+bounds.width*step/20);
    send(document,"pointerup",bounds.left+bounds.width*step/20);
  }
  key(low,"Home");key(high,"End");
  await drag(low,20);
  if(read().join()!=="1,1")throw Error("双手柄未在终点重合："+read());
  await drag(low,2);
  if(read().join()!=="0.1,1")throw Error("重合后向左拖动未分离起点："+read());
  await drag(high,16);
  if(read().join()!=="0.1,0.8")throw Error("拖动终点失败："+read());
  key(low,"End");key(high,"Home");
  if(read().join()!=="0.8,0.8")throw Error("越界时手柄没有停在相遇位置："+read());
  await drag(high,18);
  if(read().join()!=="0.8,0.9")throw Error("重合后向右拖动未分离终点："+read());
  await drag(low,2);await drag(high,16);
  report.interval={strength:box.querySelector(".controlAmount").value/50,values:read(),overlapBothDirections:true};
  dialog.close();await opened;opened=undefined;
  const checkControl=c=>c?.mode==="segmentation" && c.region===ids[1] && c.custom &&
    c.strength===.76 && c.start===.1 && c.end===.8;
  await saved(s=>s.normal.regions[1]?.prompt==="流水" && s.normal.regions[1].weight===.25 &&
    checkControl(s.normal.controls[0]) && s.normal.controls[0].layer===ids[0]);
  await selectPreview(ids[0],"石桥");
  if(more())throw Error("流水的控制层串入石桥区域");
  const [selected]=await ps.action.batchPlay([{_obj:"select",_target:[{_ref:"layer",_id:ids[1]}],makeVisible:false}],{});
  if(selected._obj==="error")throw Error("无法选中流水图层");
  await waitFor(()=>field.value==="流水" && !!more(),5,"宿主变更活动图层后区域提示词或控制层未跟随");
  await setLinked(baseId,true);
  await selectLayer(ids[1]);await sleep(350);
  report.activeRegion={common,switchByPreview:true,switchByLayer:true,separateControls:true};
  const selectMode=async index=>{click(entry("mode"));click(entry("modeMenu").querySelectorAll(".panelButton")[index]);await sleep(150);};
  await selectMode(1);
  if(isRegional() || choices().length)throw Error("普通区域串入编辑模式");
  click(entry("addRegion"));change(field,"编辑区域","input");
  await saved(s=>s.edit.regions[0]?.prompt==="编辑区域");
  await selectMode(0);
  if(!isRegional() || field.value!=="流水" || choices().length!==2)throw Error("普通与编辑区域未分别保留");
  const originalId=source.id,psd=await folder.createFile("区域绑定.psd",{overwrite:false});
  await source.saveAs.psd(psd);await source.closeWithoutSaving();source=undefined;
  source=await ps.app.createDocument({width:64,height:64,fill:"white",name:"区域隔离测试"});
  document.dispatchEvent(new Event("pointerenter"));
  await waitFor(()=>!isRegional() && !choices().length && !selects().length,6,"空白文档继承了区域");
  await source.closeWithoutSaving();source=undefined;
  source=await ps.app.open(psd);document.dispatchEvent(new Event("pointerenter"));
  await waitFor(()=>isRegional() && field.value==="流水" && !!more(),8,"重开后未显示区域与控制层");
  if(more().getAttribute("aria-expanded")!=="false")throw Error("重开后高级设置未收拢");
  expand();
  if(!box.querySelector(".controlCustom")?.checked || !preset().disabled || Number(preset().value)!==4)throw Error("强度预设或自定义状态未恢复");
  const restored=await metadata(), linked=selects().map(s=>s.value);
  if(source.id===originalId || choices().length!==2 || field.value!=="流水" || entry("positive").value!==common ||
     linked.join()!==["segmentation",ids[0],ids[1]].join() ||
     restored.normal.regions.map(r=>r.weight).join()!=="1,0.25" || Number(box.querySelector(".controlAmount").value)!==38 ||
     box.querySelector(".intervalStart").getAttribute("aria-valuenow")!=="0.1" ||
     box.querySelector(".intervalEnd").getAttribute("aria-valuenow")!=="0.8" || !checkControl(restored.normal.controls[0]))
    throw Error("重开后图层、区域作用范围或参数不符："+JSON.stringify({ids,linked,restored}));
  await selectMode(1);
  if(!isRegional() || field.value!=="编辑区域")throw Error("重开后编辑区域未恢复");
  await selectMode(0);
  if(restored.version!==2 || restored.normal.regions[1].layers.join()!==[ids[1],baseId].join())throw Error("一对多绑定未随 PSD 恢复");
  await setLinked(baseId,false);
  await selectLayer(ids[1]);await sleep(350);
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
  await setLinked(baseId,true);
  await selectLayer(newLayer.id);
  click(entry("generate"));
  await waitFor(()=>prepared,40,"没有从生成入口取得控制工作流");
  await saveMaskedLayers(source,folder);
  report.bindings={newDocument:source.id!==originalId,layerIds:ids,layerNames:ids.map(id=>Array.from(source.layers).find(l=>l.id===id)?.name),
    normal:restored.normal,edit:restored.edit,generatedLayer:newLayer.id,generatedName:newLayer.name,button:button.title,preset:Number(preset().value),custom:checkControl(restored.normal.controls[0])};
  await selectLayer(ids[1]);
  await waitFor(()=>link()?.getAttribute("data-layer")===String(ids[1]),5,"未返回原区域图层");
  click(entry("addRegion"));
  const grouped=await saved(s=>s.normal.regions.length===3);
  const groupId=grouped.normal.regions[2].layers[0];
  const group=Array.from(source.layers).find(l=>l.id===groupId);
  if(group?.kind!=="group" || !group.layers.length)throw Error("在已绑定图层新增区域未建立独立的绘画组");
  await selectLayer(group.layers[0].id);
  await waitFor(()=>link()?.getAttribute("data-layer")===String(group.layers[0].id) && link().disabled,5,"组内子图层未继承区域");
  const remove=Array.from(entry("regionAbove").querySelectorAll(".panelButton")).find(b=>b.getAttribute("data-region-action")==="remove");
  click(remove);
  await saved(s=>s.normal.regions.length===2);
  if(!Array.from(source.layers).some(l=>l.id===groupId))throw Error("移除区域意外移除了绘画组");
  report.activeRegion.createdGroup=groupId;report.activeRegion.removedBindingKeptGroup=true;
  report.passed=true;
}
