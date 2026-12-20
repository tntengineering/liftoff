import crypto from "node:crypto";
import type http from "node:http";
import { type AgentConfig, normalizeEmail } from "../config.ts";

export type TeamMemberRole = "admin" | "editor" | "viewer";

export interface ViewerContext {
  email: string;
  role: TeamMemberRole;
  isAdmin: boolean;
  canEdit: boolean;
  via: "iap" | "cloudflare-access" | "token" | "local-dev";
}

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.byteLength !== bufB.byteLength) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Returns true only for loopback sockets (`127.0.0.1`, `::1`, `::ffff:127.0.0.1`)
 * or synthetic in-memory unit-test requests without an attached network socket.
 */
export function isLoopbackRemoteAddress(remoteAddress: string | undefined): boolean {
  if (remoteAddress === undefined) {
    return true;
  }
  const clean = remoteAddress.trim().toLowerCase();
  if (!clean) {
    return false;
  }
  return (
    clean === "127.0.0.1" ||
    clean === "::1" ||
    clean === "::ffff:127.0.0.1" ||
    clean.startsWith("127.") ||
    clean.startsWith("::ffff:127.")
  );
}

function checkTokenHeader(authHeader: string | undefined, expectedToken: string): string | undefined {
  if (!authHeader) return undefined;
  const trimmed = authHeader.trim();
  if (trimmed.toLowerCase().startsWith("bearer ")) {
    const token = trimmed.slice(7).trim();
    if (constantTimeEquals(token, expectedToken)) {
      return "token-user@authenticated";
    }
    return undefined;
  }
  if (trimmed.toLowerCase().startsWith("basic ")) {
    try {
      const decoded = Buffer.from(trimmed.slice(6).trim(), "base64").toString("utf8");
      const sep = decoded.indexOf(":");
      const user = sep >= 0 ? decoded.slice(0, sep) : "operator";
      const pass = sep >= 0 ? decoded.slice(sep + 1) : decoded;
      if (constantTimeEquals(pass, expectedToken)) {
        return normalizeEmail(user) ?? "operator@authenticated";
      }
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function verifyProxyJwtAssertion(
  req: http.IncomingMessage,
  kind: "iap" | "cloudflare-access",
): boolean {
  const expectedAud =
    kind === "iap"
      ? (process.env.UI_IAP_AUDIENCE ?? "").trim()
      : (process.env.CLOUDFLARE_ACCESS_AUD ?? "").trim();
  const publicKeyPem = (process.env.UI_PROXY_JWT_PUBLIC_KEY ?? "").trim();

  if (!expectedAud && !publicKeyPem) {
    return true;
  }

  const headerName =
    kind === "iap" ? "x-goog-iap-jwt-assertion" : "cf-access-jwt-assertion";
  const rawJwtHeader = req.headers[headerName];
  const jwt = (Array.isArray(rawJwtHeader) ? rawJwtHeader[0] : rawJwtHeader)?.trim() ?? "";
  const parts = jwt.split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    return false;
  }

  try {
    const headerJson = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8")) as {
      alg?: string;
    };
    const payloadJson = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as {
      aud?: string | string[];
      exp?: number;
      nbf?: number;
    };
    const nowSec = Math.floor(Date.now() / 1000);
    if (typeof payloadJson.exp === "number" && nowSec > payloadJson.exp + 30) {
      return false;
    }
    if (typeof payloadJson.nbf === "number" && nowSec + 30 < payloadJson.nbf) {
      return false;
    }
    if (expectedAud) {
      const audList = Array.isArray(payloadJson.aud)
        ? payloadJson.aud
        : typeof payloadJson.aud === "string"
          ? [payloadJson.aud]
          : [];
      if (!audList.includes(expectedAud)) {
        return false;
      }
    }
    if (publicKeyPem) {
      const alg = (headerJson.alg ?? "").toUpperCase();
      const signingInput = `${parts[0]}.${parts[1]}`;
      const sigBuf = Buffer.from(parts[2], "base64url");
      if (alg === "ES256") {
        return crypto.verify(
          "sha256",
          Buffer.from(signingInput, "utf8"),
          { key: publicKeyPem, dsaEncoding: "ieee-p1363" },
          sigBuf,
        );
      }
      if (alg === "RS256") {
        return crypto.verify(
          "RSA-SHA256",
          Buffer.from(signingInput, "utf8"),
          publicKeyPem,
          sigBuf,
        );
      }
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolves the authenticated viewer from Google Cloud IAP, Cloudflare Access,
 * Bearer/Basic `UI_AUTH_TOKEN`, or loopback-only local development configuration.
 */
export function authenticateRequest(
  req: http.IncomingMessage,
  uiConfig: AgentConfig["ui"],
): ViewerContext | null {
  const isAdminEmail = (email: string, viaToken = false): boolean => {
    if (viaToken && uiConfig.adminEmails.size === 0) return true;
    if (uiConfig.adminEmails.size === 0 && uiConfig.authMode === "auto") return true;
    return uiConfig.adminEmails.has(email);
  };

  const buildCtx = (
    email: string,
    via: ViewerContext["via"],
    viaToken = false,
  ): ViewerContext => {
    const admin = isAdminEmail(email, viaToken);
    const role: TeamMemberRole = admin ? "admin" : "viewer";
    return {
      email,
      role,
      isAdmin: admin,
      canEdit: admin,
      via,
    };
  };

  const iapRaw = req.headers["x-goog-authenticated-user-email"];
  const iapHeader = Array.isArray(iapRaw) ? iapRaw[0] : iapRaw;

  if (uiConfig.authMode === "iap") {
    if (!verifyProxyJwtAssertion(req, "iap")) return null;
    const email = iapHeader ? normalizeEmail(iapHeader) : undefined;
    if (!email) return null;
    return buildCtx(email, "iap");
  }

  const cfRaw = req.headers["cf-access-authenticated-user-email"];
  const cfHeader = Array.isArray(cfRaw) ? cfRaw[0] : cfRaw;

  if (uiConfig.authMode === "cloudflare-access") {
    if (!verifyProxyJwtAssertion(req, "cloudflare-access")) return null;
    const email = cfHeader ? normalizeEmail(cfHeader) : undefined;
    if (!email) return null;
    return buildCtx(email, "cloudflare-access");
  }

  const authHeaderRaw = req.headers.authorization;
  const authHeader = Array.isArray(authHeaderRaw) ? authHeaderRaw[0] : authHeaderRaw;

  if (uiConfig.authMode === "token") {
    if (!uiConfig.authToken) return null;
    const tokenIdentity = checkTokenHeader(authHeader, uiConfig.authToken);
    if (!tokenIdentity) return null;
    return buildCtx(tokenIdentity, "token", true);
  }

  // "auto" mode:
  // 1. When UI_AUTH_TOKEN is configured, strictly require valid Bearer/Basic token (never allow
  //    spoofed proxy email headers or localDevEmail to bypass a configured token).
  if (uiConfig.authToken) {
    const tokenIdentity = checkTokenHeader(authHeader, uiConfig.authToken);
    if (tokenIdentity) {
      return buildCtx(tokenIdentity, "token", true);
    }
    return null;
  }

  // 2. Only accept proxy identity headers in "auto" mode when UI_TRUST_PROXY_HEADERS=true is explicitly set.
  const trustProxyHeaders = ["1", "true", "yes"].includes(
    (process.env.UI_TRUST_PROXY_HEADERS ?? "").trim().toLowerCase(),
  );
  if (trustProxyHeaders && iapHeader && verifyProxyJwtAssertion(req, "iap")) {
    const email = normalizeEmail(iapHeader);
    if (email) return buildCtx(email, "iap");
  }
  if (trustProxyHeaders && cfHeader && verifyProxyJwtAssertion(req, "cloudflare-access")) {
    const email = normalizeEmail(cfHeader);
    if (email) return buildCtx(email, "cloudflare-access");
  }

  // 3. Local development email fallback is strictly confined to loopback sockets (127.0.0.1 / ::1).
  if (uiConfig.localDevEmail && isLoopbackRemoteAddress(req.socket?.remoteAddress)) {
    return buildCtx(uiConfig.localDevEmail, "local-dev");
  }

  return null;
}
