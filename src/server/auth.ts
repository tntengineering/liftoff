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

/**
 * Resolves the authenticated viewer from Google Cloud IAP, Cloudflare Access,
 * Bearer/Basic `UI_AUTH_TOKEN`, or local development configuration.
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
    const email = iapHeader ? normalizeEmail(iapHeader) : undefined;
    if (!email) return null;
    return buildCtx(email, "iap");
  }

  const cfRaw = req.headers["cf-access-authenticated-user-email"];
  const cfHeader = Array.isArray(cfRaw) ? cfRaw[0] : cfRaw;

  if (uiConfig.authMode === "cloudflare-access") {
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

  // "auto" mode: try IAP -> Cloudflare Access -> Token -> Local Dev fallback
  if (iapHeader) {
    const email = normalizeEmail(iapHeader);
    if (email) return buildCtx(email, "iap");
  }
  if (cfHeader) {
    const email = normalizeEmail(cfHeader);
    if (email) return buildCtx(email, "cloudflare-access");
  }
  if (uiConfig.authToken) {
    const tokenIdentity = checkTokenHeader(authHeader, uiConfig.authToken);
    if (tokenIdentity) {
      return buildCtx(tokenIdentity, "token", true);
    }
  }
  if (uiConfig.localDevEmail) {
    return buildCtx(uiConfig.localDevEmail, "local-dev");
  }

  return null;
}
