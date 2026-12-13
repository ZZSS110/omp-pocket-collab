import {test} from 'node:test'; import assert from 'node:assert/strict'; import {desktopScreen} from '../omp-pocket-plugin/desktop-screen.mjs';
test('first committed line remains reachable by PageUp in a narrow desktop terminal',async()=>{
 const sentinel='FIRST-COMMITTED-LINE';const lines=[sentinel+' '+'Q'.repeat(249)];
 let earliest=false;
 await desktopScreen({ui:{async custom(make){let chosen;const v=make({requestRender(){}},{},{},x=>chosen=x);const history=()=>v.render(16);
  assert(!history().some(l=>l.startsWith('FIRST')));
  for(let i=0;i<16;i++){v.handleInput('\x1b[5~');if(history().some(l=>l.startsWith('FIRST')))earliest=true;}
  v.handleInput('\x1b');return chosen;}}},()=>true,{heading:'room',options:[['exit','back']],history:()=>lines});
 assert.equal(earliest,true,'narrow terminal lost first committed line');
});

test('resizing while scrolled does not lose the visible conversation; PgDn reaches its end',async()=>{
 const lines=['FIRST '+'Q'.repeat(260)+' FINAL'];let view;
 await desktopScreen({ui:{async custom(make){let chosen;view=make({requestRender(){}},{},{},x=>chosen=x);
 view.render(16);for(let i=0;i<20;i++){view.handleInput('\x1b[5~');view.render(16);}
 const wide=view.render(100); assert(wide.some(l=>l.startsWith('FIRST'))&&wide.some(l=>l.includes(' FINAL')));
 for(let i=0;i<20;i++)view.handleInput('\x1b[6~');assert(view.render(16).some(l=>l.includes('FINAL')));view.handleInput('\x1b');return chosen;
 }}},()=>true,{heading:'room',options:[['exit','back']],history:()=>lines});
});
