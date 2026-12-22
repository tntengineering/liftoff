import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  DEFAULT_OUTBOX_CONFIDENTIAL_TERMS,
  inspectExternalOutboxQuarantine,
  resolveOutboxQuarantinePolicy,
  stageQuarantinedOutboxAction,
} from "../src/security/outbox-quarantine.ts";
import {
  inspectSheetWriteFormulaSafety,
  rewriteRangeToDraftTab,
} from "../src/security/sheet-guard.ts";
import { AgentDatabase } from "../src/storage/db.ts";

describe("Wave 1: Spreadsheet Formula-Lock & Draft-Tab Guard", () => {
  it("rewrites quoted, unquoted, and standalone tab ranges idempotently to (Draft Preview)", () => {
    const finance = rewriteRangeToDraftTab("'Finance 2.0'!A2:F20");
    assert.equal(finance.originalTab, "Finance 2.0");
    assert.equal(finance.draftTab, "Finance 2.0 (Draft Preview)");
    assert.equal(finance.rewrittenRange, "'Finance 2.0 (Draft Preview)'!A2:F20");

    // Idempotent when called again on an already-rewritten draft preview range
    const financeAgain = rewriteRangeToDraftTab(finance.rewrittenRange);
    assert.equal(financeAgain.draftTab, "Finance 2.0 (Draft Preview)");
    assert.equal(financeAgain.rewrittenRange, "'Finance 2.0 (Draft Preview)'!A2:F20");

    const pacing = rewriteRangeToDraftTab("Pacing!B2:E10");
    assert.equal(pacing.originalTab, "Pacing");
    assert.equal(pacing.draftTab, "Pacing (Draft Preview)");
    assert.equal(pacing.rewrittenRange, "'Pacing (Draft Preview)'!B2:E10");

    const standalone = rewriteRangeToDraftTab("Sheet1");
    assert.equal(standalone.originalTab, "Sheet1");
    assert.equal(standalone.draftTab, "Sheet1 (Draft Preview)");
    assert.equal(standalone.rewrittenRange, "'Sheet1 (Draft Preview)'");
  });

  it("protects =SUMIFS and =XLOOKUP formulas in cell maps and preserves original formulas in draftTabPayload", () => {
    const inputPayload: Record<string, unknown> = {
      range: "'Finance 2.0'!A2:F20",
      cells: {
        B12: 98500,
        D4: "Manual Override",
        C5: 4200,
        C6: 5100,
      },
    };

    const result = inspectSheetWriteFormulaSafety({
      connectorId: "googlesheets",
      toolName: "update_cells",
      payload: inputPayload,
      existingCells: {
        B12: '=SUMIFS(B2:B11, A2:A11, "Paid")',
        D4: "=XLOOKUP(A4, Rates!A:A, Rates!B:B)",
        C5: 3900,
      },
    });

    assert.equal(result.isSpreadsheetWrite, true);
    assert.equal(result.originalRange, "'Finance 2.0'!A2:F20");
    assert.equal(result.draftPreviewRange, "'Finance 2.0 (Draft Preview)'!A2:F20");
    assert.deepEqual(result.formulaCellsProtected, [
      'B12 (=SUMIFS(B2:B11, A2:A11, "Paid"))',
      "D4 (=XLOOKUP(A4, Rates!A:A, Rates!B:B))",
    ]);
    assert.equal(result.valueCellsCount, 2);
    assert.equal(result.receiptSummary, "Blocked overwrite of 2 formula cell(s): B12, D4");

    const draftCells = result.draftTabPayload.cells as Record<string, unknown>;
    assert.equal(draftCells.B12, '=SUMIFS(B2:B11, A2:A11, "Paid")');
    assert.equal(draftCells.D4, "=XLOOKUP(A4, Rates!A:A, Rates!B:B)");
    assert.equal(draftCells.C5, 4200);
    assert.equal(draftCells.C6, 5100);
    assert.equal(result.draftTabPayload.range, "'Finance 2.0 (Draft Preview)'!A2:F20");

    // Input payload remains unmutated
    assert.equal((inputPayload.cells as Record<string, unknown>).B12, 98500);
    assert.equal(inputPayload.range, "'Finance 2.0'!A2:F20");
  });

  it("protects =SUMIFS and =XLOOKUP formulas in 2D grids with anchored A1 coordinates", () => {
    // Range starts at B2 -> row 0 is row 2, col 0 is col B:
    // (r=0, c=2) -> D2, (r=2, c=0) -> B4, (r=2, c=2) -> D4
    const existingGrid: unknown[][] = [
      [100, 200, "=XLOOKUP(A2, Tier!A:A, Tier!B:B)", 300],
      [150, 250, "=B3+C3", 400],
      ['=SUMIFS(B2:B3, A2:A3, "Active")', "=SUM(C2:C3)", 750, 800],
    ];

    const proposedGrid: unknown[][] = [
      [110, 210, "Static Tier", 310],
      [160, 260, "=B3+C3", 410],
      [9999, "=SUM(C2:C3)", 775, 825],
    ];

    const result = inspectSheetWriteFormulaSafety({
      connectorId: "sheets",
      toolName: "spreadsheets.values.update",
      payload: {
        range: "Pacing!B2:E4",
        values: proposedGrid,
      },
      existingGrid,
    });

    assert.equal(result.isSpreadsheetWrite, true);
    assert.equal(result.draftPreviewRange, "'Pacing (Draft Preview)'!B2:E4");
    assert.deepEqual(result.formulaCellsProtected, [
      "D2 (=XLOOKUP(A2, Tier!A:A, Tier!B:B))",
      'B4 (=SUMIFS(B2:B3, A2:A3, "Active"))',
    ]);
    // 12 total cells in 3x4 grid minus 2 blocked formula overwrites = 10 staged cells
    assert.equal(result.valueCellsCount, 10);
    assert.equal(result.receiptSummary, "Blocked overwrite of 2 formula cell(s): D2, B4");

    const stagedGrid = result.draftTabPayload.values as unknown[][];
    assert.equal(stagedGrid[0]?.[2], "=XLOOKUP(A2, Tier!A:A, Tier!B:B)");
    assert.equal(stagedGrid[2]?.[0], '=SUMIFS(B2:B3, A2:A3, "Active")');
    assert.equal(stagedGrid[0]?.[0], 110);
    assert.equal(stagedGrid[1]?.[2], "=B3+C3");
    assert.equal(stagedGrid[2]?.[1], "=SUM(C2:C3)");
  });

  it("stages value-only writes across Google Sheets, Excel 365, Airtable, Smartsheet, and batchUpdate", () => {
    const cleanSheets = inspectSheetWriteFormulaSafety({
      connectorId: "googlesheets",
      toolName: "spreadsheets.values.update",
      payload: {
        range: "'Finance 2.0'!A2:D4",
        values: [
          ["Search", 1200, 48, 25],
          ["Social", 900, 30, 30],
          ["Display", 600, 15, 40],
        ],
      },
    });
    assert.equal(cleanSheets.isSpreadsheetWrite, true);
    assert.equal(cleanSheets.formulaCellsProtected.length, 0);
    assert.equal(cleanSheets.valueCellsCount, 12);
    assert.equal(
      cleanSheets.receiptSummary,
      "12 value cells staged in 'Finance 2.0 (Draft Preview)', 0 formulas touched",
    );

    const excelWrite = inspectSheetWriteFormulaSafety({
      connectorId: "excel",
      toolName: "update_range",
      payload: {
        sheetName: "Q4 Forecast",
        values: [
          [10, 20],
          [30, 40],
        ],
      },
    });
    assert.equal(excelWrite.isSpreadsheetWrite, true);
    assert.equal(excelWrite.draftTabPayload.sheetName, "Q4 Forecast (Draft Preview)");
    assert.equal(excelWrite.valueCellsCount, 4);

    const airtableWrite = inspectSheetWriteFormulaSafety({
      connectorId: "airtable",
      toolName: "update_records",
      payload: {
        tab: "Media Plan",
        records: [{ fields: { Channel: "Paid Search", Spend: 5000 } }],
      },
    });
    assert.equal(airtableWrite.isSpreadsheetWrite, true);
    assert.equal(airtableWrite.draftTabPayload.tab, "Media Plan (Draft Preview)");
    assert.equal(airtableWrite.valueCellsCount, 2);

    const smartsheetWrite = inspectSheetWriteFormulaSafety({
      connectorId: "smartsheet",
      toolName: "append_rows",
      payload: {
        sheetName: "Client Deliverables",
        rows: [{ cells: ["Audit", "Complete", "2026-12-21"] }],
      },
    });
    assert.equal(smartsheetWrite.isSpreadsheetWrite, true);
    assert.equal(
      smartsheetWrite.draftTabPayload.sheetName,
      "Client Deliverables (Draft Preview)",
    );
    assert.equal(smartsheetWrite.valueCellsCount, 3);

    const batchWrite = inspectSheetWriteFormulaSafety({
      toolName: "batchUpdate",
      payload: {
        data: [{ range: "Pacing!A2:B3", values: [[1, 2], [3, 4]] }],
      },
    });
    assert.equal(batchWrite.isSpreadsheetWrite, true);
    assert.equal(batchWrite.draftPreviewRange, "'Pacing (Draft Preview)'!A2:B3");
    assert.equal(batchWrite.valueCellsCount, 4);

    const readOnlyCall = inspectSheetWriteFormulaSafety({
      connectorId: "googlesheets",
      toolName: "spreadsheets.values.get",
      payload: { range: "Pacing!A1:D10" },
    });
    assert.equal(readOnlyCall.isSpreadsheetWrite, false);
  });
});

