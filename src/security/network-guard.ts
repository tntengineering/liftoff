/**
 * Outbound URL and SSRF firewall protecting autonomous runs from cloud instance metadata
 * exfiltration (169.254.169.254, metadata.google.internal, fd00:ec2::254), DNS rebinding,
 * internal RFC1918 lateral movement, and local daemon control-plane ports (Ollama 11434, Docker 2375).
 */

import dns from "node:dns";
import net from "node:net";
import { observeRunnerControl } from "./control-evidence.ts";
import {
  isHostAllowedByEgressPolicy,
  parseAllowedEgressHosts,
} from "./defense-layers.ts";

const CLOUD_METADATA_HOSTS = new Set([
  "169.254.169.254",
  "169.254.170.2",
  "metadata.google.internal",
  "metadata.goog",
  "metadata",
  "100.100.100.200",
  "[fd00:ec2::254]",
  "fd00:ec2::254",
]);

const PROTECTED_LOOPBACK_PORTS = new Set([
  "22",
  "2375",
  "2376",
  "3306",
  "5432",
  "6379",
  "11434",
]);

function stripIpv6Brackets(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

function extractMappedIpv4(host: string): string | undefined {
  const bare = stripIpv6Brackets(host.toLowerCase());
  const dotted =
    /^(?:::ffff:|(?:0{1,4}:){5}ffff:)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/i.exec(bare);
  if (dotted) {
    const octets = [
      Number(dotted[1]),
      Number(dotted[2]),
      Number(dotted[3]),
      Number(dotted[4]),
    ];
    if (octets.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
      return octets.join(".");
    }
  }
  const hexPair = /^(?:::ffff:|(?:0{1,4}:){5}ffff:)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(bare);
  if (hexPair) {
    const hi = Number.parseInt(hexPair[1] ?? "0", 16);
    const lo = Number.parseInt(hexPair[2] ?? "0", 16);
    if (Number.isFinite(hi) && Number.isFinite(lo)) {
      return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    }
  }
  return undefined;
}

function isPrivateIpv4(host: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  if (a === 0) return true;
  if (a === 10) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

function isPrivateIpv6(host: string): boolean {
  const bare = stripIpv6Brackets(host.toLowerCase());
  if (!bare.includes(":")) return false;
  // IPv6 Unique Local Address (fc00::/7) and Link-Local (fe80::/10)
  return /^(?:f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):/i.test(bare);
}

function isLoopbackHost(host: string): boolean {
  const bare = stripIpv6Brackets(host.toLowerCase());
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    bare === "::1" ||
    bare === "::" ||
    /^(?:0{1,4}:){7}0{0,3}[01]$/.test(bare) ||
    host.startsWith("127.")
  );
}

function isCloudMetadataAddress(addr: string): boolean {
  const lower = stripIpv6Brackets(addr.toLowerCase());
  const mapped = extractMappedIpv4(lower) ?? lower;
  return (
    CLOUD_METADATA_HOSTS.has(lower) ||
    CLOUD_METADATA_HOSTS.has(mapped) ||
    mapped.startsWith("169.254.") ||
    lower.includes("a9fe:a9fe") ||
    lower === "fd00:ec2::254"
  );
}

export interface SafeUrlOptions {
  allowPrivateNetworks?: boolean;
  blockLoopback?: boolean;
  allowedEgressHosts?: readonly string[];
  dnsLookup?: (
    hostname: string,
  ) => Promise<ReadonlyArray<{ address: string; family: number }>>;
}

export function assertSafeExternalUrl(rawUrl: string, options?: SafeUrlOptions): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`Invalid external URL: "${rawUrl}"`);
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(
      `Blocked URL protocol "${parsed.protocol}" (only https:// or http:// permitted).`,
    );
  }

  if (parsed.username || parsed.password) {
    throw new Error("Blocked URL with embedded Basic Auth credentials.");
  }

  const rawHost = parsed.hostname.toLowerCase();
  const host = extractMappedIpv4(rawHost) ?? rawHost;
  const bareHost = stripIpv6Brackets(host);

  // Cloud instance metadata endpoints are unconditionally blocked in every environment.
  if (
    isCloudMetadataAddress(host) ||
    isCloudMetadataAddress(rawHost) ||
    isCloudMetadataAddress(bareHost) ||
    host.endsWith(".metadata.google.internal") ||
    rawHost.includes("169.254.169.254")
  ) {
    throw new Error(`Blocked SSRF request to cloud instance metadata endpoint (${rawHost}).`);
  }

  const allowPrivate =
    options?.allowPrivateNetworks ??
    ["1", "true", "yes"].includes(
      (process.env.ALLOW_PRIVATE_NETWORK_SOURCES ?? "").trim().toLowerCase(),
    );

  if (!allowPrivate && (isPrivateIpv4(host) || isPrivateIpv6(host))) {
    throw new Error(
      `Blocked SSRF request to private network address (${rawHost}). Set ALLOW_PRIVATE_NETWORK_SOURCES=true only for trusted internal endpoints.`,
    );
  }

  const blockAllLoopback =
    options?.blockLoopback ??
    ["1", "true", "yes"].includes((process.env.BLOCK_LOOPBACK_URLS ?? "").trim().toLowerCase());

  if (isLoopbackHost(host)) {
    if (blockAllLoopback) {
      throw new Error(`Blocked loopback URL (${rawHost}) under strict network policy.`);
    }
    const effectivePort = parsed.port || (parsed.protocol === "https:" ? "443" : "80");
    if (!allowPrivate && PROTECTED_LOOPBACK_PORTS.has(effectivePort)) {
      throw new Error(
        `Blocked SSRF request to protected local daemon port (${rawHost}:${effectivePort}).`,
      );
    }
  }

  const egressAllowlist =
    options?.allowedEgressHosts ?? parseAllowedEgressHosts(process.env.AGENT_ALLOWED_EGRESS_HOSTS);
  observeRunnerControl("outboundCheck", egressAllowlist.length ? "host-list" : "no-host-list");
  observeRunnerControl("privateNetworks", allowPrivate ? "allowed" : "restricted");
  observeRunnerControl("loopback", blockAllLoopback ? "blocked" : allowPrivate ? "allowed" : "port-check");
  if (
    egressAllowlist.length > 0 &&
    !isHostAllowedByEgressPolicy(host, egressAllowlist) &&
    !isHostAllowedByEgressPolicy(rawHost, egressAllowlist)
  ) {
    throw new Error(
      `Blocked outbound connection to unapproved egress host "${rawHost}" (not in AGENT_ALLOWED_EGRESS_HOSTS).`,
    );
  }

  return parsed;
}

