import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { readFile, writeFile, rename, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";

// Use a Google Desktop OAuth client. The browser returns to a local random port.
export async function authorize(provider) {
  const spotify = provider === "Spotify";
  const prefix = spotify ? "SPOTIFY" : "GOOGLE";
  const key = prefix + "_REFRESH_TOKEN";
  const file = fileURLToPath(new URL("../.env.local", import.meta.url));
  process.loadEnvFile(file);
  const client_id = process.env[prefix + "_CLIENT_ID"];
  const client_secret = process.env[prefix + "_CLIENT_SECRET"];
  if (!client_id || !client_secret) throw Error(`Set ${prefix}_CLIENT_ID and ${prefix}_CLIENT_SECRET in jarvis/.env.local first.`);
  const state = randomBytes(24).toString("hex");
  const verifier = randomBytes(48).toString("base64url");
  const server = createServer();
  server.listen(spotify ? 3000 : 0, "127.0.0.1");
  await once(server, "listening");
  const callbackPath = spotify ? "/api/spotify/callback" : "/";
  const redirect_uri = `http://127.0.0.1:${server.address().port}${callbackPath}`;
  const auth = new URL(spotify ? "https://accounts.spotify.com/authorize" : "https://accounts.google.com/o/oauth2/v2/auth");
  auth.search = new URLSearchParams({
    client_id, redirect_uri, state, response_type: "code", ...(spotify ? {} : { access_type: "offline", prompt: "consent" }),
    scope: spotify ? "user-read-playback-state user-modify-playback-state user-read-currently-playing streaming user-library-read playlist-read-private playlist-read-collaborative" : "https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/gmail.readonly",
    code_challenge_method: "S256", code_challenge: createHash("sha256").update(verifier).digest("base64url")
  });
  let timer;
  try {
    const code = await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(Error("Sign-in timed out. Run setup again.")), 300000);
      server.on("request", (req, res) => {
        const url = new URL(req.url, redirect_uri);
        if (url.pathname !== callbackPath || url.searchParams.get("state") !== state) {
          res.writeHead(400).end("Invalid callback.");
          return;
        }
        res.setHeader("Cache-Control", "no-store");
        res.end("Return to the JARVIS setup terminal.");
        const result = url.searchParams.get("code");
        if (result) resolve(result);
        else reject(Error("Authorization was declined."));
      });
      console.log("Open this URL on this computer and sign in to your account:\n" + auth);
    });
    const response = await fetch(spotify ? "https://accounts.spotify.com/api/token" : "https://oauth2.googleapis.com/token", {
      method: "POST", signal: AbortSignal.timeout(30000),
      headers: spotify ? { Authorization: "Basic " + Buffer.from(client_id + ":" + client_secret).toString("base64") } : {},
      body: new URLSearchParams({ client_id, ...(spotify ? {} : { client_secret }), redirect_uri, code, code_verifier: verifier, grant_type: "authorization_code" })
    });
    const token = (await response.json()).refresh_token;
    if (!response.ok || typeof token !== "string" || !/^[\w./~-]+$/.test(token)) throw Error("The provider did not return a refresh token. Check the client and consent configuration.");
    const contents = await readFile(file, "utf8");
    const entry = key + "=" + token;
    const line = new RegExp("^" + key + "=.*$", "m");
    const updated = line.test(contents) ? contents.replace(line, () => entry) : contents.trimEnd() + "\n" + entry + "\n";
    const temp = file + "." + randomBytes(8).toString("hex") + ".tmp";
    try {
      await writeFile(temp, updated, { flag: "wx", mode: 0o600 });
      await rename(temp, file);
    } finally {
      await rm(temp, { force: true });
    }
    console.log(provider + " credentials saved. Restart JARVIS to use them.");
  } finally {
    clearTimeout(timer);
    server.close();
    server.closeAllConnections();
  }
}
