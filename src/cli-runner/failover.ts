import {
  type ContinuationCheckpoint,
  injectContinuationIntoPrompt,
  snapshotWorkspaceFiles,
} from "../agent/continuation.ts";
import type { CliProvider } from "../config.ts";
import { type AccountCandidateTarget, formatAccountTarget } from "./accounts.ts";
import {
  type AuthCheckResult,
  CliExecutionError,
  type StructuredExecutionRequest,
  type SubscriptionCliExecutor,
  type WorkspaceExecutionRequest,
  type WorkspaceExecutionResult,
} from "./executor.ts";

export interface CliFailoverEvent {
  fromCli: CliProvider;
  fromAccountProfile?: string;
  toCli: CliProvider;
  toAccountProfile?: string;
  reason: string;
  rescuedPartialChars?: number;
  occurredAt: string;
}

const FAILOVER_ELIGIBLE_ERROR_RE =
  /(rate[\s_-]?limit|quota|usage\s+(?:limit|cap)|limit\s+(?:reached|resets)|hit\s+your\s+(?:[\w-]+\s+){0,4}limit|(?:spend|session|weekly|daily|monthly|5-hour|five-hour|plan)\s+limit|out\s+of\s+credits|insufficient\s+credits|resource_exhausted|429|529|overloaded|capacity|try\s+again\s+(?:in|at|after)|billing\s+hard\s+limit|not\s+authenticated|not\s+logged\s+in|oauth|expired|timed?\s*out|econnrefused|fetch\s+failed|502|503|504)/i;

const STDOUT_EXPLICIT_LIMIT_RE =
  /(rate[\s_-]?limit(?:ed|s)?|quota\s+exceeded|usage\s+(?:limit|cap)|limit\s+(?:reached|resets)|hit\s+your\s+(?:[\w-]+\s+){0,4}limit|(?:spend|session|weekly|daily|monthly|5-hour|five-hour|plan)\s+limit|out\s+of\s+credits|insufficient\s+credits|resource_exhausted|billing\s+hard\s+limit)/i;

/**
 * Determines whether a CLI execution failure is caused by a subscription rate-limit window,
 * credit exhaustion, provider capacity outage, or expired auth session, making it safe to switch
 * to another account on the same model (`codex:seat2`) or another model (`claude`, `gemini`, `ollama`).
 */
export function isFailoverEligibleError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  if (FAILOVER_ELIGIBLE_ERROR_RE.test(msg)) {
    return true;
  }
  if (err instanceof CliExecutionError) {
    if (err.stderr && FAILOVER_ELIGIBLE_ERROR_RE.test(err.stderr)) {
      return true;
    }
    const stdoutTail = err.partialStdout.slice(-2_000);
    if (stdoutTail && STDOUT_EXPLICIT_LIMIT_RE.test(stdoutTail)) {
      return true;
    }
  }
  return false;
}

function targetKey(t: AccountCandidateTarget): string {
  return `${t.cli}:${t.accountProfile ?? ""}`;
}

/**
 * Wraps any `SubscriptionCliExecutor` with automatic multi-account AND multi-model failover:
 * - Same-model account pool: `codex:work -> codex:personal` or `claude:seat1 -> claude:seat2`
 * - Cross-model failover: `codex -> claude -> gemini -> ollama`
 * - Mid-task working-state preservation: rescues partial stdout + workspace files touched by the
 *   exhausted session and injects a Continuation Handoff into the next account's prompt!
 */
export class FailoverSubscriptionCliExecutor implements SubscriptionCliExecutor {
  private readonly inner: SubscriptionCliExecutor;
  private readonly primaryTarget: AccountCandidateTarget;
  private readonly fallbackTargets: AccountCandidateTarget[];
  private activeTarget: AccountCandidateTarget;
  private readonly failedKeys = new Set<string>();
  private readonly events: CliFailoverEvent[] = [];

