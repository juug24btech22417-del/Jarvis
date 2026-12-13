// One clock, two cameras. A projected particle ring unwinds into a
// double helix on departure, then condenses into a sphere at the other end.
window.jarvisPassage = function ({outgoing, at, kind, overlay=false, complete}) {
  const root=document.createElement("div");
  root.setAttribute("aria-hidden","true");
  root.style.cssText="position:fixed;inset:0;z-index:2147483646;pointer-events:none;overflow:hidden;opacity:0;isolation:isolate";
  const c=document.createElement("canvas"),g=c.getContext("2d");
  c.style="position:absolute;inset:0;width:100%;height:100%";
  const label=document.createElement("div");
  label.style.cssText="position:absolute;top:71%;left:0;width:100%;text-align:center;color:white;font:500 13px/1.5 system-ui;letter-spacing:3px;text-transform:uppercase;text-shadow:0 2px 12px black";
  label.textContent=(outgoing?"Sending":"Receiving")+"   /   "+({chat:"Conversation",link:"Link",file:"File",note:"Note",clip:"Clipboard",job:"Mission",task:"Task",music:"Spotify"}[kind]||"Jarvis");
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
  function frame(now) {
    const time=(now-at)/1000;
    if(time<0){requestAnimationFrame(frame);return}
    if(time>2.94){window.removeEventListener("resize",resize);root.remove();complete?.();return}
    const fade=smooth(time/.28)*smooth((2.94-time)/.42);
    root.style.opacity=fade;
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
