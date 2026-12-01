import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DomainError, normalizeHostname, recordName, registeredDomain } from "@bitpull/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bitpullHome } from "../src/config.js";
import { addDomain, checkDomain, publishedSites, removeDomain, setHostingClient, siteInfo } from "../src/deploy.js";

/** Fake providers: answers by method and host+path, remembers every call. Never the real APIs. */
function fakeFetch(routes: Record<string, (body: any, url: URL) => unknown>) {
  const calls: { method: string; url: string; body: any }[] = [];
  vi.stubGlobal("fetch", async (input: string, init: RequestInit = {}) => {
    const url = new URL(input);
    const method = init.method ?? "GET";
    const body = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
    calls.push({ method, url: url.href, body });
    for (const [key, fn] of Object.entries(routes)) {
      const [m, re] = key.split(" ");
      if (m === method && new RegExp(`^${re}$`).test(url.host + url.pathname)) {
        const out = fn(body, url);
        if (out instanceof Response) return out;
        if (out instanceof Error) throw out;
        return new Response(JSON.stringify(out ?? {}), { status: 200 });
      }
    }
    throw new Error(`no route for ${method} ${url.host}${url.pathname}`);
  });
  return calls;
}

function setup(sites: Record<string, unknown>, accounts: Record<string, unknown> = {}) {
  mkdirSync(bitpullHome(), { recursive: true });
  writeFileSync(join(bitpullHome(), "sites.json"), JSON.stringify({ sites }));
  writeFileSync(join(bitpullHome(), "accounts.json"), JSON.stringify(accounts));
}
const at = "2026-11-30T10:00:00.000Z";

beforeEach(() => setHostingClient(() => null));
afterEach(() => vi.unstubAllGlobals());

describe("hostnames people type", () => {
  it("keeps only the host, lowercase and in punycode", () => {
    expect(normalizeHostname(" https://WWW.Example.com/page?x=1 ")).toBe("www.example.com");
    expect(normalizeHostname("www.example.com.")).toBe("www.example.com");
    expect(normalizeHostname("bücher.de")).toBe("xn--bcher-kva.de");
  });
  it("refuses IPs, single words, local names and BitPull's or the providers' addresses", () => {
    const code = (x: string) => {
      try {
        normalizeHostname(x);
        return "ok";
      } catch (e) {
        return (e as DomainError).code;
      }
    };
    expect(code("192.168.1.1")).toBe("domain_ip");
    expect(code("http://[2001:db8::1]/")).toBe("domain_ip");
    expect(code("example")).toBe("domain_invalid");
    expect(code("printer.local")).toBe("domain_reserved");
    expect(code("x.bitpull.cloud")).toBe("domain_reserved");
    expect(code("bitpull.cloud")).toBe("domain_reserved");
    expect(code("me.vercel.app")).toBe("domain_reserved");
    expect(code("a.b.workers.dev")).toBe("domain_reserved");
    expect(code("user:pw@example.com")).toBe("domain_invalid");
    expect(code("example.com:8080")).toBe("domain_invalid");
    expect(code("-bad.example.com")).toBe("domain_invalid");
    expect(code("*.example.com")).toBe("domain_invalid");
  });
  it("names records as registrars expect", () => {
    expect(registeredDomain("www.shop.example.co.uk")).toBe("example.co.uk");
    expect(recordName("www.example.com", "www.example.com")).toBe("www");
    expect(recordName("example.com", "example.com")).toBe("@");
    expect(recordName("_vercel.example.com", "www.example.com")).toBe("_vercel");
  });
});