  constructor(opts: {
    inner: SubscriptionCliExecutor;
    primaryCli: CliProvider;
    primaryAccountProfile?: string;
    fallbackClis?: CliProvider[];
    fallbackTargets?: AccountCandidateTarget[];
  }) {
    this.inner = opts.inner;
    this.primaryTarget = {
      cli: opts.primaryCli,
      accountProfile: opts.primaryAccountProfile,
    };
    const rawFallbacks: AccountCandidateTarget[] =
      opts.fallbackTargets && opts.fallbackTargets.length > 0
        ? opts.fallbackTargets
        : (opts.fallbackClis ?? []).map((c) => ({ cli: c }));
    this.fallbackTargets = rawFallbacks.filter(
      (t) => targetKey(t) !== targetKey(this.primaryTarget),
    );
    this.activeTarget = this.primaryTarget;
  }

  get effectiveCli(): CliProvider {
    return this.activeTarget.cli;
  }

  get effectiveTargetLabel(): string {
    return formatAccountTarget(this.activeTarget);
  }

  get failoverEvents(): readonly CliFailoverEvent[] {
    return this.events;
  }

  private buildCandidateChain(
    requestedCli: CliProvider,
    requestedProfile?: string,
  ): AccountCandidateTarget[] {
    if (requestedCli !== this.primaryTarget.cli) {
      return [{ cli: requestedCli, accountProfile: requestedProfile }];
    }
    const ordered: AccountCandidateTarget[] = [];
    const seen = new Set<string>();

    const pushIfHealthy = (t: AccountCandidateTarget) => {
      const k = targetKey(t);
      if (!this.failedKeys.has(k) && !seen.has(k)) {
        seen.add(k);
        ordered.push(t);
      }
    };

    pushIfHealthy(this.activeTarget);
    pushIfHealthy(this.primaryTarget);
    for (const fb of this.fallbackTargets) {
      pushIfHealthy(fb);
    }
    return ordered.length > 0 ? ordered : [this.activeTarget];
  }

  async checkAuthStatus(cli: CliProvider, accountProfile?: string): Promise<AuthCheckResult> {
    const prof =
      accountProfile ?? (cli === this.primaryTarget.cli ? this.primaryTarget.accountProfile : undefined);
    const primaryRes = await this.inner.checkAuthStatus(cli, prof);
    if (
      primaryRes.authenticated ||
      cli !== this.primaryTarget.cli ||
      this.fallbackTargets.length === 0
    ) {
      return primaryRes;
    }

    this.failedKeys.add(targetKey({ cli, accountProfile: prof }));

    for (const candidate of this.fallbackTargets) {
      const fbAuth = await this.inner.checkAuthStatus(candidate.cli, candidate.accountProfile);
      if (fbAuth.authenticated) {
        this.activeTarget = candidate;
        this.events.push({
          fromCli: cli,
          fromAccountProfile: prof,
          toCli: candidate.cli,
          toAccountProfile: candidate.accountProfile,
          reason: `Primary "${formatAccountTarget({ cli, accountProfile: prof })}" not authenticated (${primaryRes.detail})`,
          occurredAt: new Date().toISOString(),
        });
        return {
          cli: candidate.cli,
          accountProfile: candidate.accountProfile,
          authenticated: true,
          detail: `Failed over from ${formatAccountTarget({ cli, accountProfile: prof })} -> ${formatAccountTarget(candidate)} (${fbAuth.detail})`,
          loginHint: primaryRes.loginHint,
        };
      }
    }

    return primaryRes;
  }

