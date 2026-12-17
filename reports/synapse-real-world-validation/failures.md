# Failures, Partial Successes & External Blockers

## 1. Critical Production Observation: Long-Running `next dev` Memory Bloat
- **Symptom**: `GET http://localhost:3000/api/synapse` timed out after `15,000 ms` against the pre-existing `next dev` process (`PID 2108`).
- **Measured Cause**: `PID 2108` had grown to **`3,753,648,128` bytes (~3.50 GB RAM)** on a `15.70 GB` laptop with only `0.71 GB` free system RAM, causing Next.js compilation/request handling to stall.
- **Reproduction**: Run `Get-Process node | Select-Object Id, WorkingSet64` and `curl.exe http://localhost:3000/api/synapse` when `next dev` has been idle/recompiling across many sessions.

## 2. Partial Successes
### `I27` — Multi-Category Free Model Benchmark (`PARTIAL`)
- `groq: openai/gpt-oss-120b` returned valid JSON (`HTTP 200`, `798.6 ms`) on the `intent` prompt, **but `accurate=false`** (did not match expected `"code"` mode). `qwen/qwen3.8-27b` passed 3/3 (`intent` `200.4 ms`, `tool_select` `155.8 ms`, `coding` `300.1 ms`).
- **Reproduction**: `cd jarvis && npx tsx scripts/real-world-validation.ts` (see `model-performance.csv`).

### `F20` — Act-While-Listening & Full-Duplex Barge-In (`PARTIAL`)
- Backend `handlePartialTranscript`, `handleBargeIn`, and `CommandBar.tsx` `interimTranscript` hooks are wired and verified (`1.2 ms`), **but** browser `SpeechRecognition` lacks hardware WebRTC acoustic echo cancellation (AEC) and local `openWakeWord` / `Sherpa-ONNX` models are not installed.

### `L34` — Extended Stability Test (`PASS` for 15-cycle controlled run; full 30–60 min run not executed)
- Ran 15 mixed cycles (`80 MB -> 79 MB`, `-1 MB` delta, 0 crashes/leaks). A continuous 30–60 minute soak test was not executed within this session's time window.

## 3. External Blockers (`BLOCKED`)
1. **Google AI Studio (`GEMINI_API_KEY`) — `HTTP 401`**: *"The bound service account is deleted or disabled. The service account bound to the API key must be active."*
2. **NVIDIA NIM (`NVIDIA_API_KEY`) — `HTTP 403`**: *"Authorization failed"*.
3. **`F19` — Real Human Microphone Speech (`BLOCKED`)**: Automated headless execution cannot supply real human microphone audio; requires manual validation in the Electron Orb UI.
4. **`K31` — Physical Android Phone Handoff (`BLOCKED`)**: `adb devices -l` returned 0 connected devices.
5. **Cold `launchApp` (`Get-StartApps`) Latency (`A4`)**: Launching Calculator via `Get-StartApps` took `8,684.43 ms` due to PowerShell Start Menu enumeration overhead.
