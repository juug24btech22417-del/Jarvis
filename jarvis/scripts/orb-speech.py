"""One local recognizer. The audio device is opened only for an explicit listen turn."""
import collections
import json
import os
import pathlib
import queue
import sys
import threading
import time
import wave

import numpy as np
import webrtcvad
from faster_whisper import WhisperModel

ROOT = pathlib.Path(os.environ["LOCALAPPDATA"]) / "Jarvis" / "Voice"
model = WhisperModel(str(ROOT / "base.en"), device="cpu", compute_type="int8",
                     cpu_threads=4, num_workers=1, local_files_only=True)


def emit(kind, **fields):
    print(json.dumps(dict(kind=kind, **fields)), flush=True)


def transcribe(frames, hint, partial=False):
    samples = np.frombuffer(b"".join(frames), dtype="<i2").astype(np.float32) / 32768
    peak = np.max(np.abs(samples))
    samples *= min(8.0, 0.85 / max(peak, 0.001))
    segments, _ = model.transcribe(samples, language="en", beam_size=1 if partial else 3,
        temperature=0, condition_on_previous_text=False, without_timestamps=True,
        initial_prompt=hint or None, max_new_tokens=160)
    segments = list(segments)
    text = " ".join(s.text.strip() for s in segments).strip()
    if not segments or not text or min(s.avg_logprob for s in segments) < -1.15:
        return ""
    return text


def wav_frames(filename):
    with wave.open(filename, "rb") as stream:
        if (stream.getframerate(),stream.getnchannels(),stream.getsampwidth()) != (16000,1,2):
            raise ValueError("Expected 16 kHz mono PCM16")
        while data := stream.readframes(480):
            yield data.ljust(960,b"\0")
        for _ in range(35):
            yield bytes(960)


def microphone():
    import sounddevice as sd
    chunks = queue.Queue(maxsize=140)
    dropped = threading.Event()

    def receive(data, frames, times, status):
        if status.input_overflow:
            dropped.set()
        try:
            chunks.put_nowait(bytes(data))
        except queue.Full:
            dropped.set()

    # Prefer the default endpoint's native 16 kHz WASAPI stream. Bluetooth hands-free
    # profiles can present a resampled MME device for the same microphone.
    default = sd.query_devices(kind="input")
    prefix = default["name"].casefold().replace("\ufffd", "’")
    native = [d for d in sd.query_devices() if d["max_input_channels"] and
              d["default_samplerate"]==16000 and d["name"].casefold().startswith(prefix)
              and sd.query_hostapis(d["hostapi"])["name"]=="Windows WASAPI"]
    device = native[0]["index"] if len(native)==1 else default["index"]
    with sd.RawInputStream(device=device,channels=1, samplerate=16000, dtype="int16", blocksize=480,
                           callback=receive):
        # Wait for actual device callbacks rather than announcing readiness on open.
        for _ in range(6):
            chunks.get(timeout=3)
        emit("ready")
        while not dropped.is_set():
            yield chunks.get(timeout=3)
    raise RuntimeError("audio overflow")


def listen(source,hint):
    vad = webrtcvad.Vad(1)
    recent = collections.deque(maxlen=10)
    frames = []
    voiced = quiet = 0
    last = ""
    for i,chunk in enumerate(source):
        samples = np.frombuffer(chunk,dtype="<i2").astype(np.float32)
        rms = np.sqrt(np.mean(samples*samples))
        if i%3 == 0:
            emit("level",level=min(50,int(rms/38)))
        speech = vad.is_speech(chunk,16000) and rms >= 33
        if not frames:
            if i >= 435:
                break
            recent.append((chunk,speech))
            if sum(v for _,v in recent) < 3:
                continue
            frames.extend(b for b,_ in recent)
        else:
            frames.append(chunk)
        if speech:
            quiet = 0
            voiced += 1
        else:
            quiet += 1
        if quiet >= 19:
            if voiced >= 6:
                text = transcribe(frames,hint)
                if text and text.strip(" .!?,").casefold() not in {"thanks for watching","thank you for watching","subscribe","you","bye"}:
                    source.close()
                    emit("final",text=text)
                    return
                emit("partial",text="")
                last=""
            frames.clear()
            recent.clear()
            quiet = voiced = 0
        if len(frames) >= 870:
            emit("error",text="That turn was too long. Split the request into shorter steps. Nothing submitted.")
            return
        if len(frames)>=42 and len(frames)%21 == 0 and quiet < 4 and voiced>=9:
            part = transcribe(frames,hint,True)
            if part and part!=last:
                emit("partial",text=part)
                last=part
    source.close()
    emit("silence",text="No clear speech detected. Check the headset connection and default input level in Windows Sound, then try again.")

if __name__=="__main__":
    emit("loaded")
    # An explicit file invocation never opens the physical input device.
    fixture = sys.argv[2] if len(sys.argv)==3 and sys.argv[1]=="--wav" else None
    for line in sys.stdin:
        req=json.loads(line)
        if req.get("op")!="listen":
            continue
        source=wav_frames(fixture) if fixture else microphone()
        if fixture:
            emit("ready")
        try:
            listen(source,str(req.get("hint",""))[:360])
        except Exception:
            emit("error",text="Local speech stopped. Check Windows microphone permissions and default input, then tap the mic again.")
        finally:
            source.close()