  async executeStructured(req: StructuredExecutionRequest): Promise<unknown> {
    const chain = this.buildCandidateChain(req.cli, req.accountProfile);
    let lastError: unknown;
    let pendingFrom: { target: AccountCandidateTarget; reason: string } | null = null;

    for (let idx = 0; idx < chain.length; idx++) {
      const candidate = chain[idx]!;
      if (idx > 0) {
        const auth = await this.inner.checkAuthStatus(candidate.cli, candidate.accountProfile);
        if (!auth.authenticated) {
          this.failedKeys.add(targetKey(candidate));
          continue;
        }
      }
      if (pendingFrom) {
        this.events.push({
          fromCli: pendingFrom.target.cli,
          fromAccountProfile: pendingFrom.target.accountProfile,
          toCli: candidate.cli,
          toAccountProfile: candidate.accountProfile,
          reason: pendingFrom.reason,
          occurredAt: new Date().toISOString(),
        });
        pendingFrom = null;
      }
      try {
        const out = await this.inner.executeStructured({
          ...req,
          cli: candidate.cli,
          accountProfile: candidate.accountProfile,
          // Preserve model name when switching to a second account on the SAME CLI (e.g. gpt-5-codex on codex:seat2)!
          model: candidate.cli === req.cli ? req.model : undefined,
        });
        this.activeTarget = candidate;
        return out;
      } catch (err) {
        lastError = err;
        const canFailover = idx < chain.length - 1 && isFailoverEligibleError(err);
        if (!canFailover) {
          throw err;
        }
        this.failedKeys.add(targetKey(candidate));
        const reason = err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200);
        pendingFrom = { target: candidate, reason };
      }
    }

    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  async executeWorkspaceAgent(req: WorkspaceExecutionRequest): Promise<WorkspaceExecutionResult> {
    const chain = this.buildCandidateChain(req.cli, req.accountProfile);
    let lastError: unknown;
    let promptForCurrentAttempt = req.prompt;
    const startedMs = Date.now();
    const accumulatedPartials: string[] = [];
    let pendingFrom: {
      target: AccountCandidateTarget;
      reason: string;
      rescuedChars: number;
    } | null = null;

    for (let idx = 0; idx < chain.length; idx++) {
      const candidate = chain[idx]!;
      if (idx > 0) {
        const auth = await this.inner.checkAuthStatus(candidate.cli, candidate.accountProfile);
        if (!auth.authenticated) {
          this.failedKeys.add(targetKey(candidate));
          continue;
        }
      }
      if (pendingFrom) {
        this.events.push({
          fromCli: pendingFrom.target.cli,
          fromAccountProfile: pendingFrom.target.accountProfile,
          toCli: candidate.cli,
          toAccountProfile: candidate.accountProfile,
          reason: pendingFrom.reason,
          rescuedPartialChars: pendingFrom.rescuedChars,
          occurredAt: new Date().toISOString(),
        });
        pendingFrom = null;
      }
      try {
        const out = await this.inner.executeWorkspaceAgent({
          ...req,
          cli: candidate.cli,
          accountProfile: candidate.accountProfile,
          prompt: promptForCurrentAttempt,
          // Keep model when switching accounts on the SAME provider; clear across different providers
          model: candidate.cli === req.cli ? req.model : undefined,
        });
        this.activeTarget = candidate;
        return out;
      } catch (err) {
        lastError = err;
        const canFailover = idx < chain.length - 1 && isFailoverEligibleError(err);
        if (!canFailover) {
          throw err;
        }
        this.failedKeys.add(targetKey(candidate));
        const reason = err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200);
        const partialStdout = err instanceof CliExecutionError ? err.partialStdout.trim() : "";
        if (partialStdout.length > 0) {
          accumulatedPartials.push(`[${formatAccountTarget(candidate)}] ${partialStdout}`);
        }
        const combinedRescued = accumulatedPartials.join("\n\n");
        const modifiedFiles = snapshotWorkspaceFiles(req.workspaceDir, startedMs);

        // Build mid-task Continuation Handoff so the next account/model picks up right where prior session(s) ran out of usage!
        const inlineCheckpoint: ContinuationCheckpoint = {
          interruptedRunId: "in-flight-failover",
          interruptedAt: new Date().toISOString(),
          fromCli: candidate.cli,
          fromAccountProfile: candidate.accountProfile,
          failureReason: reason,
          evaluatedItemsCount: 0,
          cachedStepsCount: 0,
          modifiedWorkspaceFiles: modifiedFiles,
          rescuedPartialOutput: combinedRescued,
        };
        promptForCurrentAttempt = injectContinuationIntoPrompt(inlineCheckpoint, req.prompt);
        pendingFrom = { target: candidate, reason, rescuedChars: combinedRescued.length };
      }
    }

    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }
}
