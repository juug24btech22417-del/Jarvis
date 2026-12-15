const icons=Object.fromEntries('play pause stop check voice think music system handoff phone cpu ram disk battery wifi replay mute unmute cloud rain sunrise moon'.split(' ').map((key,i)=>[key,q('#icons').content.querySelectorAll('svg')[i].outerHTML]));
const island=q('#island'),intro=q('#universe'),track=q('#track');
const durations=[['home',2100],['voice',3600],['think',3100],['handoff',4650],['music',6000],['system',5400],['mini',3300]];
let tourId=0,stageId=0,touring=false,active=[],tourLine=null,playing=true,pos=79,album=0;
const labels={home:'S24 Ultra',voice:'Listening',think:'Thinking',handoff:'S24 Ultra',music:'Music',system:'System',mini:'Jarvis · Ready'};
function device(name){
  q('#islandLabel').textContent=labels[name];q('.phoneGlyph').innerHTML=icons[['mini','home','handoff'].includes(name)?'phone':name];
  island.setAttribute('aria-label',mini?'Restore Jarvis':'Phone connection details');
  island.classList.remove('expand');
}
function setLook(id){
  const old=look;look=id;body.dataset.look=id;state.metal=['#b4cafa','#a7baff','#ffbf89'][id];
  q('#finish').textContent=['After Dark','Midnight','Solar'][id];
  all('[data-style]').forEach(b=>b.setAttribute('aria-pressed',String(+b.dataset.style===id)));
  q('#voiceBars').style.display=id?'flex':'none';
  if(old!==id&&!reduced.matches)canvas.animate([{transform:'scale(.77) rotate(-28deg)',opacity:.1,filter:'blur(10px)'},{transform:'none',opacity:1,filter:'none'}],{duration:840,easing:'cubic-bezier(.18,.82,.23,1)'});
}
function fly(node,frames,opt){
  if(reduced.matches)return;
  const a=q(node).animate(frames,opt);active.push(a);return a;
}
function drop(){
  q('#dropNote').textContent='Studio · 18 files';
  q('#dropText').textContent='Sending to your left.';
  const ms=2350;clearFX=true;
  if(enabled)cue(670,-.94,.42,1.28);
  const end=-(innerWidth*.46-q('#receiver').offsetWidth/2);
  fly('#receiver',[{transform:'translateY(-50%) translateX(-160%)',opacity:0},{offset:.32,transform:'translateY(-50%) translateX(0)',opacity:1},{offset:.82,transform:'translateY(-50%) translateX(0)',opacity:1},{transform:'translateY(-50%) translateX(-160%)',opacity:0}],{duration:ms+850,easing:'ease-in-out'});
  fly('#parcel',[{opacity:0,transform:'scale(.1)'},{opacity:0,transform:'scale(.1)',offset:.21},{opacity:1,transform:'scale(1.1)',offset:.34},{opacity:1,transform:'translateX(8px)',offset:.45},{opacity:1,transform:'translateX('+end+'px) scale(.54) rotate(-12deg)',offset:.65},{opacity:0,transform:'translateX('+end+'px) scale(.05)',offset:.7},{opacity:0,transform:'translateX('+end+'px) scale(.05)'}],{duration:ms});
  fly('.inbox',[{opacity:0,transform:'scale(.35)'},{opacity:1,transform:'scale(1.2)',offset:.24},{opacity:1,transform:'scale(1)',offset:.43},{opacity:1,transform:'scale(1)'}],{duration:1390,delay:ms*.65});
  fly('#bloom',[{opacity:0},{opacity:.68},{opacity:0}],{delay:ms*.48,duration:ms*.35});
  fly('#universe',[{transform:'scale(1)',borderRadius:'0px'},{transform:'scale(.96)',borderRadius:'34px',offset:.48},{transform:'scale(1)',borderRadius:'0px'}],{duration:1100,delay:ms*.39,easing:'ease-in-out'});
  stageId=setTimeout(()=>{
    q('#dropNote').textContent='Studio · S24 Ultra';q('#dropText').textContent='Consider it delivered.';
    fly('#handoff .copy',[{opacity:.1,transform:'translateY(12px)'},{opacity:1,transform:'none'}],{duration:380,easing:'ease-out'});
  },ms*.65)
}
function change(next){
  clearTimeout(stageId);active.forEach(a=>a.cancel());active=[];
  const prior=scene;
  mini=next==='mini';body.classList.toggle('mini',mini);intro.inert=mini;device(next);
  q('#announce').textContent=labels[next];
  if(mini)return;
  from={v:voice,k:thinking,s:scale,p:phase};entered=performance.now();
  if(next==='home')from.p=phase-tau*Math.round(phase/tau);
  scene=next;body.dataset.scene=next;
  cue(next==='voice'?420:next==='music'?330:next==='system'?480:300,0,.2);
  body.classList.toggle('think',next==='think');
  all('[data-to]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.to===next&&next!=='home')));
  if(next==='voice'||next==='think'){
    q('#voiceState').textContent=next==='voice'?'Listening':'Finding the right folder';
    q('#transcript').replaceChildren();
    const phrase=next==='voice'?'“Send Studio to my phone.”':'Checking recent downloads…';
    phrase.split(' ').forEach((w,i)=>{
      const el=document.createElement('span');el.textContent=w;el.style.animationDelay=(i*(next==='voice'?220:65))+'ms';q('#transcript').append(el,' ');
    });
  }
  if(next==='handoff')drop();
  if(next==='music'){playing=true;loadTrack(0)}
  if(next==='system'){vitals()}
  if(next==='home'&&prior!=='home'&&!reduced.matches)fly('#engine',[{filter:'blur(8px)',opacity:.48},{filter:'none',opacity:1}],{duration:760,easing:'ease-out'});
}
function stopTour(){
  clearTimeout(tourId);tourLine?.cancel();touring=false;q('#tour').innerHTML=icons.play+' Play tour';
}
function tour(){
  if(touring){stopTour();change('home');return}
  touring=true;
  q('#tour').innerHTML=icons.stop+' Stop tour';
  tourLine=q('.progress').animate([{transform:'scaleX(0)'},{transform:'scaleX(1)'}],{duration:durations.reduce((s,v)=>s+v[1],0)});
  let i=0;
  function step(){
    if(i===durations.length){stopTour();change('home');return}
    const [next,delay]=durations[i++];change(next);
    tourId=setTimeout(step,delay);
  }
  step()
}
function choose(s){stopTour();change(s)}
all('[data-to]').forEach(b=>b.onclick=()=>choose(b.dataset.to));
all('[data-style]').forEach(b=>b.onclick=()=>setLook(+b.dataset.style));
q('#tour').onclick=tour;
q('#mini').onclick=()=>choose('mini');
island.onclick=()=>{
  if(mini){choose('home');return}
  island.classList.toggle('expand');
};
q('#full').onclick=async()=>{try{if(document.fullscreenElement)await document.exitFullscreen();else await document.documentElement.requestFullscreen()}catch{}};
addEventListener('keydown',e=>{
  if(e.ctrlKey||e.altKey||e.metaKey||e.repeat)return;
  const k=e.key.toLowerCase(),sceneKey={v:'voice',t:'think',h:'handoff',m:'music',s:'system',i:'mini',escape:'home'}[k];
  if(sceneKey)choose(sceneKey);else if(k==='f')q('#full').click();else if(k==='w')q('#weather').click();else if('123'.includes(k)&&k.length===1)setLook(+k-1);else if(e.code==='Space'&&e.target===body){e.preventDefault();tour()}
});
const songs=[
  ['Channa Mereya','Arijit Singh','Ae Dil Hai Mushkil',289,79],
  ['Iktara','Kavita Seth','Wake Up Sid',253,38],
  ['Kun Faya Kun','A. R. Rahman','Rockstar',470,22]
];
function sleeve(){
  const a=q('#art').getContext('2d'),n=680,sky=a.createLinearGradient(0,0,0,n);
  sky.addColorStop(0,['#531f1b','#0e2441','#222841'][album]);sky.addColorStop(.53,['#ea9052','#8fb6d5','#bb7890'][album]);sky.addColorStop(1,'#291923');a.fillStyle=sky;a.fillRect(0,0,n,n);
  const x=493,y=315;a.fillStyle='#fff1be';a.shadowColor='#ffdd8e';a.shadowBlur=40;a.beginPath();a.arc(x,y,68,0,tau);a.fill();a.shadowBlur=0;
  for(let j=0;j<7;j++){
    a.beginPath();a.moveTo(0,n);
    for(let i=0;i<=n;i++){
      let h=325+j*46;
      for(let k=1;k<75;k*=2)h+=sin(i*.009*k+j*3.7+album)*62/k+cos(i*.014*k+j)*33/k;
      a.lineTo(i,h)
    }
    a.lineTo(n,n);a.fillStyle=['#1b090c','#071831','#1c0a18'][album];a.globalAlpha=.24+j*.081;a.fill();a.globalAlpha=1
  }
  const data=a.getImageData(0,0,n,n);
  for(let i=0;i<data.data.length;i+=4){const r=Math.random()*22-11;for(let j=0;j<3;j++)data.data[i+j]+=r}
  a.putImageData(data,0,0)
}
function loadTrack(i){
  album=(i+songs.length)%songs.length;
  const [title,artist,name,total,at]=songs[album];
  q('.player h2').textContent=title;q('#artist').textContent=artist+' · '+name;
  q('.print i').innerHTML=title.replace(' ','<br>');q('.print small').textContent=artist.toUpperCase();
  track.max=total;pos=at;sleeve();musicTime(0);togglePlay(true);
  fly('.cover',[{opacity:.25,transform:'rotateY(-26deg)'},{opacity:1,transform:'none'}],{duration:630,easing:'ease-out'});
}
function clock(seconds){const v=Math.floor(seconds);return Math.floor(v/60)+':'+String(v%60).padStart(2,'0')}
function musicTime(ms){
  pos+=ms/1000;
  if(pos>=+track.max){loadTrack(album+1);return}
  track.value=pos;track.style.setProperty('--played',(pos/+track.max*100)+'%');
  q('.times :first-child').textContent=clock(pos);q('.times :last-child').textContent=clock(+track.max)
}
function togglePlay(to){playing=to;q('#pause').innerHTML=icons[to?'pause':'play'];body.classList.toggle('paused',!to)}
track.oninput=()=>{pos=Number(track.value);musicTime(0)};
q('#pause').onclick=()=>togglePlay(!playing);
q('#prev').onclick=()=>loadTrack(album-1);q('#next').onclick=()=>loadTrack(album+1);
const stats=[['ram','Memory','GB',10.2,16],['cpu','GPU','%',24,100],['wifi','Network','Mb/s',72,150],['battery','Battery','%',84,100]];
q('.stats').innerHTML=stats.map(([icon,name])=>'<div class="metric"><div>'+icons[icon]+name+'<b></b></div><canvas width="570" height="120" aria-label="Simulated '+name+' over time"></canvas></div>').join('');
function vitals(){
  level=.31+.083*cos(time*1.5)+.041*sin(time*3.9);
  q('#load').textContent=Math.round(level*100);
  all('.metric').forEach((el,i)=>{
    const c=el.querySelector('canvas').getContext('2d'),[,,unit,base,max]=stats[i],fill=c.createLinearGradient(0,0,0,120);
    fill.addColorStop(0,state.metal+'55');fill.addColorStop(1,state.metal+'00');
    c.clearRect(0,0,570,120);c.beginPath();let value;
    for(let x=0;x<=570;x+=3){
      const f=(x-570)*.022+time*1.21+i*7;
      const rate=[.054,.45,.6,.014][i];
      value=base*(1+rate*(.54*sin(f*2.1)+.26*sin(f*4.31)+.17*cos(f*7.6)+.12*cos(f*14.21)));
      c.lineTo(x,112-104*value/max)
    }
    c.strokeStyle=state.metal;c.lineWidth=2.8;c.stroke();c.lineTo(570,120);c.lineTo(0,120);c.fillStyle=fill;c.fill();
    el.querySelector('b').textContent=value.toFixed(i===0?1:0)+(unit==='%'?'':' ')+unit
  })
}
q('#voiceBars').innerHTML='<i></i>'.repeat(15);
const bars=all('#voiceBars i');
setInterval(()=>{if(scene==='voice'&&look&&!reduced.matches)bars.forEach((el,i)=>el.style.transform='scaleY('+(.13+.7*(.5+.5*sin(time*11+i*1.82))*(1-Math.abs(i-7)/10))+')')},60);
document.querySelector('[data-style="0"]').title='After Dark';
document.querySelector('[data-style="0"]').setAttribute('aria-label','After Dark');
setLook(0);
let weather=0,enabled=false,audio,clearFX=false;
const fx=q('#weatherFX'),ec=fx.getContext('2d');
const weatherNames=['Clear','Rain','Morning','Night'];
const points=Array.from({length:180},()=>({x:Math.random(),y:Math.random(),z:Math.random(),a:Math.random()*tau}));
function effects(now){
  const w=innerWidth,h=innerHeight;
  if(fx.width!==w||fx.height!==h){fx.width=w;fx.height=h}
  ec.clearRect(0,0,w,h);clearFX=false;
  if(weather){
    for(const {x,y,z,a} of points){
      const speed=weather===1?.098:.008;
      const py=(y+time*speed*(.4+z))%1*h;
      const px=x*w+sin(a+time*.14)*13+dx*35*z;
      const near=Math.min(1,Math.abs(x-.5)*3.3);
      ec.globalAlpha=(.13+z*.38)*near*near;
      if(weather===1){
        ec.strokeStyle='#c7dcff';ec.lineWidth=.25+z*.72;ec.beginPath();ec.moveTo(px,py);ec.lineTo(px-.8-z,py+4+z*z*23);ec.stroke();
        if(z>.77){ec.fillStyle='#bccde7';ec.beginPath();ec.ellipse(px,py+27,.75,1.8,0,0,tau);ec.fill()}
      }else{
        ec.globalAlpha*=.55+.45*sin(a+time);
        ec.fillStyle=weather===2?'#ffdcab':'#e9f0fa';
        ec.beginPath();ec.arc(px,weather===3?y*h:h-py,.4+z*z*1.25,0,tau);ec.fill();
      }
    }
  }
  const f=(now-entered)/2350;
  if(scene==='handoff'&&!reduced.matches&&f>.37&&f<1){
    const oy=parseFloat(getComputedStyle(q('#engine')).top);
    const end=.04*w+q('#receiver').offsetWidth/2;
    ec.fillStyle=state.metal;
    for(const {x,y,z,a} of points){
      const t=clamp((f-.4-x*.15)/.29),k=sin(t*Math.PI);
      ec.globalAlpha=k*(.4+.6*y);
      const px=mix(w*.5,end,t)+k*cos(a)*z*67;
      const py=oy+sin(a+t*4)*k*(.2+y)*h*.062;
      ec.beginPath();ec.arc(px,py,z*1.8+.2,0,tau);ec.fill();
    }
  }
  ec.globalAlpha=1;
}
q('#weather').onclick=()=>{
  weather=(weather+1)%4;body.dataset.weather=weather;clearFX=true;
  q('#weather').setAttribute('aria-pressed',String(weather!==0));
  q('#weather').innerHTML=icons[['cloud','rain','sunrise','moon'][weather]];
  q('#weather').title='Atmosphere · '+weatherNames[weather]+' (W)';
  q('#salute').textContent=['Good evening, Dhruv.','Rain again, Dhruv.','Good morning, Dhruv.','Still up, Dhruv?'][weather];
  q('#home h1').textContent=['What are we pulling off?','Perfect weather for a plan.','Shall we attempt productivity?','Ambitious. Questionable, but ambitious.'][weather];
  fly('#home',[{opacity:.1,filter:'blur(8px)'},{opacity:1,filter:'none'}],{duration:580,easing:'ease-out'});
};
function cue(freq,pan=0,length=.32,delay=0){
  if(!enabled||!audio)return;
  const now=audio.currentTime+delay,osc=audio.createOscillator(),amp=audio.createGain(),panner=audio.createStereoPanner();
  osc.frequency.setValueAtTime(freq,now);osc.frequency.exponentialRampToValueAtTime(freq*1.5,now+length);
  amp.gain.setValueAtTime(.0001,now);amp.gain.exponentialRampToValueAtTime(.043,now+.025);amp.gain.exponentialRampToValueAtTime(.0001,now+length);
  panner.pan.setValueAtTime(0,now);panner.pan.linearRampToValueAtTime(pan,now+length*.65);
  osc.connect(amp).connect(panner).connect(audio.destination);osc.start(now);osc.stop(now+length);
}
q('#sound').onclick=()=>{
  if(!audio)audio=new AudioContext();
  enabled=!enabled;
  if(enabled)audio.resume();else audio.suspend();
  q('#sound').innerHTML=icons[enabled?'unmute':'mute'];
  q('#sound').title=enabled?'Mute spatial sounds':'Enable spatial sounds';
  q('#sound').setAttribute('aria-label',q('#sound').title);
  q('#sound').setAttribute('aria-pressed',String(enabled));cue(494);
};
requestAnimationFrame(tick)