describe("own domain on a site published with the person's Cloudflare", () => {
  const folder = "/tmp/forno-cf";
  beforeEach(() => setup({ [folder]: { services: [], hosting: { provider: "cloudflare", name: "forno", url: "https://forno.me.workers.dev", at } } }, { cloudflare: { token: "cf-fake-key", label: "Me", accountId: "acc1", connectedAt: at } }));

  it("asks to add the domain to the Cloudflare account when the zone is not there", async () => {
    fakeFetch({ "PUT api.cloudflare.com/client/v4/accounts/acc1/workers/domains": () => new Response(JSON.stringify({ success: false, errors: [{ code: 100116, message: "Could not find zone for hostname" }] }), { status: 400 }) });
    const st = await addDomain({ folder }, "www.forno.it");
    expect(st).toEqual({ hostname: "www.forno.it", status: "needs_zone", records: [], zone: "forno.it" });
    expect((await siteInfo(folder)).hosting?.domains).toEqual([st]);
  });

  it("attaches it to the Worker, reports active once it answers, and removes it", async () => {
    let live = false;
    const calls = fakeFetch({
      "PUT api.cloudflare.com/client/v4/accounts/acc1/workers/domains": () => ({ success: true, result: { id: "d1", hostname: "www.forno.it", service: "forno" } }),
      "GET api.cloudflare.com/client/v4/accounts/acc1/workers/domains": () => ({ success: true, result: [{ id: "d1", hostname: "www.forno.it", service: "forno" }] }),
      "DELETE api.cloudflare.com/client/v4/accounts/acc1/workers/domains/d1": () => ({ success: true }),
      "HEAD www.forno.it/": () => (live ? new Response(null, { status: 200 }) : new Error("certificate not yet valid")),
    });
    expect((await addDomain({ folder }, "WWW.forno.it")).status).toBe("certificate");
    expect(calls[0]!.body).toEqual({ hostname: "www.forno.it", service: "forno", environment: "production" });
    live = true;
    expect((await checkDomain({ folder }, "www.forno.it")).status).toBe("active");
    const mine = await publishedSites(null);
    expect(mine[0]).toMatchObject({ domainsOk: true, domains: [{ hostname: "www.forno.it", status: "active" }] });
    await removeDomain({ folder }, "www.forno.it");
    expect(calls.some((c) => c.method === "DELETE" && c.url.endsWith("/workers/domains/d1"))).toBe(true);
    expect((await siteInfo(folder)).hosting?.domains).toEqual([]);
    // The key never leaves in an answer.
    expect(JSON.stringify(mine)).not.toContain("cf-fake-key");
  });

  it("says plainly when the key cannot manage domains", async () => {
    fakeFetch({ "PUT api.cloudflare.com/client/v4/accounts/acc1/workers/domains": () => new Response(JSON.stringify({ success: false, errors: [{ message: "Authentication error" }] }), { status: 403 }) });
    await expect(addDomain({ folder }, "www.forno.it")).rejects.toThrow("cloudflare_domain_permission");
  });
});

