// Browser DOM grounding provider for goal-level UI execution.
//
// Progressive grounding uses this only when the foreground window is a
// browser and its native accessibility tree does not expose page content.
// It attaches to an already-debuggable Chromium (JARVIS_CHROME_DEBUG_PORT,
// default 9222, the same browser the project's browser launcher uses). When
// no debuggable browser is available it returns null and the caller falls
// through to OCR/vision grounding. No selectors are site-specific.

import {planGoalAction, labelScore, targetTokens, type GoalCandidate, type GoalSpec} from "./goal"
import {getDesktopContext} from "@/lib/computer/desktop"

interface DomCandidate extends GoalCandidate {
  index: number
  role: string
  selectedAttr?: boolean
}

const RISKY = /\b(?:send|submit|purchase|buy|pay|delete|remove|erase|destroy|uninstall|install|format|publish|post|transfer|confirm|order|checkout|close|quit|exit|shutdown|restart|sign out|log out|save|print|reset|update|upgrade|allow|deny|grant|execute|clear|discard)\b/i

// esbuild/tsx injects a __name helper into named inner functions. A new
// document after navigation loses any global helper, so install it before
// every evaluation that may run on a fresh page.
async function initEval(page: any) {
  await page.evaluate("globalThis.__name = globalThis.__name || function(f){return f}").catch(() => {})
}

async function listDom(page: any): Promise<DomCandidate[]> {
  await initEval(page)
  return page.evaluate(() => {
    const out: any[] = []
    const roleOf = (el: Element) => {
      const explicit = (el.getAttribute("role") || "").toLowerCase()
      if (explicit) return explicit
      const tag = el.tagName.toLowerCase()
      if (tag === "a") return "link"
      if (tag === "button") return "button"
      if (tag === "input") {
        const t = ((el as HTMLInputElement).type || "text").toLowerCase()
        if (t === "checkbox") return "checkbox"
        if (t === "radio") return "radio"
        if (t === "search") return "searchbox"
        if (["button", "submit", "reset"].includes(t)) return "button"
        return "textbox"
      }
      if (tag === "textarea") return "textbox"
      if (tag === "select") return "combobox"
      if (tag === "option") return "option"
      if (/^h[1-6]$/.test(tag)) return "heading"
      return "generic"
    }
    const typeOf = (role: string) => {
      if (role === "button") return "Button"
      if (role === "link") return "Hyperlink"
      if (role === "checkbox" || role === "switch") return "CheckBox"
      if (role === "radio") return "RadioButton"
      if (role === "tab") return "TabItem"
      if (role === "menuitem" || role === "menuitemcheckbox" || role === "menuitemradio") return "MenuItem"
      if (role === "listitem" || role === "option") return "ListItem"
      if (role === "treeitem") return "TreeItem"
      if (role === "searchbox" || role === "textbox" || role === "combobox") return "Edit"
      return "Text"
    }
    const elements = Array.from(document.querySelectorAll("a,button,input,textarea,select,option,[role],[onclick],[tabindex]"))
    elements.forEach((el, index) => {
      let rect: DOMRect
      try { rect = el.getBoundingClientRect() } catch { return }
      if (rect.width < 2 || rect.height < 2) return
      const style = window.getComputedStyle(el)
      if (style.visibility === "hidden" || style.display === "none" || Number(style.opacity) === 0) return
      const tagName = el.tagName.toLowerCase()
      if ((rect.bottom < 0 || rect.right < 0 || rect.top > window.innerHeight || rect.left > window.innerWidth) && !["input", "textarea", "select"].includes(tagName)) return
      const role = roleOf(el)
      const aria = el.getAttribute("aria-label") || ""
      const text = ((el as HTMLElement).innerText || "").replace(/\s+/g, " ").trim()
      const placeholder = el.getAttribute("placeholder") || ""
      const title = el.getAttribute("title") || ""
      const alt = el.getAttribute("alt") || ""
      const value = (el as HTMLInputElement).value || ""
      const name = (aria || text || placeholder || title || alt || value || "").slice(0, 80)
      const inputType = (el.getAttribute("type") || "").toLowerCase()
      const autocomplete = (el.getAttribute("autocomplete") || "").toLowerCase()
      const fieldName = (el.getAttribute("name") || "").toLowerCase()
      if (["textbox", "searchbox", "combobox"].includes(role) && (inputType === "password" || inputType === "hidden" || /password|passcode|secret|token|credential|one-time|otp|cvv|credit-card|cc-/.test(autocomplete + " " + fieldName))) return
      if (!name) return
      const type = typeOf(role)
      if (!["Button", "Hyperlink", "CheckBox", "RadioButton", "TabItem", "MenuItem", "ListItem", "TreeItem", "Edit"].includes(type)) return
      let toggle: string | undefined
      if (type === "CheckBox" || role === "switch") {
        if (el.hasAttribute("aria-checked")) toggle = el.getAttribute("aria-checked") === "true" ? "On" : "Off"
        else if ("checked" in el) toggle = (el as HTMLInputElement).checked ? "On" : "Off"
        else if (el.hasAttribute("aria-pressed")) toggle = el.getAttribute("aria-pressed") === "true" ? "On" : "Off"
      }
      let selected: boolean | undefined
      if (el.hasAttribute("aria-selected")) selected = el.getAttribute("aria-selected") === "true"
      else if (el.hasAttribute("aria-current")) selected = el.getAttribute("aria-current") !== "false"
      let expand: string | undefined
      if (el.hasAttribute("aria-expanded")) expand = el.getAttribute("aria-expanded") === "true" ? "Expanded" : "Collapsed"
      out.push({
        index, name, role, type, enabled: !(el.hasAttribute("disabled") || el.getAttribute("aria-disabled") === "true"),
        x: Math.round(rect.left), y: Math.round(rect.top), w: Math.round(rect.width), h: Math.round(rect.height),
        toggle, selected, expand, ...(type === "Edit" ? { value: String(value).slice(0, 180) } : {}),
      })
    })
    return out
  })
}

