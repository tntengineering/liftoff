import type { CliProvider } from "../config.ts";
import type {
  AuthCheckResult,
  StructuredExecutionRequest,
  SubscriptionCliExecutor,
  WorkspaceExecutionRequest,
  WorkspaceExecutionResult,
} from "./executor.ts";

export interface CliFailoverEvent {
  fromCli: CliProvider;
  toCli: CliProvider;
  reason: string;
  occurredAt: string;
}

const FAILOVER_ELIGIBLE_ERROR_RE =
  /(rate[\s_-]?limit|quota|usage\s+limit|limit\s+reached|429|529|overloaded|capacity|try\s+again\s+in|billing\s+hard\s+limit|not\s+authenticated|not\s+logged\s+in|oauth|expired|timed?\s*out|econnrefused|fetch\s+failed|502|503|504)/i;

/**
 * Determines whether a CLI execution failure is caused by a subscription rate-limit window,
 * provider capacity outage, or expired auth session—making it safe and desirable to fail over
 * to the user's configured backup CLI (`AGENT_FALLBACK_CLIS`).
 */
export function isFailoverEligibleError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return FAILOVER_ELIGIBLE_ERROR_RE.test(msg);
}

/**
 * Wraps any `SubscriptionCliExecutor` with automatic, ordered subscription & open-source model
 * failover (`claude -> codex -> gemini -> ollama`, etc.).
 *
 * - Sticks to the primary CLI whenever healthy.
 * - If the primary CLI's OAuth session expired or hits a 5-hour/weekly usage cap mid-run,
 *   automatically promotes the first authenticated fallback CLI for the remainder of the run
 *   and records transparent `CliFailoverEvent` telemetry for run metrics & Watchdog alerts.
 */
export class FailoverSubscriptionCliExecutor implements SubscriptionCliExecutor {
  private readonly inner: SubscriptionCliExecutor;
  private readonly primaryCli: CliProvider;
  private readonly fallbackClis: CliProvider[];
  private activeCli: CliProvider;
  private readonly failedClis = new Set<CliProvider>();
  private readonly events: CliFailoverEvent[] = [];

  constructor(opts: {
    inner: SubscriptionCliExecutor;
    primaryCli: CliProvider;
    fallbackClis: CliProvider[];
  }) {
    this.inner = opts.inner;
    this.primaryCli = opts.primaryCli;
    this.fallbackClis = opts.fallbackClis.filter((c) => c !== opts.primaryCli);
    this.activeCli = opts.primaryCli;
  }

  get effectiveCli(): CliProvider {
    return this.activeCli;
  }

  get failoverEvents(): readonly CliFailoverEvent[] {
    return this.events;
  }

  private buildCandidateChain(requestedCli: CliProvider): CliProvider[] {
    // Only apply configured fallback chain when running the agent's primary CLI
    if (requestedCli !== this.primaryCli) {
      return [requestedCli];
    }
    const ordered: CliProvider[] = [];
    if (!this.failedClis.has(this.activeCli)) {
      ordered.push(this.activeCli);
    }
    for (const candidate of [this.primaryCli, ...this.fallbackClis]) {
      if (!this.failedClis.has(candidate) && !ordered.includes(candidate)) {
        ordered.push(candidate);
      }
    }
    return ordered.length > 0 ? ordered : [this.activeCli];
  }

  async checkAuthStatus(cli: CliProvider): Promise<AuthCheckResult> {
    const primaryRes = await this.inner.checkAuthStatus(cli);
    if (primaryRes.authenticated || cli !== this.primaryCli || this.fallbackClis.length === 0) {
      return primaryRes;
    }

    this.failedClis.add(cli);

    for (const candidate of this.fallbackClis) {
      const fbAuth = await this.inner.checkAuthStatus(candidate);
      if (fbAuth.authenticated) {
        this.activeCli = candidate;
        this.events.push({
          fromCli: cli,
          toCli: candidate,
          reason: `Primary CLI "${cli}" not authenticated (${primaryRes.detail})`,
          occurredAt: new Date().toISOString(),
        });
        return {
          cli: candidate,
          authenticated: true,
          detail: `Failed over from ${cli} -> ${candidate} (${fbAuth.detail})`,
          loginHint: primaryRes.loginHint,
        };
      }
    }

    return primaryRes;
  }

  async executeStructured(req: StructuredExecutionRequest): Promise<unknown> {
    const chain = this.buildCandidateChain(req.cli);
    let lastError: unknown;

    for (let idx = 0; idx < chain.length; idx++) {
      const candidate = chain[idx]!;
      if (idx > 0) {
        const auth = await this.inner.checkAuthStatus(candidate);
        if (!auth.authenticated) continue;
      }
      try {
        const out = await this.inner.executeStructured({
          ...req,
          cli: candidate,
          // Drop provider-specific model override when failing over to a different engine family
          model: candidate === req.cli ? req.model : undefined,
        });
        if (candidate !== req.cli && this.activeCli !== candidate) {
          this.activeCli = candidate;
        }
        return out;
      } catch (err) {
        lastError = err;
        const canFailover = idx < chain.length - 1 && isFailoverEligibleError(err);
        if (!canFailover) {
          throw err;
        }
        this.failedClis.add(candidate);
        const nextCli = chain[idx + 1]!;
        const reason = err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200);
        this.events.push({
          fromCli: candidate,
          toCli: nextCli,
          reason,
          occurredAt: new Date().toISOString(),
        });
        this.activeCli = nextCli;
      }
    }

    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  async executeWorkspaceAgent(req: WorkspaceExecutionRequest): Promise<WorkspaceExecutionResult> {
    const chain = this.buildCandidateChain(req.cli);
    let lastError: unknown;

    for (let idx = 0; idx < chain.length; idx++) {
      const candidate = chain[idx]!;
      if (idx > 0) {
        const auth = await this.inner.checkAuthStatus(candidate);
        if (!auth.authenticated) continue;
      }
      try {
        const out = await this.inner.executeWorkspaceAgent({
          ...req,
          cli: candidate,
          model: candidate === req.cli ? req.model : undefined,
        });
        if (candidate !== req.cli && this.activeCli !== candidate) {
          this.activeCli = candidate;
        }
        return out;
      } catch (err) {
        lastError = err;
        const canFailover = idx < chain.length - 1 && isFailoverEligibleError(err);
        if (!canFailover) {
          throw err;
        }
        this.failedClis.add(candidate);
        const nextCli = chain[idx + 1]!;
        const reason = err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200);
        this.events.push({
          fromCli: candidate,
          toCli: nextCli,
          reason,
          occurredAt: new Date().toISOString(),
        });
        this.activeCli = nextCli;
      }
    }

    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }
}
