/**
 * Secrets that must never be in what visitors download (the security check before publishing): used by the
 * app on the person's computer (apps/agent/src/securitycheck.ts) and by BitPull's server for projects made in
 * the browser.
 */
export interface PublishFinding {
  level: "block" | "warn";
  code: string;
  file?: string;
  line?: number;
  /** A hint that never contains the secret itself: at most its first characters. */
  detail?: string;
}

const SECRETS: { code: string; re: RegExp }[] = [
  { code: "stripe_secret_key", re: /\b(?:sk|rk)_live_[0-9a-zA-Z]{16,}/ },
  { code: "aws_access_key", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { code: "private_key", re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----/ },
  { code: "github_token", re: /\b(?:ghp|gho|ghs|ghu|ghr)_[A-Za-z0-9]{36}\b|\bgithub_pat_[A-Za-z0-9_]{50,}/ },
  { code: "anthropic_key", re: /\bsk-ant-[A-Za-z0-9_-]{20,}/ },
  { code: "openai_key", re: /\bsk-(?:proj-|svcacct-)?(?!ant-)[A-Za-z0-9_-]{32,}/ },
  { code: "slack_token", re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/ },
  { code: "database_password", re: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|rediss?):\/\/[^\s:@"'`/]+:[^\s@"'`/]{3,}@[^\s"'`]+/ },
];
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.(eyJ[A-Za-z0-9_-]{8,})\.[A-Za-z0-9_-]{8,}/g;

/** The first characters of a secret, enough to find it, never enough to use it. */
const hint = (s: string) => `${s.slice(0, 6)}…`;

/** Secrets that must never be in what visitors download. */
export function scanPublished(rel: string, text: string): PublishFinding[] {
  const out: PublishFinding[] = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length && out.length < 10; i++) {
    const l = lines[i]!;
    if (l.length > 200_000) continue;
    for (const s of SECRETS) {
      const m = s.re.exec(l);
      if (m) out.push({ level: "block", code: s.code, file: rel, line: i + 1, detail: hint(m[0]) });
    }
    for (const m of l.matchAll(JWT)) {
      try {
        const payload = JSON.parse(Buffer.from(m[1]!, "base64url").toString("utf8")) as { role?: string };
        if (payload.role === "service_role") out.push({ level: "block", code: "supabase_service_role_key", file: rel, line: i + 1, detail: hint(m[0]) });
      } catch {}
    }
  }
  return out;
}