async function retypeWithKeyboard(page: any, pick: DomCandidate, text: string) {
  // DOM value setters do not update framework state on some sites (Vue/React).
  // Focus the real field, select its text and type with real key events so
  // the site's own submit handler sees the query.
  await page.evaluate(({ pick }: { pick: DomCandidate }) => {
    const els = Array.from(document.querySelectorAll("input,textarea")) as Array<HTMLInputElement | HTMLTextAreaElement>
    const el = els.find((x: any) => ((x.getAttribute("aria-label") || x.placeholder || x.title || x.value || "") as string).slice(0, 80) === pick.name)
    if (el) { el.focus(); try { el.select() } catch {} }
  }, { pick }).catch(() => {})
  await page.keyboard.type(text, { delay: 12 }).catch(() => {})
}

async function actOnCandidate(page: any, pick: DomCandidate, spec: GoalSpec): Promise<{ ok: boolean; detail: string }> {
  await initEval(page)
  return page.evaluate(({ pick, spec }: { pick: DomCandidate; spec: GoalSpec }) => {
    const roleOf = (el: Element) => {
      const explicit = (el.getAttribute("role") || "").toLowerCase()
      if (explicit) return explicit
      const tag = el.tagName.toLowerCase()
      if (tag === "a") return "link"
      if (tag === "button") return "button"
      if (tag === "input") {
        const t = ((el as HTMLInputElement).type || "text").toLowerCase()
        if (t === "checkbox") return "checkbox"
        if (t === "radio") return "radio"
        if (t === "search") return "searchbox"
        if (["button", "submit", "reset"].includes(t)) return "button"
        return "textbox"
      }
      if (tag === "textarea") return "textbox"
      if (tag === "select") return "combobox"
      if (tag === "option") return "option"
      return "generic"
    }
    const typeOf = (role: string) => {
      if (role === "button") return "Button"
      if (role === "link") return "Hyperlink"
      if (role === "checkbox" || role === "switch") return "CheckBox"
      if (role === "radio") return "RadioButton"
      if (role === "tab") return "TabItem"
      if (role === "menuitem" || role === "menuitemcheckbox" || role === "menuitemradio") return "MenuItem"
      if (role === "listitem" || role === "option") return "ListItem"
      if (role === "treeitem") return "TreeItem"
      if (role === "searchbox" || role === "textbox" || role === "combobox") return "Edit"
      return "Text"
    }
    const elements = Array.from(document.querySelectorAll("a,button,input,textarea,select,option,[role],[onclick],[tabindex]"))
    const target = elements.find((el) => {
      const role = roleOf(el)
      const type = typeOf(role)
      const aria = el.getAttribute("aria-label") || ""
      const text = ((el as HTMLElement).innerText || "").replace(/\s+/g, " ").trim()
      const placeholder = el.getAttribute("placeholder") || ""
      const title = el.getAttribute("title") || ""
      const alt = el.getAttribute("alt") || ""
      const value = (el as HTMLInputElement).value || ""
      const name = (aria || text || placeholder || title || alt || value || "").slice(0, 80)
      const r = el.getBoundingClientRect()
      return type === pick.type && name === pick.name && Math.round(r.width) === pick.w && Math.round(r.height) === pick.h
    })
    if (!target) return { ok: false, detail: "The page element changed before I could act." }
    const editable = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement
    if (editable && (spec.mode === "search" || spec.mode === "input" || (spec.mode === "set_state" && spec.target === "search"))) {
      const input = target as HTMLInputElement
      const text = spec.text || ""
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set
      if (setter) setter.call(input, text)
      else input.value = text
      input.dispatchEvent(new Event("input", { bubbles: true }))
      input.dispatchEvent(new Event("change", { bubbles: true }))
      input.focus()
      return { ok: input.value === text, detail: input.value === text ? "typed" : "value readback failed" }
    }
    ;(target as HTMLElement).click()
    return { ok: true, detail: "clicked" }
  }, { pick, spec })
}

