/**
 * Custom domains for published sites: the checks shared by the app and the server.
 *
 * A person types "www.example.com" (or pastes "https://www.Example.com/page"); we keep only the host, in
 * lowercase ASCII (international names become punycode), and refuse what can never be their own domain:
 * IP addresses, single words, local names, and the addresses of BitPull and of the hosting providers.
 */

/** Hosts nobody can bring as their own domain: BitPull's, and the providers' shared addresses. */
export const RESERVED_DOMAIN_SUFFIXES = ["bitpull.cloud", "bitpull.onrender.com", "onrender.com", "workers.dev", "pages.dev", "vercel.app", "vercel.com", "netlify.app", "github.io", "cloudflare.com", "localhost", "local", "internal", "localdomain", "home.arpa", "arpa", "test", "example", "invalid", "onion"];

export class DomainError extends Error {
  constructor(readonly code: "domain_invalid" | "domain_ip" | "domain_reserved") {
    super(code);
  }
}

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

/**
 * The host as providers want it (lowercase, punycode, no trailing dot), or a DomainError.
 * `reserved` adds more suffixes (the server adds the zone that serves its own custom domains).
 */
export function normalizeHostname(input: string, reserved: string[] = []): string {
  let raw = String(input ?? "").trim();
  if (!raw || raw.length > 300 || /\s/.test(raw)) throw new DomainError("domain_invalid");
  // A pasted address: keep only its host.
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) raw = `http://${raw}`;
  let host: string;
  try {
    const u = new URL(raw);
    if (u.username || u.password || u.port) throw new DomainError("domain_invalid");
    host = u.hostname;
  } catch (err) {
    if (err instanceof DomainError) throw err;
    throw new DomainError("domain_invalid");
  }
  host = host.toLowerCase().replace(/\.$/, "");
  if (host.startsWith("[") || host.includes(":") || IPV4.test(host)) throw new DomainError("domain_ip");
  const labels = host.split(".");
  if (host.length > 253 || labels.length < 2) throw new DomainError("domain_invalid");
  for (const l of labels) if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(l)) throw new DomainError("domain_invalid");
  // A top-level domain is letters (or an international one, xn--).
  const tld = labels[labels.length - 1]!;
  if (!/^(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/.test(tld)) throw new DomainError("domain_invalid");
  for (const r of [...RESERVED_DOMAIN_SUFFIXES, ...reserved.map((x) => x.toLowerCase().replace(/^\*?\.|\.$/g, ""))]) {
    if (r && (host === r || host.endsWith(`.${r}`))) throw new DomainError("domain_reserved");
  }
  return host;
}

/** Common two-part endings (co.uk, com.au…): the registered domain is one label longer under them. */
const SECOND_LEVEL = /^(?:co|com|net|org|gov|edu|ac|or|ne|go|gob|nic|mil|ltd|plc|me|biz|info|nom|sch)\.[a-z]{2}$/;

/** The part people buy at a registrar: "www.shop.example.co.uk" → "example.co.uk" (a close guess). */
export function registeredDomain(host: string): string {
  const labels = host.split(".");
  const n = labels.length >= 3 && SECOND_LEVEL.test(labels.slice(-2).join(".")) ? 3 : 2;
  return labels.slice(-n).join(".");
}

/** The name to type at the registrar for a record on `fqdn`: "@" for the domain itself, else the part before it. */
export function recordName(fqdn: string, host: string): string {
  const root = registeredDomain(host);
  if (fqdn === root) return "@";
  return fqdn.endsWith(`.${root}`) ? fqdn.slice(0, -root.length - 1) : fqdn;
}

/** One DNS record the person creates at their registrar. */
export interface DnsRecord {
  type: "CNAME" | "A" | "TXT" | "NS";
  /** As typed at most registrars: "@", "www", "_cf-custom-hostname.www". */
  name: string;
  /** The full name, for registrars that want it. */
  fqdn: string;
  value: string;
}

/**
 * Where a custom domain stands, in the steps people see:
 * dns (create the records), certificate (records found, the HTTPS certificate is on its way),
 * active (it works), needs_zone (Cloudflare: the domain must be added to the person's Cloudflare account first),
 * error (in `error`, in words).
 */
export type DomainStatus = "dns" | "certificate" | "active" | "needs_zone" | "error";
export interface DomainState {
  hostname: string;
  status: DomainStatus;
  records: DnsRecord[];
  /** An error code: domain_blocked, domain_certificate_failed, cloudflare_domain_record_exists… */
  error?: string;
  /** needs_zone: the domain to add to the person's Cloudflare account ("example.com"). */
  zone?: string;
}

export const record = (type: DnsRecord["type"], fqdn: string, value: string, host: string): DnsRecord => ({ type, name: recordName(fqdn, host), fqdn, value });
