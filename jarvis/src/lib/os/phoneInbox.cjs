// Permanent copies are deliberately separate from the expiring handoff cache.
const fs = require("node:fs/promises");
const { constants } = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const desktop = path.join(process.env.JARVIS_LIBRARY_ROOT || os.homedir(), "Desktop");
const inbox = path.join(desktop, "Jarvis files");

function safeName(value) {
  const name = path.win32.basename(String(value || ""))
    .replace(/[\\/:*?"<>|\x00-\x1f\u202a-\u202e\u2066-\u2069]/g, "_")
    .replace(/^[. ]+|[. ]+$/g, "") || "Jarvis file";
  const ext = path.extname(name).slice(0, 32);
  let stem = path.parse(name).name.slice(0, 148).replace(/[. ]+$/, "");
  if (/^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:[. ]|$)/i.test(stem) ||
      /^(desktop\.ini|thumbs\.db|autorun\.inf)$/i.test(name)) stem = "_" + stem;
  return {stem, ext};
}

async function directory() {
  await fs.mkdir(inbox, {recursive:true});
  const stat = await fs.lstat(inbox);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Invalid inbox");
  return inbox;
}

async function save(fields,beforePublish) {
  // Publish only after writing all bytes. link() cannot replace an existing
  // entry, even if two phones finish uploading the same name simultaneously.
  const stage = path.join(os.tmpdir(), "jarvis-incoming-" + randomUUID() + ".part");
  let staged = false;
  try {
    await directory();
    let name = fields.title;
    if (fields.file) {
      await fs.copyFile(fields.file, stage, constants.COPYFILE_EXCL);
    } else {
      const labels = {note:"Note", link:"Link", chat:"Conversation", clip:"Clipboard", task:"Task", job:"Mission"};
      const stamp = new Date().toISOString().slice(0,19).replace(/[T:]/g,"-");
      name = labels[fields.kind] + " " + stamp + ".txt";
      const text = fields.kind === "chat" ? fields.messages.map(m =>
        (m.role === "user" ? "You" : "Jarvis") + "\r\n" + m.content).join("\r\n\r\n")
        : ["task","job"].includes(fields.kind) ? fields.title + "\r\n\r\n" + fields.text : fields.text;
      await fs.writeFile(stage, text, {flag:"wx"});
    }
    staged = true;
    const {stem, ext} = safeName(name);
    await beforePublish?.();
    await directory();
    for (let i=0; i<10000; i++) {
      const savedAs = stem + (i ? " (" + i + ")" : "") + ext;
      try {
        const dest=path.join(inbox,savedAs);
        try { await fs.link(stage,dest); }
        catch(e){if(e.code!=="EXDEV")throw e;await fs.copyFile(stage,dest,constants.COPYFILE_EXCL)}
        return savedAs;
      } catch (err) {
        if (err.code !== "EEXIST") throw err;
      }
    }
    throw new Error("No unused name");
  } catch {
    throw new Error("Couldn’t save to Desktop → Jarvis files. Check free space and folder permissions on your laptop, then resend.");
  } finally {
    if (staged) await fs.unlink(stage).catch(()=>{});
  }
}

function open(item){
  if(process.env.JARVIS_NO_HANDOFF_WINDOW||process.platform!=="win32")return;
  const link=item.kind==="link" && /^https?:\/\//i.test(item.text);
  if(!link&&!/\.(?:pdf|png|jpe?g|gif|webp|heic|bmp|mp[34]|mov|mkv|webm|wav|m4a|txt|docx|xlsx|pptx)$/i.test(item.savedAs))return;
  const target=link?item.text:path.join(inbox,item.savedAs);
  const koffi=require("koffi");
  const shell=koffi.load("shell32.dll");
  const launch=shell.func("intptr_t __stdcall ShellExecuteW(void*, str16, str16, str16, str16, int)");
  if(Number(launch(null,"open",target,null,null,1))<=32)throw Error("Choose an app in Windows to open this file.");
}
module.exports = {save, directory,open};