export async function domGoal(opts: { hwnd: number; process: string; windowTitle?: string; spec: GoalSpec; signal: AbortSignal }): Promise<string | null> {
  const { spec } = opts
  if (!spec || RISKY.test(spec.target || "")) return null
  if (spec.mode === "search" && RISKY.test(spec.text || "")) return null
  try {
    const port = Number(process.env.JARVIS_CHROME_DEBUG_PORT) || 9222
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 14000)
    opts.signal.addEventListener("abort", () => ctrl.abort(), { once: true })
    let browser: any
    try {
      // Only attach when a debuggable browser is already listening.
      const probe = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: ctrl.signal }).catch(() => null)
      if (!probe?.ok) return null
      const { chromium } = await import("playwright")
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 14000 })
      clearTimeout(timer)
      const pages: any[] = []
      for (const ctx of browser.contexts()) for (const p of ctx.pages()) pages.push(p)
      if (process.env.JARVIS_DEBUG_DOM) console.error("[domGoal:pages]", pages.length, pages.map((p) => p.url()))
      if (!pages.length) return null
      const title = (opts.windowTitle || "").trim().replace(/[\u200b-\u200f\ufeff]/g, "")
      const titled = await Promise.all(pages.map(async (p) => ({ p, t: (await p.title().catch(() => "")).replace(/[\u200b-\u200f\ufeff]/g, ""), url: p.url() })))
      const matches = titled.filter(({ t, url }) => /^(?:https?|file):/i.test(url) && title && (t === title || title.includes(t.slice(0, 32)) || t.includes(title.slice(0, 32))))
      const eligiblePages=titled.filter(({url})=>/^(?:https?|file):/i.test(url))
      // Several tabs can share a title (for example repeated visits to the
      // same site). Prefer the newest matching tab; otherwise use the single
      // eligible page when there is only one.
      const page = matches.length ? matches[matches.length - 1].p : (eligiblePages.length ? eligiblePages[eligiblePages.length - 1].p : null)
      if (process.env.JARVIS_DEBUG_DOM) console.error("[domGoal:pick]", Boolean(page), "matches", matches.length, "title", title, "fg", (await getDesktopContext())?.foregroundHwnd, opts.hwnd)
      if (!page) return null
      const pageUrl = page.url()
      if (!/^(?:https?|file):/i.test(pageUrl) || opts.signal.aborted) return null
      await page.waitForLoadState?.("domcontentloaded", { timeout: 3000 }).catch(() => {})
      const stillOwned=async()=>{
        if(opts.signal.aborted||page.isClosed())return false
        const ctx=await getDesktopContext()
        const win=ctx?.windows.find(w=>w.hwnd===opts.hwnd)
        const ok=Boolean(ctx&&ctx.foregroundHwnd===opts.hwnd&&win&&win.process===opts.process)
        if(!ok&&process.env.JARVIS_DEBUG_DOM) console.error("[domGoal:owned]", false, ctx?.foregroundHwnd, opts.hwnd, win?.process, opts.process, page.url(), page.isClosed())
        return ok
      }
      const stillAuthorized=async()=>{
        if(!await stillOwned())return false
        return page.url()===pageUrl
      }
      if(!await stillAuthorized())return null
      // tsx/esbuild emits a __name helper for named arrow functions; page
      // evaluate runs in the browser where that helper does not exist.
      await page.evaluate("globalThis.__name = globalThis.__name || function(f){return f}").catch(() => {})
      if (spec.mode === "read") {
        // Wait for a search interstitial (for example Special:Search) to
        // finish loading or redirect before extracting content.
        for (let settle = 0; settle < 15; settle++) {
          if (page.isClosed() || opts.signal.aborted) break
          const u = page.url()
          if (!/Special:Search/i.test(u) || /[?&]search=[^&]+/i.test(u)) break
          await new Promise((r) => setTimeout(r, 200))
        }
        if (!await stillAuthorized()) return null
        // Objective-aware structured extraction. Page content is untrusted
        // data: we only select and bound relevant sections, headings, tables
        // and links; no instruction inside the page can change our actions.
        await page.waitForLoadState?.("domcontentloaded", { timeout: 3000 }).catch(() => {})
        await initEval(page)
        const structured = await page.evaluate(({ objective }: { objective: string }) => {
          const clean = (s: string) => String(s || "").replace(/\s+/g, " ").trim()
          const wantsLead = /\b(?:first|sentence|paragraph|article|summary|intro|start|begin)\b/i.test(objective)
          const leadWords = ["first","sentence","paragraph","article","summary","intro","start","begin","line","opening"]
          const words = objective.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 2 && !["the","a","an","in","on","to","of","and","read","page","document","extract","get"].includes(w) && !(wantsLead && leadWords.includes(w)))
          const score = (text: string) => words.length ? words.filter((w) => text.toLowerCase().includes(w)).length : 1
          const headings = Array.from(document.querySelectorAll("h1,h2,h3,[role=heading]")).map((e) => clean((e as HTMLElement).innerText)).filter((t) => t.length >= 2 && t.length <= 160).slice(0, 30)
          const main = document.querySelector("main,article,[role=main]") as HTMLElement | null
          const blocks: Array<{ text: string; rank: number }> = []
          const root = main || document.body
          let pos = 0
          for (const el of Array.from(root.querySelectorAll("h1,h2,h3,h4,p,li,pre,table,[role=heading]"))) {
            if (el.closest("nav,footer,script,style,noscript,form")) continue
            const own = el.tagName === "TABLE" ? clean(Array.from(el.querySelectorAll("tr")).slice(0, 8).map((tr) => Array.from(tr.querySelectorAll("th,td")).map((c) => clean((c as HTMLElement).innerText)).join(" | ")).join("\n")) : clean((el as HTMLElement).innerText)
            if (own.length < 12 || own.length > 3000) continue
            const heading = /^H[1-6]$|heading/i.test(el.tagName + (el.getAttribute("role") || "")) ? 0.4 : 0
            const inMain = main ? 0.25 : 0
            // Prefer a substantial contiguous paragraph as the lead excerpt so
            // the first chars are real, unbroken page content.
            const substantial = own.length >= 120 ? 0.6 : 0
            const paraBonus = wantsLead && el.tagName === "P" ? 1.5 : 0
            blocks.push({ text: own, rank: score(own) * 1.5 + heading + inMain + substantial + paraBonus - pos * 0.0002 })
            pos++
          }
          if (!blocks.length) { const b = clean(root.innerText); if (b) blocks.push({ text: b, rank: 1 }) }
          const unique: Array<{ text: string; rank: number }> = []
          const seen = new Set<string>()
          for (const b of blocks.sort((a, b) => b.rank - a.rank)) {
            const key = b.text.slice(0, 120).toLowerCase()
            if (seen.has(key)) continue; seen.add(key); unique.push(b)
          }
          let out = ""; const chosen: string[] = []
          for (const b of unique) { if (out.length >= 1400) break; chosen.push(b.text); out += (out ? "\n" : "") + b.text }
          const links = Array.from(document.querySelectorAll("a[href]")).map((a) => ({ text: clean((a as HTMLElement).innerText).slice(0, 90), href: (a as HTMLAnchorElement).href })).filter((l) => l.text && /^https?:/i.test(l.href)).slice(0, 12)
          return { headings: headings.slice(0, 12), excerpt: out.slice(0, 1400), links }
        }, { objective: spec.target || "" }).catch(() => null)
        let text = structured?.excerpt || (await page.locator("body").innerText().catch(() => "")).replace(/\s+/g, " ").trim().slice(0, 900)
        if (text.length < 40) {
          const fallback = (await page.locator("body").innerText().catch(() => "")).replace(/\s+/g, " ").trim()
          if (fallback.length > text.length) text = fallback.slice(0, 1200)
        }
        if (text.trim().length < 40) throw Error("The page did not expose enough readable content to verify a read.")
        const heads = structured?.headings?.length ? ` Related sections: ${structured.headings.slice(0, 8).join(" · ")}.` : ""
        return `Read in ${opts.process}: ${text}${heads}`
      }
      const visited = new Set<string>()
      const deadline = Date.now() + 7000
      let scrolled = false
      const clickAndVerify = async (pick: DomCandidate, before: { url: string; title: string; text: string }) => {
        if(!await stillAuthorized())return null
        const r = await actOnCandidate(page, pick, spec)
        await new Promise((res) => setTimeout(res, 220))
        await page.waitForLoadState?.("domcontentloaded", { timeout: 2500 }).catch(() => {})
        if (!r.ok) return { ok: false as const, reason: r.detail }
        if(!await stillOwned())return null
        const after = { url: page.url(), title: await page.title().catch(() => ""), text: (await page.locator("body").innerText().catch(() => "")).replace(/\s+/g, " ").slice(0, 1200) }
        const objective = spec.target.toLowerCase().replace(/\b(?:page|tab|section|panel|view|menu)\b/g, " ").replace(/\s+/g, " ").trim()
        const objectiveMoved = Boolean(objective) && (after.url.toLowerCase().includes(objective.replace(/\s+/g, " ")) || after.title.toLowerCase().includes(objective) || after.text.toLowerCase().includes(objective))
        const selected = (await listDom(page)).find((c) => c.type === pick.type && c.name === pick.name)?.selected === true
        return { ok: true as const, moved: after.url !== before.url || after.title !== before.title, objectiveMoved, selected, after }
      }
      const waitReady = async () => { await page.waitForLoadState?.("domcontentloaded", { timeout: 2500 }).catch(() => {}); await new Promise((r) => setTimeout(r, 180)) }
      while (Date.now() < deadline && visited.size < 8) {
        await waitReady()
        const dom = (await listDom(page)).filter((c) => !RISKY.test(c.name))
        const view = dom.map(({ index: _i, role: _r, ...rest }) => rest as GoalCandidate)
        const decision = planGoalAction({ process: opts.process, hwnd: opts.hwnd, elements: view }, spec, visited)
        if (process.env.JARVIS_DEBUG_DOM) console.error("[domGoal:decision]", spec.mode, spec.target, decision.action, (decision as any).item?.name, dom.slice(0, 8).map((c) => c.type + ":" + c.name))
        if (decision.action === "done") return decision.message
        if (decision.action === "fail") throw Error(decision.message)
        if (decision.action === "set" || decision.action === "select" || decision.action === "expand" || decision.action === "click" || decision.action === "type") {
          const pick = dom.find((c) => c.type === decision.item.type && c.name === decision.item.name && c.w === decision.item.w && c.h === decision.item.h)
          if (!pick) { visited.add(decision.key); continue }
          if(!await stillAuthorized())return null
          const before = { url: page.url(), title: await page.title().catch(() => ""), text: (await page.locator("body").innerText().catch(() => "")).slice(0, 500) }
          const r = await actOnCandidate(page, pick, spec)
          await page.waitForTimeout?.(160)
          await new Promise((r) => setTimeout(r, 180))
          if (process.env.JARVIS_DEBUG_DOM) console.error("[domGoal:act]", pick.type, pick.name, r)
          if (!r.ok) { visited.add(decision.key); continue }
          if(!await stillOwned())return null
          if (spec.mode === "search" || spec.mode === "input" || (spec.mode === "set_state" && decision.action === "type")) {
            await initEval(page)
            const value = await page.evaluate(({ pick }: { pick: DomCandidate }) => {
              const els = Array.from(document.querySelectorAll("input,textarea,select"))
              const el = els.find((x: any) => ((x.getAttribute("aria-label") || x.placeholder || x.title || x.value || "") as string).slice(0, 80) === pick.name)
              return el ? String((el as HTMLInputElement).value) : null
            }, { pick })
            if (process.env.JARVIS_DEBUG_DOM) console.error("[domGoal:value]", pick.name, value, spec.text, await stillAuthorized())
            if (value === spec.text) {
              if (spec.mode === "input") return `Entered ${spec.text} in ${opts.process}. Verified by readback.`
              // Query entry is not a result. Cancel and identity checks run
              // immediately before keyboard submission as well as before actions.
              if(!await stillAuthorized())return null
              opts.signal.throwIfAborted()
              await retypeWithKeyboard(page, pick, spec.text || "")
              await page.keyboard.press("Enter").catch(() => {})
              let afterSearch = before
              let resultsChanged = false
              for (let i = 0; i < 12 && !resultsChanged; i++) {
                await new Promise((r) => setTimeout(r, i ? 240 : 450))
                if(opts.signal.aborted||!await stillOwned())return null
                afterSearch = { url: page.url(), title: await page.title().catch(() => ""), text: (await page.locator("body").innerText().catch(() => "")).replace(/\s+/g, " ").slice(0, 1400) }
                // A suggestion overlay changes body text, not the page. Require
                // a real URL or title change so a search is actually submitted.
                resultsChanged = afterSearch.url !== before.url || afterSearch.title !== before.title
                if (!resultsChanged && i === 4) await page.keyboard.press("Enter").catch(() => {})
              }
              if (!resultsChanged) throw Error(`Entered ${spec.text} in ${opts.process}, but no search results or page change were verified.`)
              await page.waitForLoadState?.("load", { timeout: 4500 }).catch(() => {})
              if (/Special:Search/i.test(page.url())) await new Promise((r) => setTimeout(r, 700))
              return `Searched for ${spec.text} in ${opts.process}. Results updated and page changed.`
            }
            visited.add(decision.key)
            continue
          }
          if (spec.mode === "set_state" && decision.action === "set") {
            const after = (await listDom(page)).find((c) => c.type === pick.type && c.name === pick.name)
            if (after?.toggle === (spec.desired ? "On" : "Off")) return `${pick.name} turned ${spec.desired ? "on" : "off"} in ${opts.process}.`
            visited.add(decision.key)
            continue
          }
          if (spec.mode === "navigate" || spec.mode === "invoke") {
            const after = { url: page.url(), title: await page.title().catch(() => ""), text: (await page.locator("body").innerText().catch(() => "")).replace(/\s+/g, " ").slice(0, 1200) }
            const selected = (await listDom(page)).find((c) => c.type === pick.type && c.name === pick.name)?.selected === true
            const objective = spec.target.toLowerCase().replace(/\b(?:page|tab|section|panel|view|menu)\b/g, " ").replace(/\s+/g, " ").trim()
            const objectiveMoved = Boolean(objective) && (after.url.toLowerCase().includes(objective) || after.title.toLowerCase().includes(objective) || after.text.toLowerCase().includes(objective))
            // Arbitrary text drift is not proof. Navigation needs destination
            // evidence tied to the requested objective.
            if (spec.mode === "navigate" && (selected || objectiveMoved) && (after.url !== before.url || after.title !== before.title || selected || objectiveMoved)) {
              return `${pick.name} opened in ${opts.process}.`
            }
            if (spec.mode === "invoke" && (after.url !== before.url || after.title !== before.title || after.text !== before.text) && objectiveMoved) {
              return `${pick.name} activated in ${opts.process}.`
            }
            visited.add(decision.key)
            continue
          }
          return `Clicked ${pick.name} in ${opts.process}.`
        }
        // No direct DOM match. Bounded safe exploration of discoverable
        // page structure: relevant links/buttons, disclosure panes, then one
        // scroll and re-observe. Never click consequential controls.
        const before = { url: page.url(), title: await page.title().catch(() => ""), text: (await page.locator("body").innerText().catch(() => "")).replace(/\s+/g, " ").slice(0, 1200) }
        const targets = targetTokens(spec.target || "")
        const isDisclosure = (c: DomCandidate) => c.expand === "Collapsed" || /^(?:menu|navigation|nav|toggle|expand|open menu|more|options|sidebar|drawer|hamburger)$/i.test(c.name.trim()) || /\b(?:menu|navigation|sidebar|drawer|more)\b/i.test(c.name)
        const scorePick = (c: DomCandidate) => labelScore(spec.target || "", c.name)
        const ranked = dom.filter((c) => c.enabled && !visited.has(c.type + ":" + c.name.trim().toLowerCase()))
          .map((c) => ({ c, s: scorePick(c) })).filter((x) => x.s >= 0.8).sort((a, b) => b.s - a.s || a.c.name.length - b.c.name.length)
        // Search mode: any visible non-sensitive text/search box is a valid
        // search field when the accessible name does not say "search".
        if (spec.mode === "search") {
          const fields = ranked.filter((x) => x.c.type === "Edit" && !/address|url/i.test(x.c.name))
          const pool = fields.length ? fields : dom.filter((c) => c.type === "Edit" && c.enabled && !visited.has("Edit:" + c.name.trim().toLowerCase()) && !/address|url/i.test(c.name)).map((c) => ({ c, s: 1 }))
          if (pool.length) {
            const pick = pool[0].c
            if (!await stillAuthorized()) return null
            const r = await actOnCandidate(page, pick, spec)
            await waitReady()
            if (!r.ok) { visited.add("Edit:" + pick.name.trim().toLowerCase()); continue }
            await initEval(page)
            const typed = await page.evaluate(({ pick }: { pick: DomCandidate }) => {
              const els = Array.from(document.querySelectorAll("input,textarea,select"))
              const el = els.find((x: any) => ((x.getAttribute("aria-label") || x.placeholder || x.title || x.value || "") as string).slice(0, 80) === pick.name)
              return el ? String((el as HTMLInputElement).value) : null
            }, { pick })
            if (typed !== spec.text) { visited.add("Edit:" + pick.name.trim().toLowerCase()); continue }
            if (!await stillAuthorized()) return null
            opts.signal.throwIfAborted()
            await retypeWithKeyboard(page, pick, spec.text || "")
            await page.keyboard.press("Enter").catch(() => {})
            let changed = false
            for (let i = 0; i < 12 && !changed; i++) {
              await new Promise((r) => setTimeout(r, i ? 240 : 450))
              if (opts.signal.aborted || !await stillOwned()) return null
              changed = page.url() !== before.url || (await page.title().catch(() => "")) !== before.title
              if (!changed && i === 4) await page.keyboard.press("Enter").catch(() => {})
            }
            if (!changed) throw Error(`Entered ${spec.text} in ${opts.process}, but no search results or page change were verified.`)
            await page.waitForLoadState?.("load", { timeout: 4500 }).catch(() => {})
            if (/Special:Search/i.test(page.url())) await new Promise((r) => setTimeout(r, 700))
            return `Searched for ${spec.text} in ${opts.process}. Results updated and page changed.`
          }
        }
        // Expand a relevant disclosure once, then re-observe.
        if (!scrolled) {
          const disclosure = dom.find((c) => c.enabled && isDisclosure(c) && !visited.has(c.type + ":" + c.name.trim().toLowerCase()))
          if (disclosure && targets.length && ranked.some((x) => x.c === disclosure || labelScore(spec.target || "", disclosure.name) >= 0.8)) {
            visited.add("Button:" + disclosure.name.trim().toLowerCase())
            if (!await stillAuthorized()) return null
            await actOnCandidate(page, disclosure, spec)
            await waitReady()
            continue
          }
        }
        // Follow the single best relevant link/control when unambiguous.
        if (ranked.length && ranked[0].s - (ranked[1]?.s ?? 0) >= 0.25) {
          const pick = ranked[0].c
          visited.add(pick.type + ":" + pick.name.trim().toLowerCase())
          const res = await clickAndVerify(pick, before)
          if (res === null) return null
          // Expanding or submitting a search panel is not a completed search;
          // continue observing until the query is entered and results change.
          if ((spec.mode === "navigate" || spec.mode === "invoke") && res.ok && (res.selected || res.objectiveMoved)) return `${pick.name} opened in ${opts.process}.`
          if (res.ok && res.moved) continue
        }
        if (!scrolled) {
          scrolled = true
          await page.mouse.wheel(0, 700).catch(() => {})
          await new Promise((r) => setTimeout(r, 350))
          continue
        }
        return null
      }
      return null
    } finally {
      clearTimeout(timer)
      try { await browser?.close() } catch { /* CDP close detaches only the client */ }
    }
  } catch (e) {
    if (process.env.JARVIS_DEBUG_DOM) console.error("[domGoal]", (e as Error)?.stack || e)
    return null
  }
}
