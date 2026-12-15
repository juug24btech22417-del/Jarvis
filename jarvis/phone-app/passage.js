// A stack lifts out of the window and turns edge-on. Both endpoints
// cross the same silver line at the midpoint of the transfer clock.
function transferStack(g,w,h,u,ease,bell){
  const r=Math.min(w*.214,h*.153,122), slit=h*.315;
  const lift=ease((u-.12)/.54), flight=ease((u-.82)/.68);
  const spread=lift*(1-flight), pulse=bell(u-1.47,.153);
  const glow=ease(u/.41)*(1-ease((u-1.68)/.95));
  if(glow<.001)return;
  g.save();
  g.globalAlpha=glow;
  const wash=g.createRadialGradient(w/2,h*.44,0,w/2,h*.44,Math.hypot(w,h)*.55);
  wash.addColorStop(0,"#27292efa");wash.addColorStop(.52,"#0c0d10fa");wash.addColorStop(1,"#030405fa");
  g.fillStyle=wash;g.fillRect(0,0,w,h);
  g.translate(w/2,slit);
  const silver=(a,b,c,d)=>{
    const m=g.createLinearGradient(a,b,c,d);
    ["#686b71","#fafafa","#a0a4ac","#44474f","#d6dae1","#fff","#787f88"].forEach((v,i)=>m.addColorStop(i/6,v));
    return m;
  };
  // Foreshortened rings propagate along the focal plane.
  for(let i=0;i<4;i++){
    const k=(u-1.29-i*.11)/1.12;
    if(k<=0||k>=1)continue;
    const q=1-(1-k)**3;
    g.globalAlpha=glow*.66*Math.sin(Math.PI*k)*(1-k);
    g.lineWidth=.6+i*.15;g.strokeStyle=silver(-r,0,r,0);
    g.beginPath();g.ellipse(0,0,r*(.4+3.1*q),r*(.011+.55*q),0,0,Math.PI*2);g.stroke();
  }
  if(u<1.51){
    const pitch=.94-.34*spread-.93*flight;
    const s=r*(.35+.65*lift-.65*flight);
    const y=(h*.49-slit+r*.47*(1-lift))*(1-flight);
    g.globalAlpha=glow*lift*(1-ease((u-1.37)/.13));
    // Draw in local space so the bevel and its moving reflection stay aligned.
    for(let i=2;i>=0;i--){
      g.save();
      g.translate((i-1)*s*.07*spread,y+(i-1)*s*.33*spread);
      g.scale(s,s*pitch);
      g.rotate(-.38+.99*lift+.22*flight-(i-1)*.115*spread);
      const plate=new Path2D();
      plate.roundRect(-.86,-.86,1.72,1.72,.29);
      g.fillStyle="#020306";g.translate(0,.074);g.fill(plate);g.translate(0,-.074);
      const z=u*2.6-2.1+i*.44;
      g.fillStyle=silver(-1,z-1,1,z+1);
      g.translate(0,.041);g.fill(plate);g.translate(0,-.041);
      const face=g.createLinearGradient(-.65,-1,.68,1);
      face.addColorStop(0,i===0?"#71767f":"#565960");
      face.addColorStop(.39,"#25272b");face.addColorStop(.8,"#090b0f");face.addColorStop(1,"#30343b");
      g.fillStyle=face;g.fill(plate);
      g.lineWidth=.017;g.strokeStyle=silver(-.9,z-1,.9,z+1);g.stroke(plate);
      g.clip(plate);
      const gleam=g.createLinearGradient(z-.77,0,z+.45,.3);
      ["#ffffff00","#ffffff07","#ffffff33","#ffffff0a","#ffffff00"].forEach((v,j)=>gleam.addColorStop(j/4,v));
      g.fillStyle=gleam;g.fillRect(-1,-1,2,2);
      if(i===0){
        g.rotate(-.55);
        g.lineCap="round";g.lineJoin="round";g.lineWidth=.094;g.strokeStyle=silver(-.42,-.19,.22,.53);
        g.beginPath();g.moveTo(-.12,-.32);g.lineTo(.23,-.32);g.lineTo(.23,.1);
        g.bezierCurveTo(.23,.42,-.2,.46,-.3,.19);g.stroke();
      }
      g.restore();
    }
  }
  g.globalAlpha=glow*bell(u-1.47,.46);
  g.scale(r*(1.12+pulse*1.13),r*(.024+pulse*.14));
  const ray=g.createRadialGradient(0,0,0,0,0,1);
  ray.addColorStop(0,"#fff");ray.addColorStop(.22,"#e3e9f388");ray.addColorStop(1,"#abb5cb00");
  g.fillStyle=ray;g.fillRect(-1,-1,2,2);g.scale(1,.09);g.fillRect(-1,-1,2,2);
  g.restore();
}

