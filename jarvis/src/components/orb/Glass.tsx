"use client";

import { useEffect, useRef, type MutableRefObject } from "react";
import { useJarvisStore } from "@/store/jarvis.store";
import { useAudioReactivity } from "@/hooks/useAudioReactivity";
import type { Gaze } from "./OrbCore";

export default function Glass({ gaze, active }: {gaze: MutableRefObject<Gaze>; active:boolean}) {
  const canvas=useRef<HTMLCanvasElement>(null);
  const audio=useAudioReactivity();
  const awake=useRef(active);
  useEffect(()=>{awake.current=active},[active]);
  useEffect(()=>{
    const c=canvas.current;
    const g=c?.getContext("2d");
    if(!c||!g)return;
    const motion=matchMedia("(prefers-reduced-motion: reduce)");
    const {sin,cos,PI}=Math;
    const circle=(r:number,x=0,y=0)=>{g.beginPath();g.arc(x,y,r,0,2*PI)};
    const silver=(angle:number,r:number)=>{
      const x=r*cos(angle),y=r*sin(angle),grad=g.createLinearGradient(-x,-y,x,y);
      ["#e9edef","#626776","#181c24","#99a1af","#fff","#596373","#222735","#dce3ec"].forEach((v,i)=>grad.addColorStop(i/7,v));
      return grad;
    };
    // Two ribbons wrap a curved lens. Project the strands into the lens,
    // varying their tilt and specular reflection with depth.
    const ribbon=(time:number,layer:number,level:number)=>{
      const phi=time*(layer?-.64:.73)+layer*2.4;
      const surface=new Path2D();
      for(let pass=0;pass<2;pass++){
        for(let i=0;i<=112;i++){
          const a=PI*2*(pass?112-i:i)/112;
          const z=sin(a*2-phi+layer*.87);
          const radius=30+z*(4+level*2)+sin(3*a+phi)*2.9+(pass?1:-1)*(2.9+2.35*cos(a*3+phi));
          const x=radius*cos(a),y=radius*sin(a);
          if(!pass&&!i)surface.moveTo(x,y);else surface.lineTo(x,y);
        }
      }
      surface.closePath();
      g.globalAlpha=layer?.56:.86;
      g.fillStyle=silver(phi*.86,36);
      g.fill(surface,"evenodd");
      g.lineWidth=.45;g.strokeStyle=silver(-phi,39);g.stroke(surface);
      g.globalAlpha=1;
    }
    let last=0,time=0,x=0,y=0,level=0,raf=0;
    const draw=(now:number)=>{
      raf=requestAnimationFrame(draw);
      const {state,voiceLevel}=useJarvisStore.getState();
      const still=motion.matches;
      if(document.hidden||now-last<(still?150:awake.current||state!=="idle"?12:24))return;
      const dt=Math.min(.065,(now-last)/1000);last=now;
      const mix=1-Math.exp(-dt*11);
      const target=state==="listening"||state==="speaking"?voiceLevel:audio.current.level*.64;
      level+=((still?0:Math.min(1,Math.max(0,target||0)))-level)*mix;
      x+=((still?0:gaze.current.x)-x)*mix;
      y+=((still?0:gaze.current.y)-y)*mix;
      if(!still)time+=dt*((state==="thinking"?2.8:state==="sleep"? .15:awake.current?1.32:.87)+level*2);
      g.setTransform(3,0,0,3,150,150);g.clearRect(-50,-50,100,100);
      g.save();
      const size=1+sin(time*1.74)*.019+level*.072;
      g.scale(size,size);
      const soft=g.createRadialGradient(0,0,29,0,0,48);
      soft.addColorStop(0,"#9db1cb5a");soft.addColorStop(1,"#b8cee800");
      g.fillStyle=soft;g.fillRect(-49,-49,98,98);
      circle(39);g.fillStyle=silver(time*.57,39);g.fill();
      circle(37.9);g.fillStyle="#06070a";g.fill();
      g.save();circle(37.7);g.clip();
      const lens=g.createRadialGradient(-11+x*2,-13+y*2,1,0,0,38);
      lens.addColorStop(0,"#343946");lens.addColorStop(.58,"#10141c");lens.addColorStop(.84,"#050609");lens.addColorStop(1,"#424a5a");
      g.fillStyle=lens;g.fillRect(-39,-39,78,78);
      ribbon(time,0,level);ribbon(time,1,level);
      const iris=g.createRadialGradient(0,1,8,0,0,31);
      iris.addColorStop(0,"#05070b");iris.addColorStop(.6,"#080b12ef");iris.addColorStop(1,"#0d101800");
      g.fillStyle=iris;circle(32);g.fill();
      g.save();g.rotate(-.51+sin(time*.62)*.23);g.translate(x*2,y*2);
      const gleam=g.createLinearGradient(0,-35,0,-9);
      gleam.addColorStop(0,"#ffffff77");gleam.addColorStop(1,"#ffffff00");
      g.fillStyle=gleam;g.beginPath();g.ellipse(0,-23,21,8,0,0,2*PI);g.fill();
      g.restore();
      g.shadowBlur=16;g.shadowColor="#c2ddff99";
      g.fillStyle="#f6fbff";
      const blink=state==="sleep"?.13:1-.94*Math.pow(Math.max(0,cos((time+1)*1.54)),360);
      for(const sign of [-1,1]){
        const h=Math.max(1.4,(12+level*4+(state==="thinking"?sin(time*4+sign)*3:0))*blink);
        g.beginPath();g.roundRect(x*5+sign*8-2.55,y*4-h/2+1,5.1,h,3);g.fill();
      }
      g.restore();
      if(state!=="sleep"){
        g.strokeStyle=silver(time,43);g.lineCap="round";g.lineWidth=.8;
        for(let i=0;i<2;i++){
          const a=time*(state==="thinking"?2:.85)+i*PI;
          g.beginPath();g.arc(0,0,42+level,a,a+.62+level);g.stroke();
        }
      }
      g.restore();
    };
    raf=requestAnimationFrame(draw);
    return ()=>cancelAnimationFrame(raf);
  },[gaze,audio]);
  return <canvas ref={canvas} width="300" height="300" className="size-full" aria-hidden/>;
}
