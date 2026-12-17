import fs from "fs/promises";
import path from "path";

async function loadEnv() {
  for (const file of [".env.local", ".env"]) {
    try {
      const raw = await fs.readFile(path.join(process.cwd(), file), "utf8");
      for (const line of raw.split(/\r?\n/)) {
        const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
        if (!m) continue;
        if (!process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
      }
    } catch {}
  }
}

async function main() {
  await loadEnv();
  const key = process.env.OPENROUTER_API_KEY;
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mP8z8BQz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC";
  for (const model of [
    "nvidia/nemotron-3.5-super-vl:free",
    "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free",
    "google/gemma-4-26b-a4b-it:free",
    "google/gemma-4-31b-it:free",
  ]) {
    const t0 = performance.now();
    try {
      const r = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        body: JSON.stringify({
          model,
          max_tokens: 120,
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: "What color is this image? Reply in 3 words." },
                { type: "image_url", image_url: { url: `data:image/png;base64,${png}` } },
              ],
            },
          ],
        }),
        signal: AbortSignal.timeout(15_000),
      });
      const txt = await r.text();
      console.log(model, r.status, `${(performance.now() - t0).toFixed(0)}ms`, txt.slice(0, 180));
    } catch (e: any) {
      console.log(model, "ERR", `${(performance.now() - t0).toFixed(0)}ms`, e?.message);
    }
  }
}

main();
