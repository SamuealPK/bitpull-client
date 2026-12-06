import picomatch from "picomatch";

export interface SecretFinding {
  file: string;
  /** 1-based line number; 0 when the whole file is sensitive. */
  line: number;
  rule: string;
  /** Masked excerpt, safe to show to the user. */
  preview: string;
}

interface Rule {
  id: string;
  pattern: RegExp;
  /** Capture group holding the secret value, used for placeholder checks. */
  valueGroup?: number;
}

const RULES: Rule[] = [
  { id: "private-key", pattern: /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/ },
  { id: "aws-access-key", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { id: "anthropic-api-key", pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}/ },
  { id: "openai-api-key", pattern: /\bsk-(?!ant-)(?:proj-)?[A-Za-z0-9_-]{20,}/ },
  { id: "github-token", pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})\b/ },
  { id: "stripe-live-key", pattern: /\b(?:sk|rk)_live_[A-Za-z0-9]{20,}/ },
  { id: "google-api-key", pattern: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { id: "slack-token", pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}/ },
  {
    id: "hardcoded-credential",
    pattern:
      /\b(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token)\b\s*[:=]\s*["'`]([^"'`\s]{8,})["'`]/i,
    valueGroup: 1,
  },
];

const PLACEHOLDER = /^(?:x+|\*+|\.+|changeme|change-me|example|your[_-].*|<.*>|\$\{.*\}|placeholder|dummy|test|password|secret)$/i;

const SENSITIVE_FILES = picomatch(
  ["**/.env", "**/.env.*", "**/.dev.vars", "**/.dev.vars.*", "**/*.pem", "**/*.key", "**/*.p12", "**/*.pfx", "**/id_rsa", "**/id_ed25519", "**/.npmrc"],
  { dot: true },
);

function mask(line: string, match: string): string {
  const shown = match.length > 8 ? `${match.slice(0, 4)}…${match.slice(-2)}` : "…";
  return line.replace(match, shown).trim().slice(0, 120);
}

/**
 * Replaces what looks like a credential, for text about to leave this computer: file contents and the
 * output of commands. Lines like KEY=value are masked too when the name says it is a secret.
 */
export function maskSecrets(text: string): string {
  let out = text;
  for (const rule of RULES) {
    if (rule.valueGroup !== undefined) continue;
    out = out.replace(new RegExp(rule.pattern.source, `g${rule.pattern.flags.replace("g", "")}`), "[hidden]");
  }
  return out
    .replace(/-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z]+ )*PRIVATE KEY-----|$)/g, "[hidden]")
    .replace(/\b([A-Za-z0-9_.-]*(?:password|passwd|pwd|secret|token|api[_-]?key|private[_-]?key|credential)[A-Za-z0-9_.-]*["'`]?\s*[:=]\s*)(["'`]?)([^\s"'`,;]{4,})\2/gi, (m, name: string, q: string, value: string) =>
      PLACEHOLDER.test(value) || value.startsWith("process.env") ? m : `${name}${q}[hidden]${q}`,
    );
}

/** Flags files whose name alone marks them as credentials. */
export function scanFileName(file: string): SecretFinding | null {
  if (SENSITIVE_FILES(file) && !/\.(example|sample|template)$/.test(file)) {
    return { file, line: 0, rule: "sensitive-file", preview: file };
  }
  return null;
}

/** Scans the text of one file for credentials. */
export function scanText(file: string, text: string): SecretFinding[] {
  const findings: SecretFinding[] = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((line, i) => {
    if (line.length > 2000) return; // minified or data lines: skip
    for (const rule of RULES) {
      const m = rule.pattern.exec(line);
      if (!m) continue;
      if (rule.valueGroup !== undefined) {
        const value = m[rule.valueGroup] ?? "";
        if (PLACEHOLDER.test(value) || value.startsWith("process.env")) continue;
      }
      findings.push({ file, line: i + 1, rule: rule.id, preview: mask(line, m[0]) });
      break; // one finding per line is enough
    }
  });
  return findings;
}