describe("own domain on a site published with the person's Vercel", () => {
  const folder = "/tmp/forno-vercel";
  beforeEach(() => setup({ [folder]: { services: [], hosting: { provider: "vercel", name: "forno", projectId: "prj_1", url: "https://forno.vercel.app", at } } }, { vercel: { token: "vc-fake-key", label: "me", connectedAt: at } }));

  it("shows the CNAME Vercel recommends and the TXT that proves ownership, then goes active", async () => {
    let verified = false;
    fakeFetch({
      "POST api.vercel.com/v10/projects/prj_1/domains": () => ({ name: "www.forno.it", verified: false }),
      "GET api.vercel.com/v9/projects/prj_1/domains/www.forno.it": () => ({ name: "www.forno.it", verified, verification: [{ type: "TXT", domain: "_vercel.forno.it", value: "vc-domain-verify=www.forno.it,abc" }] }),
      "POST api.vercel.com/v9/projects/prj_1/domains/www.forno.it/verify": () => (verified ? { verified: true } : new Response(JSON.stringify({ error: { message: "not verified" } }), { status: 400 })),
      "GET api.vercel.com/v6/domains/www.forno.it/config": () => ({ misconfigured: !verified, recommendedCNAME: [{ rank: 2, value: "other.vercel-dns.com." }, { rank: 1, value: "abc123.vercel-dns-017.com." }], recommendedIPv4: [] }),
      "HEAD www.forno.it/": () => new Response(null, { status: 308 }),
      "DELETE api.vercel.com/v9/projects/prj_1/domains/www.forno.it": () => ({}),
    });
    const st = await addDomain({ folder }, "www.forno.it");
    expect(st.status).toBe("dns");
    expect(st.records).toEqual([
      { type: "CNAME", name: "www", fqdn: "www.forno.it", value: "abc123.vercel-dns-017.com" },
      { type: "TXT", name: "_vercel", fqdn: "_vercel.forno.it", value: "vc-domain-verify=www.forno.it,abc" },
    ]);
    verified = true;
    expect(await checkDomain({ folder }, "www.forno.it")).toMatchObject({ status: "active", records: [{ type: "CNAME" }] });
    await expect(checkDomain({ folder }, "shop.forno.it")).rejects.toThrow("domain_not_found");
    expect(await removeDomain({ folder }, "www.forno.it")).toEqual({ ok: true });
  });

  it("uses an A record for the bare domain", async () => {
    fakeFetch({
      "POST api.vercel.com/v10/projects/prj_1/domains": () => ({}),
      "GET api.vercel.com/v9/projects/prj_1/domains/forno.it": () => ({ verified: true }),
      "GET api.vercel.com/v6/domains/forno.it/config": () => ({ misconfigured: true, recommendedIPv4: [{ rank: 1, value: ["76.76.21.99"] }] }),
    });
    expect((await addDomain({ folder }, "forno.it")).records).toEqual([{ type: "A", name: "@", fqdn: "forno.it", value: "76.76.21.99" }]);
  });
});

describe("own domain on a site hosted by BitPull", () => {
  it("goes through the server, which keeps the state", async () => {
    setup({});
    const added: string[] = [];
    const st = { site: "forno-ab12", hostname: "www.forno.it", status: "dns" as const, records: [{ type: "CNAME" as const, name: "www", fqdn: "www.forno.it", value: "domains.example.net" }] };
    setHostingClient(() => ({
      hostingStart: async () => ({ site: "", jwt: "", buckets: [], uploadUrl: "" }),
      hostingFinish: async () => ({ site: "", url: "" }),
      hostingDomainAdd: async (site, host) => (added.push(`${site} ${host}`), st),
      hostingDomainCheck: async () => ({ ...st, status: "active" }),
      hostingDomainRemove: async () => ({ ok: true }),
    }));
    expect(await addDomain({ site: "forno-ab12" }, "www.Forno.it")).toEqual({ hostname: "www.forno.it", status: "dns", records: st.records });
    expect(added).toEqual(["forno-ab12 www.forno.it"]);
    expect((await checkDomain({ site: "forno-ab12" }, "www.forno.it")).status).toBe("active");
    await expect(addDomain({ site: "../x" }, "www.forno.it")).rejects.toThrow("invalid_request");
    await expect(addDomain({ site: "forno-ab12" }, "10.0.0.1")).rejects.toThrow("domain_ip");
    // A server without the feature (or an older one) says so.
    setHostingClient(() => ({ hostingStart: async () => ({ site: "", jwt: "", buckets: [], uploadUrl: "" }), hostingFinish: async () => ({ site: "", url: "" }) }));
    await expect(addDomain({ site: "forno-ab12" }, "www.forno.it")).rejects.toThrow("domains_unavailable");
    const list = await publishedSites([{ id: "forno-ab12", url: "https://forno-ab12.x.workers.dev", status: "live", created_at: at, updated_at: at, bytes: 1 }], { enabled: true, domains: [st] });
    expect(list[0]).toMatchObject({ folder: null, domainsOk: true, domains: [{ hostname: "www.forno.it", status: "dns" }] });
  });
});
