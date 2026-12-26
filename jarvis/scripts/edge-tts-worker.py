"""Persistent zero-cost edge-tts worker for JARVIS Relay.
Reads one JSON request per line on stdin, writes one JSON response per line on stdout.
Includes startup prewarm + keepalive support to minimize cold-start latency.
"""
import asyncio
import base64
import json
import sys
import edge_tts


async def synthesize(req):
    req_id = req.get("id")
    if req.get("kind") == "ping":
        return {"id": req_id, "ok": True, "pong": True}
    text = str(req.get("text") or "").strip()
    voice = str(req.get("voice") or "en-GB-RyanNeural")
    rate = str(req.get("rate") or "+0%")
    if not text:
        return {"id": req_id, "ok": False, "error": "empty"}
    try:
        comm = edge_tts.Communicate(text, voice, rate=rate)
        chunks = []
        async for chunk in comm.stream():
            if chunk.get("type") == "audio":
                chunks.append(chunk["data"])
        audio = b"".join(chunks)
        if not audio:
            return {"id": req_id, "ok": False, "error": "no_audio"}
        return {
            "id": req_id,
            "ok": True,
            "audio": base64.b64encode(audio).decode("ascii"),
            "bytes": len(audio),
        }
    except Exception as exc:
        return {"id": req_id, "ok": False, "error": str(exc)[:160]}


async def prewarm():
    # Establish DNS + TLS connection once on boot so the first real call is fast.
    try:
        comm = edge_tts.Communicate("Ready.", "en-GB-RyanNeural")
        async for chunk in comm.stream():
            if chunk.get("type") == "audio":
                break
    except Exception:
        pass


async def main():
    asyncio.create_task(prewarm())
    loop = asyncio.get_running_loop()
    while True:
        line = await loop.run_in_executor(None, sys.stdin.readline)
        if not line:
            break
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except Exception:
            continue
        resp = await synthesize(req)
        sys.stdout.write(json.dumps(resp) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    asyncio.run(main())
