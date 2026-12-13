// One minute of actual samples. Gaps stay blank while System was closed.
(() => {
  let samples = [];
  const plots = [
    ["cpu-chart", [["cpu", "#f3f3f3"]]],
    ["ram-chart", [["ram", "#c2c8ce"]]],
    ["net-chart", [["down", "#f2f3f4"], ["up", "#9ba9bb"]]],
  ];
  function draw() {
    if (!samples.length) return;
    const end = samples[samples.length - 1].time;
    for (const [id, series] of plots) {
      const canvas = document.getElementById(id);
      const w = canvas.clientWidth, h = canvas.clientHeight;
      if (!w) continue;
      const scale = Math.min(devicePixelRatio, 3);
      canvas.width = Math.round(w * scale);
      canvas.height = Math.round(h * scale);
      const ctx = canvas.getContext("2d");
      ctx.scale(scale, scale);
      ctx.strokeStyle = "#ffffff1a";
      ctx.lineWidth = 1;
      ctx.setLineDash([1, 5]);
      for (let i = 0; i <= 4; i++) {
        ctx.beginPath();
        const y = 5 + (h - 10) * i / 4;
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
      }
      ctx.setLineDash([]);
      const max = id === "net-chart" ? Math.max(1024, ...samples.map(s => Math.max(s.up, s.down))) : 100;
      for (const [key, color] of series) {
        const shade = ctx.createLinearGradient(0, 0, 0, h);
        shade.addColorStop(0, color + "72");
        shade.addColorStop(1, color + "02");
        let prev = 0, start, x, y;
        const finish = () => {
          ctx.stroke();
          ctx.lineTo(x, h);
          ctx.lineTo(start, h);
          ctx.closePath();
          ctx.fillStyle = shade;
          ctx.fill();
        };
        ctx.strokeStyle = color;
        ctx.setLineDash(key === "up" ? [4, 4] : []);
        ctx.lineWidth = 1.7;
        ctx.lineJoin = "round";
        for (const sample of samples) {
          const nextX = w - 5 - (end - sample.time) / 60000 * (w - 10);
          if (sample.time - prev > 8500) {
            if (prev) finish();
            ctx.beginPath();
            start = nextX;
          }
          x = nextX;
          y = h - 5 - Math.max(0, Math.min(1, sample[key] / max)) * (h - 10);
          ctx.lineTo(x, y);
          prev = sample.time;
        }
        finish();
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(x, y, 3, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
  window.plotSystem = data => {
    const time = data.sampledAt || Date.now();
    samples = samples.filter(sample => sample.time > time - 60000 && sample.time < time);
    samples.push({ time, cpu: data.cpu, ram: data.memUsed * 100 / data.memTotal, down: data.rxSec, up: data.txSec });
    draw();
  };
  window.addEventListener("resize", draw);
  for (const [id] of plots) {
    const canvas=document.getElementById(id);
    const tip=document.createElement("span");
    tip.className="sample-tip";tip.hidden=true;canvas.parentElement.append(tip);
    function inspect(e) {
      if(!samples.length)return;
      const box=canvas.getBoundingClientRect(),last=samples[samples.length-1];
      const t=last.time-60000*(1-(e.clientX-box.left)/box.width);
      const s=samples.reduce((a,b)=>Math.abs(b.time-t)<Math.abs(a.time-t)?b:a);
      const value=id==="net-chart"?"↓ "+Math.round(s.down/1024)+" ↑ "+Math.round(s.up/1024)+" KB/s":(id==="cpu-chart"?s.cpu:s.ram).toFixed(1)+"%";
      tip.textContent=Math.round((last.time-s.time)/1000)+"s ago · "+value;tip.hidden=false;
    }
    canvas.onpointerdown=e=>{canvas.setPointerCapture(e.pointerId);inspect(e)};
    canvas.onpointermove=e=>{if(canvas.hasPointerCapture(e.pointerId))inspect(e)};
    canvas.onlostpointercapture=()=>tip.hidden=true;
  }
})();
