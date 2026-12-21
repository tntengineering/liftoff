/**
 * Secret scrubbing and publication gate scanner.
 *
 * Defense-in-depth approach inspired by production operations at TNT Growth:
 * 1. Inbound external data has URL tokens and API keys scrubbed immediately upon collection.
 * 2. Outbound SQLite databases, JSON payloads, and HTML reports are scanned before publication
 *    to ensure zero credentials ever reach object storage or the UI.
 */

const registeredSecrets = new Set<string>();

export function registerRuntimeSecrets(secrets: Iterable<string>): void {
  for (const raw of secrets) {
    const trimmed = raw.trim();
    if (trimmed.length >= 8) {
      registeredSecrets.add(trimmed);
    }
  }
}

export function clearRegisteredSecretsForTests(): void {
  registeredSecrets.clear();
}

const SECRET_PATTERNS: ReadonlyArray<{ name: string; regex: RegExp }> = [
  {
    name: "PEM private key",
    regex: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----/g,
  },
  {
    name: "Anthropic / OpenAI API key",
    regex: /\bsk-(?:ant-api\d{2}-|proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b/g,
  },
  {
    name: "GitHub token",
    regex: /\b(?:ghp_[A-Za-z0-9]{30,}|gho_[A-Za-z0-9]{30,}|ghs_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})\b/g,
  },
  {
    name: "Slack token",
    regex: /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/g,
  },
  {
    name: "ClickUp / Linear / Synter API key",
    regex: /\b(?:pk_\d+_[A-Za-z0-9]{24,}|lin_api_[A-Za-z0-9]{28,}|syn_[A-Za-z0-9_-]{16,})\b/g,
  },
  {
    name: "AWS Access Key ID",
    regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  },
  {
    name: "Azure Storage AccountKey",
    regex: /\bAccountKey=[A-Za-z0-9+/]{40,}={0,2}/gi,
  },
  {
    name: "DigitalOcean / HubSpot / Stripe API token",
    regex: /\b(?:dop_v1_[a-f0-9]{64}|doo_v1_[a-f0-9]{64}|pat-(?:na1|eu1)-[0-9a-f-]{32,}|rk_(?:live|test)_[A-Za-z0-9]{20,})\b/g,
  },
  {
    name: "Google OAuth / API key",
    regex: /\b(?:ya29\.[A-Za-z0-9_-]{24,}|AIza[0-9A-Za-z_-]{35})\b/g,
  },
  {
    name: "Authorization Bearer token",
    regex: /\bBearer\s+[A-Za-z0-9._~+/=-]{24,}\b/gi,
  },
  {
    name: "Slack or Discord incoming webhook URL",
    regex:
      /https:\/\/(?:hooks\.slack\.com\/services\/T[A-Z0-9]+\/B[A-Z0-9]+\/[A-Za-z0-9]+|(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[A-Za-z0-9_-]{24,})/gi,
  },
  {
    name: "Signed JWT token",
    regex: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{16,}\b/g,
  },
];

const URL_QUERY_SECRET_REGEX =
  /([?&](?:token|access_token|api_key|apikey|key|secret|password|sig|signature|x-amz-signature)=)([^&#\s"']+)/gi;

const BASIC_AUTH_URL_REGEX =
  /((?:https?|postgresql|postgres|mysql|mariadb|mongodb(?:\+srv)?|redis|rediss|libsql):\/\/[^/\s:@]*:)([^@\s/]+)(@)/gi;

/**
 * Redacts known secret formats, URL query tokens, and registered runtime env secrets from text.
 */
export function scrubSecrets(input: string): string {
  if (!input) return input;
  let out = input;

  for (const secret of registeredSecrets) {
    if (out.includes(secret)) {
      out = out.split(secret).join("[REDACTED_SECRET]");
    }
  }

  URL_QUERY_SECRET_REGEX.lastIndex = 0;
  out = out.replace(URL_QUERY_SECRET_REGEX, "$1[REDACTED]");
  BASIC_AUTH_URL_REGEX.lastIndex = 0;
  out = out.replace(BASIC_AUTH_URL_REGEX, "$1[REDACTED]$3");

  for (const { regex } of SECRET_PATTERNS) {
    regex.lastIndex = 0;
    out = out.replace(regex, "[REDACTED]");
  }

  return out;
}

/**
 * Recursively scrubs strings inside arbitrary JSON-serializable values.
 */
export function scrubJsonValue<T>(value: T): T {
  if (typeof value === "string") {
    return scrubSecrets(value) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => scrubJsonValue(item)) as unknown as T;
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = scrubJsonValue(v);
    }
    return out as T;
  }
  return value;
}

export interface SecretFinding {
  kind: string;
  context: string;
}

/**
 * Scans text for unredacted secrets. Used as a hard publication gate prior to uploading
 * SQLite snapshots or HTML/JSON artifacts to cloud storage.
 */
export function scanForLeakedSecrets(text: string, label = "payload"): SecretFinding[] {
  const findings: SecretFinding[] = [];
  if (!text) return findings;

  for (const secret of registeredSecrets) {
    if (text.includes(secret)) {
      findings.push({
        kind: "Registered runtime secret value",
        context: label,
      });
    }
  }

  for (const { name, regex } of SECRET_PATTERNS) {
    regex.lastIndex = 0;
    if (regex.test(text)) {
      findings.push({
        kind: name,
        context: label,
      });
    }
  }

  URL_QUERY_SECRET_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = URL_QUERY_SECRET_REGEX.exec(text)) !== null) {
    const paramVal = match[2] ?? "";
    if (paramVal && !paramVal.includes("[REDACTED]") && paramVal.length >= 8) {
      findings.push({
        kind: "URL query credential parameter",
        context: label,
      });
      break;
    }
  }

  return findings;
}
