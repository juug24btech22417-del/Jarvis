// Privacy & Trust Controls for JARVIS Synapse.
//
// Keeps sensitive content local:
//   - Application & window exclusion list (password managers, InPrivate/Incognito, banking)
//   - Screen capture & microphone pause switches
//   - Secret/token redaction before any cloud model request

const DEFAULT_SENSITIVE_WINDOW_RE =
  /\b(1password|bitwarden|keepass|lastpass|dashlane|incognito|inprivate|private browsing|sign in|log in|enter password|credential|banking|authenticator)\b/i;

const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/\b(sk-[a-zA-Z0-9_-]{20,})\b/g, "[REDACTED_API_KEY]"],
  [/\bAQ\.[a-zA-Z0-9_-]{24,}\b/g, "[REDACTED_GOOGLE_KEY]"],
  [/\b(AIza[0-9A-Za-z_-]{30,})\b/g, "[REDACTED_GOOGLE_KEY]"],
  [/\b(gsk_[a-zA-Z0-9]{20,})\b/g, "[REDACTED_GROQ_KEY]"],
  [/\b(nvapi-[a-zA-Z0-9_-]{20,})\b/g, "[REDACTED_NVIDIA_KEY]"],
  [/\b(ghp_[a-zA-Z0-9]{20,}|github_pat_[a-zA-Z0-9_]{20,})\b/g, "[REDACTED_GITHUB_TOKEN]"],
  [/-----BEGIN [A-Z ]+ PRIVATE KEY-----[\s\S]*?-----END [A-Z ]+ PRIVATE KEY-----/g, "[REDACTED_PRIVATE_KEY]"],
];

export interface PrivacyState {
  screenCapturePaused: boolean;
  micPaused: boolean;
  excludedApps: string[];
}

const g = globalThis as unknown as { __jarvisPrivacy?: PrivacyState };
if (!g.__jarvisPrivacy) {
  g.__jarvisPrivacy = {
    screenCapturePaused: false,
    micPaused: false,
    excludedApps: ["keepass", "1password", "bitwarden"],
  };
}

export function getPrivacyState(): PrivacyState {
  return { ...g.__jarvisPrivacy!, excludedApps: [...g.__jarvisPrivacy!.excludedApps] };
}

export function setCapturePaused(paused: boolean): void {
  g.__jarvisPrivacy!.screenCapturePaused = paused;
}

export function setMicPaused(paused: boolean): void {
  g.__jarvisPrivacy!.micPaused = paused;
}

export function addExcludedApp(appName: string): void {
  const clean = appName.trim().toLowerCase();
  if (clean && !g.__jarvisPrivacy!.excludedApps.includes(clean)) {
    g.__jarvisPrivacy!.excludedApps.push(clean);
  }
}

export function isSensitiveWindow(processName: string, windowTitle: string): boolean {
  if (g.__jarvisPrivacy!.screenCapturePaused) return true;
  const proc = (processName || "").toLowerCase();
  if (g.__jarvisPrivacy!.excludedApps.some((a) => proc.includes(a))) return true;
  return DEFAULT_SENSITIVE_WINDOW_RE.test(windowTitle || "");
}

export function redactSecrets(text: string): string {
  let out = String(text ?? "");
  for (const [re, replacement] of SECRET_PATTERNS) {
    out = out.replace(re, replacement);
  }
  return out;
}
