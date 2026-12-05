"use client";

import { useEffect, useRef, useState } from "react";

export default function AudioCheck() {
  const [stage, setStage] = useState<"idle" | "capture" | "playing" | "confirm">("idle");
  const [message, setMessage] = useState("");
  const generation = useRef(0);
  const stream = useRef<MediaStream | null>(null);
  const context = useRef<AudioContext | null>(null);

  function release() {
    stream.current?.getTracks().forEach(track => track.stop());
    stream.current = null;
    if (context.current) void context.current.close().catch(() => {});
    context.current = null;
  }

  useEffect(() => () => { generation.current++; release(); }, []);

  async function check() {
    const run = ++generation.current;
    release();
    setStage("capture");
    setMessage("Say a few words while the microphone is checked.");
    try {
      const audio = new AudioContext();
      context.current = audio;
      await audio.resume();
      if (run !== generation.current) return;
      const input = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (run !== generation.current) { input.getTracks().forEach(track => track.stop()); return; }
      stream.current = input;
      const analyser = audio.createAnalyser();
      audio.createMediaStreamSource(input).connect(analyser);
      const samples = new Float32Array(analyser.fftSize);
      let peak = 0;
      for (let i = 0; i < 20; i++) {
        await new Promise(resolve => setTimeout(resolve, 100));
        if (run !== generation.current) return;
        analyser.getFloatTimeDomainData(samples);
        for (const value of samples) peak = Math.max(peak, Math.abs(value));
      }
      input.getTracks().forEach(track => track.stop());
      stream.current = null;
      if (peak < 0.003) {
        setMessage("Microphone opened, but the input was silent. Select the intended input in Windows Sound settings and try again.");
        setStage("idle");
        release();
        return;
      }
      setStage("playing");
      setMessage("Microphone signal detected. Listen for a short tone.");
      const tone = audio.createOscillator();
      const volume = audio.createGain();
      volume.gain.value = 0.08;
      tone.frequency.value = 440;
      tone.connect(volume).connect(audio.destination);
      tone.onended = () => {
        if (run !== generation.current) return;
        release();
        setStage("confirm");
        setMessage("Did you hear the test tone?");
      };
      tone.start();
      tone.stop(audio.currentTime + 0.35);
    } catch (error) {
      if (run !== generation.current) return;
      const denied = error instanceof DOMException && error.name === "NotAllowedError";
      setMessage(denied ? "Microphone access was denied. Allow it for this local site and retry." :
        "Audio check could not finish. Check the selected Windows input and output devices.");
      setStage("idle");
      release();
    }
  }

  return <section className="mb-4 space-y-1">
    <button type="button" className="underline" onClick={check} disabled={stage === "capture" || stage === "playing"}>
      Test microphone and speaker
    </button>
    <p role="status">{message}</p>
    {stage === "confirm" && <div className="flex gap-3">
      <button onClick={() => { setStage("idle"); setMessage("Microphone signal detected and speaker playback confirmed."); }}>Heard it</button>
      <button onClick={() => { setStage("idle"); setMessage("Microphone signal detected. Check your output device and volume in Windows Sound settings."); }}>No sound</button>
    </div>}
  </section>;
}
