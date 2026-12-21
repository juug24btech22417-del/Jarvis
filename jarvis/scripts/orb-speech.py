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
class CommandWhisper(WhisperModel):
    """Trim only right-padding. Keep the actual audio and 1.6 s of context."""
    compact = True

    def encode(self, features):
        if self.compact and features.ndim == 2 and features.shape[1] == 3000:
            occupied = np.flatnonzero(np.any(features != 0, axis=0))
            if occupied.size:
                end = max(1000, (int(occupied[-1]) + 162) // 2 * 2)
                if end < 3000:
                    return super().encode(features[:, :end].copy())
        return super().encode(features)


engine = "base.en"
model = CommandWhisper(str(ROOT / engine), device="cpu", compute_type="int8",
                     cpu_threads=4, num_workers=1, local_files_only=True)


def emit(kind, **fields):
    print(json.dumps(dict(kind=kind, **fields)), flush=True)


def transcribe(frames, hint, partial=False):
    samples = np.frombuffer(b"".join(frames), dtype="<i2").astype(np.float32) / 32768
    peak = np.max(np.abs(samples))
    samples *= min(8.0, 0.85 / max(peak, 0.001))
    def decode(compact):
        model.compact = compact
        segments, _ = model.transcribe(samples, language="en", beam_size=1 if partial else 3,
            temperature=0, condition_on_previous_text=False, without_timestamps=True,
            hotwords=hint or None, max_new_tokens=160)
        segments = list(segments)
        text = " ".join(s.text.strip() for s in segments).strip()
        score = min((s.avg_logprob for s in segments), default=-10)
        return text, score

    text, score = decode(True)
    if not partial and score < -0.72 and len(samples) < 16000 * 12:
        # A weak short utterance deserves one full-context decode.
        text, score = decode(False)
    # Reject copied vocabulary lists even on a high-confidence decode.
    if text.count(",") >= 3 and text.strip(" .") in hint:
        return "", False
    if hint and text.endswith(","):
        text = text[:-1]
    return (text if score >= -1.15 else ""), score < -0.85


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
    # Refresh the default after Bluetooth reconnects. There is only one
    # capture stream in this worker and the previous turn has closed it.
    if getattr(microphone, "last", 0) and time.monotonic()-microphone.last > 30:
        sd._terminate()
        sd._initialize()
    microphone.last = time.monotonic()
    default = sd.query_devices(kind="input")
    prefix = default["name"].casefold().replace("\ufffd", "’")
    native = [d for d in sd.query_devices() if d["max_input_channels"] and
              d["default_samplerate"]==16000 and d["name"].casefold().startswith(prefix)
              and sd.query_hostapis(d["hostapi"])["name"]=="Windows WASAPI"]
    device = native[0]["index"] if len(native)==1 else default["index"]
    with sd.RawInputStream(device=device,channels=1, samplerate=16000, dtype="int16", blocksize=480,
                           callback=receive):
        # Wait for actual device callbacks rather than announcing readiness on open.
        first = chunks.get(timeout=3)
        emit("ready")
        yield first
        while not dropped.is_set():
            yield chunks.get(timeout=3)
    raise RuntimeError("audio overflow")


def listen(source,hint):
    vad = webrtcvad.Vad(1)
    recent = collections.deque(maxlen=13)
    frames = []
    voiced = quiet = 0
    last = ""
    peak = 0
    for i,chunk in enumerate(source):
        samples = np.frombuffer(chunk,dtype="<i2").astype(np.float32)
        rms = np.sqrt(np.mean(samples*samples))
        peak = max(peak, rms)
        if i%2 == 0:
            emit("level",level=min(50,int(rms/22)))
        speech = vad.is_speech(chunk,16000) and rms >= 22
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
        # WebRTC VAD already includes speech hangover. Allow extra pauses
        # within longer sentences, and keep partial decoding off short turns.
        if quiet >= (13 if len(frames) < 95 else 19):
            if voiced >= 6:
                text, review = transcribe(frames,hint)
                if text and text.strip(" .!?,").casefold() not in {"thanks for watching","thank you for watching","subscribe","you","bye"}:
                    source.close()
                    emit("review" if review else "final",text=text)
                    return
                emit("partial",text="")
                last=""
            frames.clear()
            recent.clear()
            quiet = voiced = 0
        if len(frames) >= 870:
            emit("error",text="That turn was too long. Split the request into shorter steps. Nothing submitted.")
            return
        if len(frames)>=90 and len(frames)%45 == 0 and quiet < 3 and voiced>=9:
            part, _ = transcribe(frames,hint,True)
            if part and part!=last:
                emit("partial",text=part)
                last=part
    source.close()
    emit("silence",text=("No input signal. In Windows Sound, select your headset microphone and check mute."
                         if peak < 22 else "I heard sound but couldn't make out the words. Check the input level in Windows Sound and try again."))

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
            listen(source,str(req.get("hint",""))[:440])
        except Exception:
            emit("error",text="Local speech stopped. Check Windows microphone permissions and default input, then tap the mic again.")
        finally:
            source.close()