// A palm gesture moves the live Jarvis surface. No screenshot or camera
// image is copied. The bezel follows the same scale as the interactive UI.
function airScreen(shade,outgoing,gesture,reduced,canvas){
  const behind=document.createElement("div");
  const surface=shade&&!shade.hidden?shade:null;
  const g=canvas.getContext("2d");
  behind.setAttribute("aria-hidden","true");
  behind.style.cssText="position:fixed;inset:0;z-index:2099999999;background:radial-gradient(ellipse at 50% 24%,#303033,#101011 57%,#030303);pointer-events:none";
  if(surface&&!reduced)surface.before(behind);
  let width,height,dpr;
  const ease=x=>{x=Math.max(0,Math.min(1,x));return x*x*(3-2*x)};
  const bell=(x,w)=>Math.exp(-((x/w)**2));
  function draw(t){
    if(reduced)return;
    const w=innerWidth,h=innerHeight;
    if(w!==width||h!==height){
      width=w;height=h;dpr=Math.min(2,devicePixelRatio,2200/w);
      canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr);
      g.setTransform(dpr,0,0,dpr,0,0);
    }
    const edge=Math.min(w,h);
    // Quick compression and a longer, damped return. The receive stroke
    // settles at the 2.31 s landing point on the shared transfer clock.
    const u=gesture?t:outgoing?t:2.94-t;
    const press=gesture?ease(u/.205)*(1-ease((u-.205)/.495)):
      ease((u-.025)/.565)*(1-ease((u-.59)/1.14));
    const recoil=gesture?bell(t-.705,.095)*.004:0;
    const scale=1-press*(gesture?.116:.066)+recoil;
    const x=w*(1-scale)/2,y=h*(1-scale)/2;
    const radius=Math.min(48,edge*.11)*Math.sqrt(press);
    const travel=ease(u/(gesture?.7:1.76));
    if(surface){
      surface.style.transform="scale("+scale+")";
      surface.style.borderRadius=radius+"px";
      surface.style.overflow="hidden";
      behind.style.opacity=String(ease(press*1.6));
    }
    g.clearRect(0,0,w,h);
    if(!gesture)transferStack(g,w,h,u,ease,bell);
    if(press<.001)return;
    g.save();
    const frame=new Path2D();
    frame.roundRect(x+.5,y+.5,w*scale-1,h*scale-1,radius*scale);
    // One fine, moving reflection across the chamfer, with a matte interior.
    const center=h*(1.18-1.36*travel);
    const band=g.createLinearGradient(w*.5-edge*.18,center-h*.38,w*.5+edge*.18,center+h*.38);
    band.addColorStop(0,"#ffffff25");
    band.addColorStop(.39,"#ffffff48");
    band.addColorStop(.5,"#ffffffd0");
    band.addColorStop(.62,"#ffffff50");
    band.addColorStop(1,"#ffffff22");
    g.globalAlpha=Math.sqrt(press);
    g.lineWidth=1.15;g.strokeStyle=band;g.stroke(frame);
    g.clip(frame);
    g.lineWidth=6;g.globalAlpha=press*.075;g.stroke(frame);
    g.lineWidth=20;g.globalAlpha=press*.034;g.stroke(frame);
    g.restore();
  }
  return {draw,clear(){
    behind.remove();
    if(surface){for(const prop of ["transform","border-radius","overflow"])surface.style.removeProperty(prop)}
  }};
}
let cancelPalm;
window.jarvisPalm=function(shade,outgoing){
  if(!shade||matchMedia("(prefers-reduced-motion: reduce)").matches)return;
  cancelPalm?.();
  const c=document.createElement("canvas");
  c.style.cssText="position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:2147483646";
  document.body.append(c);
  const scene=airScreen(shade,outgoing,true,false,c);
  const start=performance.now();
  let frame;
  cancelPalm=()=>{cancelAnimationFrame(frame);scene.clear();c.remove();cancelPalm=null};
  function tick(now){
    if(shade.hidden||!shade.isConnected||now-start>=900)return cancelPalm();
    scene.draw((now-start)/1000);
    frame=requestAnimationFrame(tick);
  }
  frame=requestAnimationFrame(tick);
};

