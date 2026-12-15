'use strict';
const q=s=>document.querySelector(s),all=s=>[...document.querySelectorAll(s)],body=document.body;
const canvas=q('#core'),g=canvas.getContext('2d'),silk=q('#silk'),bg=silk.getContext('2d');
const tau=Math.PI*2,sin=Math.sin,cos=Math.cos,clamp=x=>Math.min(1,Math.max(0,x)),ease=x=>.5-.5*cos(Math.PI*clamp(x)),mix=(a,b,x)=>a+(b-a)*x;
const state={metal:'#b4cafa',detail:42},reduced=matchMedia('(prefers-reduced-motion: reduce)');
let W=0,H=0,phase=0,voice=0,thinking=0,scale=1,look=0,scene='home',level=.32;
let time=0,entered=0,mini=false,mx=0,my=0,dx=0,dy=0,lastTick=0,prev=0,painted=0,from={v:0,k:0,s:1,p:0};
/*original*/
function resize(){
  if(H===canvas.clientHeight&&canvas.width===Math.round(H*Math.min(devicePixelRatio,890/Math.max(1,H))))return;
  W=H=canvas.clientHeight;
  const ratio=Math.min(devicePixelRatio,890/Math.max(1,W));
  canvas.width=canvas.height=Math.round(H*ratio);
  g.setTransform(ratio,0,0,ratio,canvas.width/2,canvas.height/2);
  if(H){if(look)secondary(time);else paintOriginal();if(scene==='system')dial()}
}
new ResizeObserver(resize).observe(canvas);
function resizeBackdrop(){
  const r=Math.min(1.3,devicePixelRatio);
  silk.width=innerWidth*r;silk.height=innerHeight*r;bg.setTransform(r,0,0,r,0,0);
}
function noise(){
  const n=document.createElement('canvas');n.width=n.height=157;
  const c=n.getContext('2d'),data=c.createImageData(157,157);
  for(let i=0;i<data.data.length;i+=4){
    data.data[i]=data.data[i+1]=data.data[i+2]=Math.random()*146;data.data[i+3]=255;
  }
  c.putImageData(data,0,0);q('#grain').style.backgroundImage='url('+n.toDataURL()+')';
}
noise();resizeBackdrop();resize();addEventListener('resize',resizeBackdrop);
addEventListener('pointermove',e=>{mx=e.clientX/innerWidth-.5;my=e.clientY/innerHeight-.5});
function atmosphere(t){
  if(!look&&!['music','system'].includes(scene))return;
  const w=innerWidth,h=innerHeight,heat=scene==='music'||look===2;
  bg.clearRect(0,0,w,h);
  const rgb=heat?'254,192,136':'151,177,255';
  bg.globalCompositeOperation='lighter';
  for(let side of [-1,1]){
    bg.save();
    bg.translate(side===1?0:w,0);bg.scale(side,1);
    const ink=bg.createLinearGradient(0,0,w*.57,0);
    ink.addColorStop(0,'rgba('+rgb+',.75)');ink.addColorStop(.44,'rgba('+rgb+',.38)');ink.addColorStop(1,'rgba('+rgb+',0)');
    bg.strokeStyle=ink;
    for(let j=0;j<94;j++){
      let a=j/94,f=sin(t*.47+a+side),y=h*(.56+.15*side+.2*(a-.5)+.055*f+dy*.13);
      bg.beginPath();bg.moveTo(-5,y);
      bg.bezierCurveTo(w*(.15+dx*.08),y+h*(.13-.52*a),w*.25,h*(.1+.66*a+.085*f),w*.584,h*(.63+.17*cos(t+.4*side)));
      bg.globalAlpha=.052+.12*(.5+.5*cos(a*12+side+t*.4))**7;bg.lineWidth=j%9===0?.95:.5;bg.stroke();
    }
    bg.restore();
  }
  bg.globalAlpha=1;bg.globalCompositeOperation='source-over';
}
function secondary(t){
  g.clearRect(-W/2,-H/2,W,H);if(scale<=.002)return;
  g.save();g.scale(scale,scale);
  const solar=look===2,R=H*.335,ink=solar?'255,175,94':'131,175,255';
  const halo=g.createRadialGradient(0,0,R*.46,0,0,R*1.47);
  halo.addColorStop(0,'#030308');halo.addColorStop(.4,'rgba('+ink+',.19)');halo.addColorStop(1,'rgba('+ink+',0)');
  g.fillStyle=halo;g.fillRect(-H/2,-H/2,H,H);
  g.globalCompositeOperation='lighter';
  const grad=g.createLinearGradient(-R,-R,R,R);
  (solar?['#ffc682','#fff7c8','#a64219','#ff9942','#fff0bc']:['#a8b6ff','#6454f3','#bcefff','#4250df','#daebff']).forEach((c,i)=>grad.addColorStop(i/4,c));
  g.strokeStyle=grad;
  for(let i=0;i<106;i++){
    const b=i/105;
    g.beginPath();
    for(let j=0;j<=204;j++){
      const a=j*tau/204,s=a+t*.18;
      const v=voice*.042*(cos(28*a+phase)+sin(13*a-phase));
      const r=solar?.845+b*.11+.047*sin(s*5+b*6+phase)*sin(a*12+b*4)+v:.75+.14*b+.106*sin(3*a+phase+b*7)+.054*cos(4*a-phase+b*4)+v;
      const x=R*r*cos(a),y=R*r*sin(a)*(1-thinking*.32);
      if(j)g.lineTo(x,y);else g.moveTo(x,y);
    }
    g.lineWidth=i%8===0?1.45:.66;g.globalAlpha=.1+.12*(.5+.5*cos(b*14+t))**3;g.closePath();g.stroke();
  }
  if(solar){
    g.fillStyle='#ffe1bf';
    for(let k=0;k<560;k++){
      const a=k*2.439+t*.13,r=R*(.95+.38*(.5+.5*sin(4.58*k+t*.6))**3);
      g.globalAlpha=.6*(.5+.5*cos(t+k));g.fillRect(r*cos(a),r*sin(a),1.4,1.4);
    }
  }else if(!voice&&!thinking&&scene!=='system'){
    g.globalAlpha=.98;g.fillStyle='#eefaff';g.shadowColor='#879fff';g.shadowBlur=20;
    for(const side of [-1,1]){
      const h=R*(.27-.235*Math.pow(Math.max(0,cos(t*1.5)),250));
      g.beginPath();g.roundRect(R*(side*.2-.057+dx*.13),-h/2+R*dy*.1,.114*R,h,.065*R);g.fill();
    }
  }
  g.restore();
}
function dial(){
  g.save();g.rotate(-Math.PI*.5);
  const R=H*.43;
  for(let i=0;i<120;i++){
    g.rotate(tau/120);g.fillStyle=i<level*120?state.metal:'#ffffff40';g.fillRect(R,0,i%5?4:9,i%5?1:2);
  }
  g.restore();
}
function simulate(now){
  const t=(now-entered)/1000,f=ease(t/.6),isVoice=scene==='voice',isThink=scene==='think',dropping=scene==='handoff';
  const cycle=clamp(t/2.35);
  voice=mix(from.v,isVoice?1:0,f);
  thinking=mix(from.k,isThink?1:0,f);
  scale=mix(from.s,1,f);
  if(dropping)scale=from.s*(1-ease((cycle-.055)*4.2))+ease((cycle-.64)*3.1);
  phase=from.p+ease(t/(dropping?2.35:1.85))*(isThink?6.28:isVoice?2.7:1.35)+Math.max(0,t-1.85)*(isThink?2.2:isVoice?1.4:.079);
  if(!entered)phase=now*.000079;
  if(scene==='home'&&entered)phase=mix(from.p,0,ease(t/1.1))+Math.max(0,t-1.1)*.079;
  scale*=1+sin(time*1.1)*.012;
  if(reduced.matches){phase=isThink?2:0;scale=1;voice=isVoice?1:0;thinking=isThink?1:0}
}
function tick(now){
  requestAnimationFrame(tick);
  if(document.hidden||mini||now-lastTick<(scene==='home'?30:14))return;
  const delta=Math.min(80,now-lastTick);lastTick=now;
  if(!reduced.matches){time+=delta*.001;dx+=(mx-dx)*.08;dy+=(my-dy)*.08}
  simulate(now);
  if(now-painted>44){atmosphere(time);painted=now}
  if(scene!=='music'||now-entered<850){
    g.clearRect(-W,-H,2*W,2*H);g.save();
    if(scene!=='system'){g.translate(dx*H*.018,dy*H*.018)}
    if(look)secondary(time);else paintOriginal();
    g.restore();
    if(scene==='system')dial();
  }
  if(scene==='system'&&now-prev>130){vitals();prev=now}
  if(scene==='music'&&playing)musicTime(delta);
  if(weather||clearFX||scene==='handoff')effects(now);
}