describe("Wave 2A: External Client Outbox Quarantine", () => {
  it("resolves internal domains from ORG_INTERNAL_DOMAINS or falls back to UI_ADMIN_EMAILS in agent.config.env", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-outbox-policy-"));
    try {
      fs.writeFileSync(
        path.join(tmpDir, "agent.config.env"),
        [
          'UI_ADMIN_EMAILS="Alice <alice@TNTGrowth.com>, ops@agency-hq.io"',
          'OUTBOX_CONFIDENTIAL_TERMS="project falcon, buyout"',
        ].join("\n"),
        "utf8",
      );

      const fallbackPolicy = resolveOutboxQuarantinePolicy(tmpDir, {
        ORG_INTERNAL_DOMAINS: "",
      });
      assert.deepEqual(fallbackPolicy.internalDomains, ["tntgrowth.com", "agency-hq.io"]);
      for (const defaultTerm of DEFAULT_OUTBOX_CONFIDENTIAL_TERMS) {
        assert.ok(fallbackPolicy.confidentialTerms.includes(defaultTerm));
      }
      assert.ok(fallbackPolicy.confidentialTerms.includes("project falcon"));
      assert.ok(fallbackPolicy.confidentialTerms.includes("buyout"));
      assert.equal(fallbackPolicy.quarantineExternalRecipients, true);

      const explicitPolicy = resolveOutboxQuarantinePolicy(tmpDir, {
        ORG_INTERNAL_DOMAINS: "tntgrowth.com, @company.com",
      });
      assert.deepEqual(explicitPolicy.internalDomains, ["tntgrowth.com", "company.com"]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("allows internal-only messages without confidential terms and quarantines external client recipients as Draft", () => {
    const policy = {
      internalDomains: ["tntgrowth.com"],
      confidentialTerms: [...DEFAULT_OUTBOX_CONFIDENTIAL_TERMS],
      quarantineExternalRecipients: true,
    };

    // 1. Purely internal email with clean copy -> allowed without quarantine
    const internalEmail = inspectExternalOutboxQuarantine({
      repoDir: "",
      connectorId: "gmail",
      toolName: "send_email",
      policyOverride: policy,
      payload: {
        to: "Alice Smith <alice@tntgrowth.com>, bob@tntgrowth.com",
        subject: "Daily Standup Notes",
        body: "Campaign pacing is on track for all Q4 accounts.",
      },
    });
    assert.equal(internalEmail.isOutboundCommunication, true);
    assert.equal(internalEmail.channelKind, "email");
    assert.deepEqual(internalEmail.internalRecipients, [
      "alice@tntgrowth.com",
      "bob@tntgrowth.com",
    ]);
    assert.deepEqual(internalEmail.externalRecipients, []);
    assert.equal(internalEmail.requiresQuarantine, false);
    assert.equal(internalEmail.badgeLabel, "INTERNAL TEAM");

    // 2. Mixed internal + external client domain across to/cc/bcc -> quarantined as Draft
    const externalEmail = inspectExternalOutboxQuarantine({
      repoDir: "",
      connectorId: "outlook",
      toolName: "send_mail",
      policyOverride: policy,
      payload: {
        to: "alice@tntgrowth.com",
        cc: "VP Marketing <vp@clientcorp.com>; cfo@clientcorp.com",
        subject: "Weekly Performance Recap",
        body: "Attached is your weekly ROAS summary.",
        sendImmediately: true,
      },
    });
    assert.equal(externalEmail.isOutboundCommunication, true);
    assert.equal(externalEmail.channelKind, "email");
    assert.deepEqual(externalEmail.internalRecipients, ["alice@tntgrowth.com"]);
    assert.deepEqual(externalEmail.externalRecipients, [
      "vp@clientcorp.com",
      "cfo@clientcorp.com",
    ]);
    assert.equal(externalEmail.requiresQuarantine, true);
    assert.equal(externalEmail.badgeLabel, "EXTERNAL CLIENT");
    assert.equal(externalEmail.draftOnlyPayload.isDraft, true);
    assert.equal(externalEmail.draftOnlyPayload.draft, true);
    assert.equal(externalEmail.draftOnlyPayload.status, "draft");
    assert.equal(externalEmail.draftOnlyPayload.sendImmediately, false);

    // 3. HubSpot sequence / CRM email to external contact -> crm-email quarantine
    const hubspotSeq = inspectExternalOutboxQuarantine({
      repoDir: "",
      connectorId: "hubspot",
      toolName: "enroll_in_sequence",
      policyOverride: policy,
      payload: {
        recipient: "lead@clientcorp.com",
        sequenceId: "seq-q4",
        subject: "Checking in on Q1 Growth Plan",
      },
    });
    assert.equal(hubspotSeq.channelKind, "crm-email");
    assert.equal(hubspotSeq.requiresQuarantine, true);
    assert.equal(hubspotSeq.badgeLabel, "EXTERNAL CLIENT");
    assert.equal(hubspotSeq.draftOnlyPayload.status, "draft");
  });

  it("quarantines Slack Connect (#ext-client, client-*, is_ext_shared) and confidential term leaks", () => {
    const policy = {
      internalDomains: ["tntgrowth.com"],
      confidentialTerms: [...DEFAULT_OUTBOX_CONFIDENTIAL_TERMS],
      quarantineExternalRecipients: true,
    };

    const extChannelName = inspectExternalOutboxQuarantine({
      repoDir: "",
      connectorId: "slack",
      toolName: "chat.postMessage",
      policyOverride: policy,
      payload: {
        channel: "#ext-client-acme",
        text: "Sharing the updated creative assets for review.",
      },
    });
    assert.equal(extChannelName.channelKind, "slack");
    assert.equal(extChannelName.isExternalSlackConnect, true);
    assert.equal(extChannelName.requiresQuarantine, true);
    assert.equal(extChannelName.badgeLabel, "EXTERNAL CLIENT");

    const extSharedFlag = inspectExternalOutboxQuarantine({
      repoDir: "",
      connectorId: "slack",
      toolName: "post_message",
      policyOverride: policy,
      payload: {
        channel: "C08SHARED99",
        is_ext_shared: true,
        text: "Hello from the growth pod!",
      },
    });
    assert.equal(extSharedFlag.isExternalSlackConnect, true);
    assert.equal(extSharedFlag.requiresQuarantine, true);
    assert.equal(extSharedFlag.badgeLabel, "EXTERNAL CLIENT");

    // Internal-only message that leaks "gross margin" and "internal only" -> CONFIDENTIAL TERM quarantine
    const confidentialInternal = inspectExternalOutboxQuarantine({
      repoDir: "",
      connectorId: "microsoft-teams",
      toolName: "send_message",
      policyOverride: policy,
      payload: {
        to: "analyst@tntgrowth.com",
        text: "[INTERNAL ONLY] Account gross margin dropped to 41% with high churn risk.",
      },
    });
    assert.equal(confidentialInternal.channelKind, "teams");
    assert.equal(confidentialInternal.requiresQuarantine, true);
    assert.equal(confidentialInternal.badgeLabel, "CONFIDENTIAL TERM");
    assert.ok(confidentialInternal.confidentialHits.includes("gross margin"));
    assert.ok(confidentialInternal.confidentialHits.includes("internal only"));
    assert.ok(confidentialInternal.confidentialHits.includes("churn risk"));
  });

  it("stages quarantined outbound actions in SQLite with EXTERNAL CLIENT badge and confidential warnings", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "liftoff-outbox-db-"));
    const dbPath = path.join(tmpDir, "agent.sqlite");
    try {
      const payload = {
        to: "CEO <ceo@clientcorp.com>",
        cc: "lead@tntgrowth.com",
        subject: "Q1 Retainer Proposal",
        body: "Note: internal only - our gross margin target is 58% after agency markup.",
      };

      const inspection = inspectExternalOutboxQuarantine({
        repoDir: tmpDir,
        connectorId: "gmail",
        toolName: "send_email",
        payload,
        policyOverride: {
          internalDomains: ["tntgrowth.com"],
          confidentialTerms: [...DEFAULT_OUTBOX_CONFIDENTIAL_TERMS],
          quarantineExternalRecipients: true,
        },
      });

      assert.equal(inspection.requiresQuarantine, true);
      assert.equal(inspection.badgeLabel, "EXTERNAL CLIENT");
      assert.deepEqual(inspection.externalRecipients, ["ceo@clientcorp.com"]);
      assert.ok(inspection.confidentialHits.includes("gross margin"));
      assert.ok(inspection.confidentialHits.includes("internal only"));
      assert.ok(inspection.confidentialHits.includes("agency markup"));

      const staged = stageQuarantinedOutboxAction({
        dbPath,
        actorEmail: "strategist@tntgrowth.com",
        runId: "run-wave2a-test",
        connectorId: "gmail",
        toolName: "send_email",
        payload,
        inspection,
      });

      assert.equal(staged.status, "pending");
      assert.equal(staged.runId, "run-wave2a-test");
      assert.equal(staged.payload.externalClientBadge, "EXTERNAL CLIENT");

      const quarantineMeta = staged.payload.outboxQuarantine as Record<string, unknown>;
      assert.ok(quarantineMeta);
      assert.equal(quarantineMeta.badgeLabel, "EXTERNAL CLIENT");
      assert.deepEqual(quarantineMeta.externalRecipients, ["ceo@clientcorp.com"]);

      const receipt = staged.payload.impactReceipt as {
        surfaceLabel: string;
        qaPassed: boolean;
        qaCriticalCount: number;
        beforeAfterLines: string[];
      };
      assert.equal(receipt.surfaceLabel, "EXTERNAL CLIENT");
      assert.equal(receipt.qaPassed, false);
      assert.equal(receipt.qaCriticalCount, 3);
      assert.ok(
        receipt.beforeAfterLines.some((l) => l.includes("ceo@clientcorp.com")),
      );
      assert.ok(
        receipt.beforeAfterLines.some(
          (l) => l.includes("gross margin") && l.includes("internal only"),
        ),
      );

      // Verify SQLite persistence and audit log
      const verifyDb = new AgentDatabase(dbPath, { readOnly: true });
      try {
        const pending = verifyDb.listStagedActions({ status: "pending" });
        assert.equal(pending.length, 1);
        assert.equal(pending[0]?.id, staged.id);
        assert.equal(pending[0]?.payload.externalClientBadge, "EXTERNAL CLIENT");
      } finally {
        verifyDb.close();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