// One clock, two cameras. A projected particle ring unwinds into a
// double helix on departure, then condenses into a sphere at the other end.
// Both screens share a clock. A file crosses the seam at 1.47 seconds.
// The edge is mirrored on Android because the setting describes phone placement.
function acrossEdge(g,w,h,t,outgoing,side,phone,reduced){
  const sign=(side==="right"?1:-1)*(phone?-1:1);
  const u=outgoing?t:2.94-t;
  const ease=x=>{x=Math.max(0,Math.min(1,x));return x*x*(3-2*x)};
  const peak=Math.exp(-(((u-1.47)/.27)**2));
  const radius=Math.min(85,w*.17,h*.115), travel=Math.min(w*.5,radius*5.2);
  g.clearRect(0,0,w,h);
  g.save();g.translate(sign>0?w:0,h*.48);g.scale(-sign,1);
  const glow=g.createRadialGradient(0,0,0,0,0,travel*1.4);
  glow.addColorStop(0,"#14161ced");glow.addColorStop(.56,"#0a0b10bd");glow.addColorStop(1,"#0a0a0a00");
  g.fillStyle=glow;g.fillRect(0,-h,w,h*2);
  if(!reduced){
    for(let j=0;j<14;j++){
      const f=(j/14+u*.6)%1;
      g.beginPath();g.ellipse(0,0,travel*.88*f,(.92+f*.57)*radius,0,-Math.PI/2,Math.PI/2);
      g.strokeStyle="rgba(207,218,233,"+(.22*(1-f)*Math.sin(f*Math.PI))+")";g.lineWidth=.9;g.stroke();
    }
    const sweep=ease((u-.64)/.89);
    for(let j=2;j>=0;j--){
      const progress=ease((u-.59-j*.046)/.9);
      const x=(.72-progress*.99)*travel;
      g.save();
      g.translate(x,-radius*(.55*Math.sin(progress*3.14)+j*.095));
      const s=radius*(.56+.44*ease(u/.47)-.4*sweep);
      g.scale(s*(1-.62*sweep),s);g.rotate(-.14+j*.123+sweep*.32);
      g.globalAlpha=ease(u/.43);
      const body=g.createLinearGradient(-1,-.8,1,.62);
      ["#797d86","#2e3036","#14151a","#0d0e10","#494c52"].forEach((c,i)=>body.addColorStop(i/4,c));
      g.beginPath();g.roundRect(-.8,-.94,1.6,1.88,.25);
      g.fillStyle=body;g.fill();g.lineWidth=.017;g.strokeStyle="#e8edf7";g.stroke();
      g.beginPath();g.moveTo(-.42,-.41);g.lineTo(.38,-.41);g.moveTo(-.42,-.15);g.lineTo(.38,-.15);g.moveTo(-.42,.11);g.lineTo(.1,.11);
      g.lineWidth=.055;g.lineCap="round";g.stroke();
      g.restore();
    }
  }
  const slit=radius*(1.4+(reduced?0:peak*1.6));
  g.scale((reduced?8:16+peak*85),slit);
  const beam=g.createRadialGradient(0,0,0,0,0,1);
  beam.addColorStop(0,"#f3f6ffdc");beam.addColorStop(.3,"#c3d2eb43");beam.addColorStop(1,"#adb7cf00");
  g.fillStyle=beam;g.fillRect(0,-1,1,2);
  g.scale(.09,1);g.fillRect(0,-1,1,2);
  g.restore();
}

