// SPDX-License-Identifier: Apache-2.0
// Local stock ui.custom only: typing, selecting, pasting, polling and rendering do not authorize any action.
const ESC="\x1b",safePlain=s=>String(s??"").replace(/\r\n/g,"\n").replace(/\r/g,"\n").replace(/\t/g,"  ").replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,x=>x==="\n"?"\n":"�");
const width=c=>/\p{M}/u.test(c)?0:(c.codePointAt(0)>0xff?2:1);
export function wrapText(s,cols){const w=Math.max(4,Math.min(300,cols||60)),out=[];for(const line of safePlain(s).split("\n")){let col=0,t="";for(const ch of line){const k=width(ch);if(col+k>w&&t){out.push(t);t="";col=0;}t+=ch;col+=k;}out.push(t);}return out;}
export async function desktopScreen(ctx,valid,{heading,description=[],options=[],typing=false,history=()=>[],poll=null,timeout=300000}){
 let chosen=null,doneFlag=false,f,view=null,sel=0,input="",offset=0,visibleRows=0,flight=null,elapsed=0;
 const controller=new AbortController();const finish=(v,done)=>{if(doneFlag)return;doneFlag=true;chosen=Object.freeze(v);done(chosen);};
 const guard=()=>{try{return valid()===true;}catch{return false;}};
 const refresh=()=>{try{view?.requestRender?.();}catch{}};
 let iv,expiry;
 try{
  const result=await ctx.ui.custom((ui,_theme,_kb,done)=>{
   view=ui;f=done;
   iv=setInterval(()=>{if(doneFlag)return;if(!guard())return finish({key:"stale"},done);elapsed++;
     if(poll&&!flight&&[1,3,6,10,16,24,36,50].includes(elapsed)){
       flight=Promise.resolve().then(poll).catch(()=>{}).finally(()=>{flight=null;if(!doneFlag)refresh();});
     }
   },750);iv.unref?.();expiry=setTimeout(()=>finish({key:"exit"},done),timeout);expiry.unref?.();
   return {invalidate(){},render(cols){
     if(doneFlag||!guard())return ["OMP Pocket · 此页已关闭"];
     const out=[heading];for(const l of description)out.push(...wrapText(l,cols));
     const all=history().flatMap(l=>wrapText(l,cols));visibleRows=all.length;offset=Math.min(offset,Math.max(0,visibleRows-9));const end=visibleRows-offset;
     if(all.length){out.push(...all.slice(Math.max(0,end-9),end));if(all.length>9)out.push("PgUp / PgDn 浏览对话");}
     if(typing){out.push(...wrapText("› "+input,cols).slice(-6),"Enter 继续 · Esc 取消");}
     else {const start=Math.max(0,sel-5);for(let i=start;i<Math.min(options.length,start+10);i++)out.push(...wrapText((i===sel?"› ":"  ")+options[i][1],cols));out.push("↑ ↓ 选择 · Enter 确认 · Esc 返回");}
     return out;
   },handleInput(k){
     if(doneFlag)return;if(!guard())return finish({key:"stale"},done);
     if([ESC,ESC+"[27u","\x03"].includes(k))return finish({key:"exit"},done);
     if(k===ESC+"[5~"||k===ESC+"[6~"){offset=k===ESC+"[5~"?Math.min(Math.max(0,visibleRows-9),offset+7):Math.max(0,offset-7);}
     else if(k==="\r"||k==="\n"){if(typing)return finish({key:"text",text:input},done);if(options.length)return finish({key:options[sel][0]},done);}
     else if(!typing){if(k===ESC+"[A"||k==="k")sel=Math.max(0,sel-1);else if(k===ESC+"[B"||k==="j")sel=Math.min(options.length-1,sel+1);}
     else if(["\u007f","\b"].includes(k))input=[...input].slice(0,-1).join("");
     else if(typeof k==="string"){let t=k;
       if(k.startsWith(ESC+"[200~")&&k.endsWith(ESC+"[201~"))t=k.slice(6,-6).replace(/\r\n?/g,"\n");
       if(t&&![...t.replace(/[\n\t]/g,"")].some(c=>/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(c))&&Buffer.byteLength(input+t)<=8192)input+=t;
     }refresh();
   }};
  },{overlay:true,signal:controller.signal});
  if(flight)await flight;
  // ui.custom must return the exact object produced by the local component.
  return chosen&&result===chosen&&guard()?chosen:{key:"stale"};
 }finally{doneFlag=true;clearInterval(iv);clearTimeout(expiry);controller.abort();}
}
