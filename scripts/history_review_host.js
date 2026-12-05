// Isolated review transport. Only the two CPU fixtures can be submitted here.
function reviewHistoryResponse(path,method,fixture,request,ids) {
  const json=value=>({ok:true,json:async()=>value});
  if(method==="POST" && path==="/jobs"){
    if(ids.length>=2)throw Error("验收样图已全部提交");
    const length=new DataView(request).getUint32(0);
    const header=JSON.parse(decodeURIComponent(escape(String.fromCharCode(...new Uint8Array(request,4,length)))));
    if(header.prompt!==fixture.metadata.prompt || header.style!==fixture.metadata.style)throw Error("提交参数与原版样例不同");
    const entry={id:"history-"+ids.length,width:header.width,height:header.height,seed:42+ids.length};ids.push(entry.id);
    return json({jobs:[entry]});
  }
  if(method==="GET" && path==="/jobs")return json({ids:[...ids],jobs:{}});
  const match=/^\/jobs\/(history-(\d+))(\/preview|\/archive)?$/.exec(path);
  if(match && ids.includes(match[1])){
    if(method==="DELETE"){ids.splice(ids.indexOf(match[1]),1);return json({});}
    if(method==="GET" && !match[3])return json({state:"done",progress:1,error:"",timestamp:fixture.timestamp,metadata:fixture.metadata});
    if(method==="GET" && match[3]){
      const alphabet="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
      const pixels=(match[3]==="/archive"?fixture.archives:fixture.images)[Number(match[2])],bytes=[];
      for(let i=0;i<pixels.length;i+=4){
        const a=alphabet.indexOf(pixels[i]),b=alphabet.indexOf(pixels[i+1]),c=alphabet.indexOf(pixels[i+2]),d=alphabet.indexOf(pixels[i+3]);
        bytes.push((a<<2)|(b>>4));if(c>=0)bytes.push(((b&15)<<4)|(c>>2));if(d>=0)bytes.push(((c&3)<<6)|d);
      }
      return {ok:true,arrayBuffer:async()=>Uint8Array.from(bytes).buffer};
    }
  }
}
