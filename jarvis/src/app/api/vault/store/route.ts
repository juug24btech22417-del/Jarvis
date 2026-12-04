import { randomBytes } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db/queries";
import { decrypt, decryptWithKey, encrypt, encryptWithKey, generateMasterKey } from "@/lib/security/encryption";

const cookie = "jarvis_vault";
const ttl = 15 * 60;
const sessions = new Map<string, { key: string; until: number }>();
function reply(body: object, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}
function openSession(req: NextRequest, key: string) {
  sessions.delete(req.cookies.get(cookie)?.value || "");
  const token = randomBytes(32).toString("hex");
  sessions.set(token, { key, until: Date.now() + ttl * 1000 });
  const expiry = setTimeout(() => sessions.delete(token), ttl * 1000);
  expiry.unref();
  const res = reply({ success: true });
  res.cookies.set(cookie, token, { httpOnly: true, sameSite: "strict", secure: req.nextUrl.protocol === "https:", path: "/api/vault", maxAge: ttl });
  return res;
}
function session(req: NextRequest) {
  const value = sessions.get(req.cookies.get(cookie)?.value || "");
  return value && value.until > Date.now() ? value : null;
}
export async function GET(req: NextRequest) {
  const config = await prisma.vaultConfig.findUnique({ where: { id: 1 } });
  return reply({ success: true, initialized: !!config, unlocked: !!session(req) });
}
export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { action, password } = body;
    if (action === "lock") {
      sessions.delete(req.cookies.get(cookie)?.value || "");
      const res = reply({ success: true });
      res.cookies.set(cookie, "", { path: "/api/vault", maxAge: 0 });
      return res;
    }
    if (action === "initialize" || action === "unlock") {
      if (typeof password !== "string" || !password || password.length > 1024)
        return reply({ success: false, error: "Enter your vault password" }, 400);
      if (action === "initialize") {
        if (password.length < 8) return reply({ success: false, error: "Use at least eight characters" }, 400);
        const key = await generateMasterKey();
        const wrappedKey = JSON.stringify(await encrypt(key, password));
        try {
          await prisma.vaultConfig.create({ data: { id: 1, wrappedKey } });
        } catch (err) {
          if ((err as {code?: string}).code === "P2002") return reply({ success: false, error: "Vault already exists" }, 409);
          throw err;
        }
        return openSession(req, key);
      }
      const config = await prisma.vaultConfig.findUnique({ where: { id: 1 } });
      if (!config) return reply({ success: false, error: "Create a vault first" }, 409);
      const { encrypted, salt, iv } = JSON.parse(config.wrappedKey);
      let key: string;
      try { key = await decrypt(encrypted, password, salt, iv); }
      catch { return reply({ success: false, error: "Could not unlock vault" }, 401); }
      return openSession(req, key);
    }
    const unlocked = session(req);
    if (!unlocked) return reply({ success: false, error: "Unlock the vault" }, 401);
    if (action === "store" || !action) {
      const { content, type = "message", tags = [], metadata = {} } = body;
      if (typeof content !== "string" || !content.trim() || typeof type !== "string" ||
          !Array.isArray(tags) || !tags.every(tag => typeof tag === "string"))
        return reply({ success: false, error: "Invalid vault item" }, 400);
      const box = await encryptWithKey(JSON.stringify({ content, type, tags, metadata }), unlocked.key);
      const item = await prisma.vaultRecord.create({ data: { ciphertext: box.encrypted, iv: box.iv } });
      return reply({ success: true, item: { id: item.id, createdAt: item.createdAt.getTime(), type, tags } });
    }
    if (action === "list" || action === "search") {
      const query = String(body.query || "").toLowerCase();
      const records = await prisma.vaultRecord.findMany({ orderBy: { createdAt: "desc" } });
      const items = [];
      for (const row of records) {
        const item = JSON.parse(await decryptWithKey(row.ciphertext, unlocked.key, row.iv));
        if (action === "list" || item.content.toLowerCase().includes(query) || item.tags.some((t: string) => t.toLowerCase().includes(query)))
          items.push({ id: row.id, type: item.type, preview: item.content.slice(0, 100), tags: item.tags, createdAt: row.createdAt.getTime() });
      }
      return reply({ success: true, items });
    }
    return reply({ success: false, error: "Unknown action" }, 400);
  } catch {
    return reply({ success: false, error: "Vault operation failed" }, 500);
  }
}
