/**
 * Outbound URL and SSRF firewall protecting autonomous runs from cloud instance metadata
 * exfiltration (169.254.169.254, metadata.google.internal, fd00:ec2::254), internal RFC1918
 * lateral movement, and local daemon control-plane ports (Ollama 11434, Docker 2375).
 */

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

export interface SafeUrlOptions {
  allowPrivateNetworks?: boolean;
  blockLoopback?: boolean;
  allowedEgressHosts?: readonly string[];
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
    CLOUD_METADATA_HOSTS.has(host) ||
    CLOUD_METADATA_HOSTS.has(rawHost) ||
    CLOUD_METADATA_HOSTS.has(bareHost) ||
    host.startsWith("169.254.") ||
    host.endsWith(".metadata.google.internal") ||
    rawHost.includes("a9fe:a9fe") ||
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
