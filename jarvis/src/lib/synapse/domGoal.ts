// Browser DOM grounding provider for goal-level UI execution.
//
// Progressive grounding uses this only when the foreground window is a
// browser and its native accessibility tree does not expose page content.
// It attaches to an already-debuggable Chromium (JARVIS_CHROME_DEBUG_PORT,
// default 9222, the same browser the project's browser launcher uses). When
// no debuggable browser is available it returns null and the caller falls
// through to OCR/vision grounding. No selectors are site-specific.

import {planGoalAction, type GoalCandidate, type GoalSpec} from "./goal"

interface DomCandidate extends GoalCandidate {
  index: number
  role: string
  selectedAttr?: boolean
}

const RISKY = /\b(?:send|submit|purchase|buy|pay|delete|remove|erase|destroy|uninstall|install|format|publish|post|transfer|confirm|order|checkout|close|quit|exit|shutdown|restart|sign out|log out|save|print|reset|update|upgrade|allow|deny|grant|execute|clear|discard)\b/i

async function listDom(page: any): Promise<DomCandidate[]> {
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
      if (rect.bottom < 0 || rect.right < 0 || rect.top > window.innerHeight || rect.left > window.innerWidth) return
      const role = roleOf(el)
      const aria = el.getAttribute("aria-label") || ""
      const text = ((el as HTMLElement).innerText || "").replace(/\s+/g, " ").trim()
      const placeholder = el.getAttribute("placeholder") || ""
      const title = el.getAttribute("title") || ""
      const alt = el.getAttribute("alt") || ""
      const value = (el as HTMLInputElement).value || ""
      const name = (aria || text || placeholder || title || alt || value || "").slice(0, 80)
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

async function actOnCandidate(page: any, pick: DomCandidate, spec: GoalSpec): Promise<{ ok: boolean; detail: string }> {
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
    if (spec.mode === "search" || (spec.mode === "set_state" && spec.target === "search")) {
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
    const timer = setTimeout(() => ctrl.abort(), 2200)
    opts.signal.addEventListener("abort", () => ctrl.abort(), { once: true })
    let browser: any
    try {
      // Only attach when a debuggable browser is already listening.
      const probe = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: ctrl.signal }).catch(() => null)
      if (!probe?.ok) return null
      const { chromium } = await import("playwright")
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 2000 })
      clearTimeout(timer)
      const pages: any[] = []
      for (const ctx of browser.contexts()) for (const p of ctx.pages()) pages.push(p)
      if (!pages.length) return null
      const title = (opts.windowTitle || "").trim().replace(/[\u200b-\u200f\ufeff]/g, "")
      const titled = await Promise.all(pages.map(async (p) => ({ p, t: (await p.title().catch(() => "")).replace(/[\u200b-\u200f\ufeff]/g, "") })))
      const matches = titled.filter(({ t }) => title && (t === title || title.includes(t.slice(0, 32)) || t.includes(title.slice(0, 32))))
      const page = matches[0]?.p || (pages.length === 1 ? pages[0] : null)
      if (!page) return null
      if (opts.signal.aborted) return null
      // tsx/esbuild emits a __name helper for named arrow functions; page
      // evaluate runs in the browser where that helper does not exist.
      await page.evaluate("globalThis.__name = globalThis.__name || function(f){return f}").catch(() => {})
      const visited = new Set<string>()
      const deadline = Date.now() + 4500
      while (Date.now() < deadline && visited.size < 5) {
        const dom = (await listDom(page)).filter((c) => !RISKY.test(c.name))
        const view = dom.map(({ index: _i, role: _r, ...rest }) => rest as GoalCandidate)
        const decision = planGoalAction({ process: opts.process, hwnd: opts.hwnd, elements: view }, spec, visited)
        if (decision.action === "done") return decision.message
        if (decision.action === "fail") throw Error(decision.message)
        if (decision.action === "set" || decision.action === "select" || decision.action === "click" || decision.action === "type") {
          const pick = dom.find((c) => c.type === decision.item.type && c.name === decision.item.name && c.w === decision.item.w && c.h === decision.item.h)
          if (!pick) { visited.add(decision.key); continue }
          const before = { url: page.url(), title: await page.title().catch(() => ""), text: (await page.locator("body").innerText().catch(() => "")).slice(0, 500) }
          const r = await actOnCandidate(page, pick, spec)
          await page.waitForTimeout?.(160)
          await new Promise((r) => setTimeout(r, 180))
          if (!r.ok) { visited.add(decision.key); continue }
          if (spec.mode === "search" || spec.mode === "set_state" && decision.action === "type") {
            const value = await page.evaluate(({ pick }: { pick: DomCandidate }) => {
              const els = Array.from(document.querySelectorAll("input,textarea,select"))
              const el = els.find((x: any) => ((x.getAttribute("aria-label") || x.placeholder || x.title || x.value || "") as string).slice(0, 80) === pick.name)
              return el ? String((el as HTMLInputElement).value) : null
            }, { pick })
            if (value === spec.text) return `Searched for ${spec.text} in ${opts.process}.`
            visited.add(decision.key)
            continue
          }
          if (spec.mode === "set_state" && decision.action === "set") {
            const after = (await listDom(page)).find((c) => c.type === pick.type && c.name === pick.name)
            if (after?.toggle === (spec.desired ? "On" : "Off")) return `${pick.name} turned ${spec.desired ? "on" : "off"} in ${opts.process}.`
            visited.add(decision.key)
            continue
          }
          if (spec.mode === "navigate") {
            const after = { url: page.url(), title: await page.title().catch(() => ""), text: (await page.locator("body").innerText().catch(() => "")).slice(0, 500) }
            const selected = (await listDom(page)).find((c) => c.type === pick.type && c.name === pick.name)?.selected === true
            if (selected || after.url !== before.url || after.title !== before.title || after.text !== before.text) {
              return `${pick.name} opened in ${opts.process}.`
            }
            visited.add(decision.key)
            continue
          }
          return `Clicked ${pick.name} in ${opts.process}.`
        }
        // No direct DOM match: do not explore arbitrary page controls.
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
