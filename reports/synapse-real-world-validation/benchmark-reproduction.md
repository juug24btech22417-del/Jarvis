# Benchmark & Validation Reproduction Guide

## 1. Environment
- **Repo Root**: `C:\Users\dhruv\Desktop\Jarvis` (run commands from `jarvis/`)
- **Commit Hash**: `8785f3d0324f1a90f57e00623100e18bbf4d130d` (plus local Synapse working-tree changes)
- **OS / Runtime**: Windows 11 (`win32 10.0.26300 x64`), Node `v24.16.0`
- **Hardware**: `13th Gen Intel(R) Core(TM) i7-13620H` (16 cores), `15.70 GB` RAM

## 2. Exact Commands to Reproduce
```powershell
cd C:\Users\dhruv\Desktop\Jarvis\jarvis

# 1. Typecheck
npx tsc --noEmit

# 2. Core Synapse & Offline Verification Suites
npx tsx tests/synapsePhase1.test.ts
npx tsx tests/synapseSuite.test.ts
npx tsx tests/synapseFull.test.ts
npx tsx tests/computerOffline.test.ts

# 3. Real-World Validation Suite (writes JSON & CSVs to ../reports/synapse-real-world-validation/)
npx tsx scripts/real-world-validation.ts

# 4. Multi-Category Free Model & Fluid Intelligence Benchmark
npx tsx scripts/bench-fluid.ts

# 5. Live Streaming, Outbound Request Count, Warm MTA OCR & Bandit Benchmark
npx tsx scripts/bench-live-completion.ts
```

## 3. Manual Validation Procedures (for `BLOCKED` Tests)
- **`F19` (Human Microphone Voice & Barge-In)**:
  1. Restart `npm run dev -- -p 3000` and `npm run orb` in an interactive desktop terminal.
  2. Click the Orb mic icon, speak *"Open Notepad... actually, open Calculator"*, and verify `CommandBar.tsx` posts `partial_transcript` and switches cleanly.
  3. While Jarvis speaks via TTS, say *"Stop"* and verify TTS cancels immediately.
- **`K31` (Phone Handoff / ARTEMIS)**:
  1. Connect an Android phone with USB debugging enabled and verify `adb devices -l` lists it as `device`.
  2. Copy a test URL and ask Jarvis *"Send this to my phone"*, then verify delivery.