/**
 * Validates both the URL string AND all DNS-resolved A/AAAA records for external hostnames,
 * blocking DNS-rebinding attacks where an external domain resolves to `169.254.169.254`,
 * RFC1918 private LAN IPs, or `127.0.0.1` / `::1`.
 */
export async function assertSafeResolvedUrl(
  rawUrl: string,
  options?: SafeUrlOptions,
): Promise<URL> {
  const parsed = assertSafeExternalUrl(rawUrl, options);
  const rawHost = stripIpv6Brackets(parsed.hostname.toLowerCase());

  // Literal IPs and explicit localhost were already checked synchronously above.
  if (net.isIP(rawHost) !== 0 || isLoopbackHost(rawHost)) {
    return parsed;
  }

  const allowPrivate =
    options?.allowPrivateNetworks ??
    ["1", "true", "yes"].includes(
      (process.env.ALLOW_PRIVATE_NETWORK_SOURCES ?? "").trim().toLowerCase(),
    );

  const lookupFn =
    options?.dnsLookup ??
    ((hostname: string) => dns.promises.lookup(hostname, { all: true, verbatim: true }));

  const records = await lookupFn(rawHost);
  if (!records || records.length === 0) {
    throw new Error(`DNS resolution returned zero addresses for "${rawHost}".`);
  }

  for (const rec of records) {
    const rawAddr = stripIpv6Brackets((rec.address ?? "").trim().toLowerCase());
    const normalizedIp = extractMappedIpv4(rawAddr) ?? rawAddr;
    if (isCloudMetadataAddress(normalizedIp) || isCloudMetadataAddress(rawAddr)) {
      throw new Error(
        `Blocked DNS-rebinding SSRF to cloud metadata IP (${rec.address}) via "${rawHost}".`,
      );
    }
    if (!allowPrivate && (isPrivateIpv4(normalizedIp) || isPrivateIpv6(rawAddr))) {
      throw new Error(
        `Blocked DNS-rebinding SSRF to private network IP (${rec.address}) via "${rawHost}".`,
      );
    }
    if (!allowPrivate && isLoopbackHost(normalizedIp)) {
      throw new Error(
        `Blocked DNS-rebinding SSRF to loopback IP (${rec.address}) via external domain "${rawHost}".`,
      );
    }
  }

  return parsed;
}

export interface SafeFetchOptions extends SafeUrlOptions {
  fetchImpl?: typeof fetch;
  maxRedirects?: number;
}

/**
 * Performs an outbound HTTP(S) fetch with pre-flight DNS IP validation and manual redirect
 * hop inspection (re-validating every `30x` `Location` target and stripping cross-origin
 * `Authorization` headers before following).
 */
export async function safeExternalFetch(
  rawUrl: string,
  init?: RequestInit,
  options?: SafeFetchOptions,
): Promise<Response> {
  const fetchFn = options?.fetchImpl ?? fetch;
  const maxRedirects = options?.maxRedirects ?? 5;
  const skipLiveDns = Boolean(options?.fetchImpl && !options?.dnsLookup);

  const validateHop = async (candidateUrl: string): Promise<URL> =>
    skipLiveDns
      ? assertSafeExternalUrl(candidateUrl, options)
      : assertSafeResolvedUrl(candidateUrl, options);

  const initialUrl = await validateHop(rawUrl);
  let currentUrl = initialUrl;
  let currentMethod = (init?.method ?? "GET").toUpperCase();
  let currentBody = init?.body;
  const baseHeaders = new Headers(init?.headers);

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const resp = await fetchFn(currentUrl.toString(), {
      ...init,
      method: currentMethod,
      body: currentBody,
      headers: baseHeaders,
      redirect: "manual",
    });

    const isRedirect =
      resp.status === 301 ||
      resp.status === 302 ||
      resp.status === 303 ||
      resp.status === 307 ||
      resp.status === 308;
    const location = resp.headers.get("location")?.trim();

    if (!isRedirect || !location) {
      return resp;
    }

    if (hop === maxRedirects) {
      throw new Error(`Exceeded maximum redirect hops (${maxRedirects}) fetching "${initialUrl.origin}".`);
    }

    const resolvedNext = new URL(location, currentUrl).toString();
    const nextUrl = await validateHop(resolvedNext);
    if (nextUrl.origin !== initialUrl.origin) {
      baseHeaders.delete("authorization");
      baseHeaders.delete("cookie");
    }
    if (
      resp.status === 303 ||
      ((resp.status === 301 || resp.status === 302) && currentMethod === "POST")
    ) {
      currentMethod = "GET";
      currentBody = undefined;
      baseHeaders.delete("content-type");
    }
    currentUrl = nextUrl;
  }

  throw new Error(`Unexpected redirect loop fetching "${initialUrl.origin}".`);
}