window.jarvisPassage = function ({outgoing, at, kind, air=false, spatial="",phone=false,shade, overlay=false, complete}) {
  const root=document.createElement("div");
  root.setAttribute("aria-hidden","true");
  root.style.cssText="position:fixed;inset:0;z-index:2147483646;pointer-events:none;overflow:hidden;opacity:0;isolation:isolate";
  const c=document.createElement("canvas"),g=c.getContext("2d");
  c.style="position:absolute;inset:0;width:100%;height:100%";
  const label=document.createElement("div");
  label.style.cssText="position:absolute;top:71%;left:0;width:100%;text-align:center;color:white;font:500 13px/1.5 system-ui;letter-spacing:3px;text-transform:uppercase;text-shadow:0 2px 12px black";
  label.textContent=(outgoing?"Sending":"Receiving")+"   /   "+({chat:"Conversation",link:"Link",file:"File",folder:"Folder",batch:"Files",note:"Note",clip:"Clipboard",job:"Mission",task:"Task",music:"Spotify"}[kind]||"Jarvis");
  const across=spatial==="left"||spatial==="right";
  const sculpted=air||kind==="file"||kind==="batch"||kind==="folder";
  if(sculpted){
    if(air)label.textContent=outgoing?"Sending through Air Handoff":"Receiving through Air Handoff";
    label.style.cssText+=";top:auto;bottom:max(7%,env(safe-area-inset-bottom));left:50%;transform:translateX(-50%);width:max-content;max-width:88%;text-transform:none;letter-spacing:.15px;font-size:13px;font-weight:500;color:#ededee;background:#171718e8;box-shadow:0 6px 20px #0005,inset 0 0 0 1px #ffffff18;padding:10px 17px;border-radius:32px";
  }
  if(across){
    label.textContent=outgoing?"Spatial Drop  ·  Sending":"Spatial Drop  ·  Receiving";
    label.style.cssText+=";font-size:12px;letter-spacing:.3px;text-transform:none;background:#101116eb;padding:10px 16px;width:max-content;top:auto;bottom:17%;border-radius:24px;left:"+(wantsRight()?"75%":"25%")+";transform:translateX(-50%)";
    function wantsRight(){return innerWidth<700?false:(spatial==="right")!==phone}
    if(innerWidth<700)label.style.left="50%";
  }
  root.append(c,label);document.body.append(root);
  const tau=2*Math.PI, sin=Math.sin, cos=Math.cos;
  const reduced=matchMedia("(prefers-reduced-motion: reduce)").matches;
  const clamp=x=>Math.min(1,Math.max(0,x));
  function smooth(x){x=clamp(x);return x*x*(3-2*x)}
  let w,h,r,ratio;
  function resize(){
    w=innerWidth;h=innerHeight;r=Math.min(w*.265,h*.175,198);
    ratio=Math.min(2,devicePixelRatio,1900/w);
    c.width=Math.round(w*ratio);c.height=Math.round(h*ratio);g.setTransform(ratio,0,0,ratio,0,0);
  }
  resize();window.addEventListener("resize",resize);
  function light(x,y,a,b,colour){
    g.save();g.translate(x,y);g.scale(a,b);
    const p=g.createRadialGradient(0,0,0,0,0,1);
    p.addColorStop(0,colour);p.addColorStop(.32,"rgba(90,148,255,.16)");p.addColorStop(1,"rgba(24,59,187,0)");
    g.fillStyle=p;g.fillRect(-1,-1,2,2);g.restore();
  }
  let seed=1249;
  function random(){seed=seed*16807%2147483647;return seed/2147483647}
  const stars=Array.from({length:w>650?1350:720},(_,i)=>({
    a:i*2.3999632297,v:random(),d:random(),k:random(),e:random(),band:i%3
  }));
  const line=["#f1fbff","#86c6ff","#bab4ff"];
  const cx=()=>w/2, cy=()=>h*.46;
  const screen=sculpted&&!across?airScreen(shade,outgoing,false,reduced,c):null;
  function frame(now) {
    const time=(now-at)/1000;
    if(time<0){requestAnimationFrame(frame);return}
    if(time>2.94){screen?.clear();window.removeEventListener("resize",resize);root.remove();complete?.();return}
    const fade=smooth(time/.28)*smooth((2.94-time)/.42);
    root.style.opacity=fade;
    if(across){
      acrossEdge(g,w,h,time,outgoing,spatial,phone,reduced);
      requestAnimationFrame(frame);
      return;
    }
    if(sculpted){
      if(cancelPalm)cancelPalm();
      screen.draw(time);
      requestAnimationFrame(frame);
      return;
    }
    g.globalCompositeOperation="source-over";g.globalAlpha=1;g.clearRect(0,0,w,h);
    g.fillStyle=overlay?"rgba(3,5,10,.48)":"rgba(3,4,8,.78)";g.fillRect(0,0,w,h);
    g.translate(cx(),cy());
    g.globalCompositeOperation="lighter";
    // The two devices cross the focal plane at 1.45s.
    const t=reduced?.45:outgoing?time:2.94-time;
    const rise=smooth((t-.32)/1.27),flash=Math.exp(-Math.pow((t-1.44)/.18,2));
    const build=smooth(t/.6), turn=.3+t*.86;
    const apex=-cy()-r*.22;
    const core=apex*rise;
    light(0,core,r*2.9,r*2.2,"rgba(82,138,240,.36)");
    light(0,core,r*(.56+flash),r*(.56+flash),"rgba(234,251,255,.54)");
    for(let layer=0;layer<3;layer++){
      const opening=smooth((t-.04*layer)/.8);
      g.save();g.translate(0,core);
      g.rotate(-.4+layer*.45+rise*1.36);
      const radius=r*(.44+.7*opening+layer*.13)*(1-.81*rise);
      g.scale(1,.34+.35*Math.abs(sin(turn+layer*1.3)));
      g.strokeStyle=line[layer];g.lineWidth=1.1;
      g.globalAlpha=(.15+layer*.05)*(1-rise);
      g.beginPath();g.arc(0,0,radius,0,tau);g.stroke();
      g.globalAlpha*=2;g.lineWidth=2.3;
      g.beginPath();g.arc(0,0,radius,t*3+layer*2,t*3+layer*2+.92);g.stroke();
      g.restore();
    }
    for(const s of stars) {
      const delay=s.v*.65, f=smooth((t-.48-delay)/.98);
      const a=s.a+turn*(1+s.d*.52)+f*5;
      const q=2*s.v-1, radial=Math.sqrt(1-q*q);
      const x0=cos(a)*radial,y0=q,z0=sin(a)*radial;
      const z=z0*cos(turn)-y0*sin(turn);
      const tilt=y0*cos(turn)+z0*sin(turn);
      const depth=3.2/(3.2-z);
      const size=r*depth*(.8+.7*(1-build)*s.e);
      const coil=sin(f*6.28+turn*3+s.band*tau/3+s.k*.47);
      const x=x0*size*(1-f)+coil*r*(.17+.55*f)*sin(f*Math.PI);
      const y=tilt*size*(1-f)+apex*f;
      if (y < -cy()-8) continue;
      const alpha=(.15+.8*(z+1)/2)*(.35+.65*s.d);
      g.globalAlpha=clamp(alpha+f*.36);
      g.fillStyle=line[s.band];
      const dot=(.54+1.3*s.k)*depth;
      if(f>.02 && f<.99) {
        g.strokeStyle=g.fillStyle;g.lineWidth=dot*.85;
        g.beginPath();g.moveTo(x,y);g.lineTo(x+coil*2,y+sin(f*Math.PI)*s.d*13);g.stroke();
      } else {g.beginPath();g.arc(x,y,dot,0,tau);g.fill();}
    }
    g.globalAlpha=.67;
    light(0,core,r*2.7,r*.043,"rgba(203,236,255,.84)");
    if(!reduced) {
      g.globalAlpha=flash;light(0,-cy(),w*.8,r*1.6,"white");
      for(let i=0;i<3;i++){
        const f=clamp((t-1.06-i*.12)/1.36);
        g.globalAlpha=sin(f*Math.PI)*.37;g.strokeStyle=line[i];g.lineWidth=2*(1-f)+.4;
        g.beginPath();g.ellipse(0,-cy(),w*.84*f,h*.83*f,0,0,tau);g.stroke();
      }
    }
    g.setTransform(ratio,0,0,ratio,0,0);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  return ()=>{at=-1e6;};
};
