# True Team Multiplayer (`Team & Playbook` at `/team`)

<p align="center">
  <img src="assets/dashboard-preview.svg" alt="LiftOff Shared Multiplayer Team Workspace Preview" width="100%" />
</p>

When someone shares a **Claude Artifact** and a teammate clicks **"Remix / Edit"**, Claude forks a **disconnected personal copy** in their private chat—within days, 4 teammates have 4 out-of-sync links with stale numbers, and nobody sees anyone else's work.

LiftOff is built for **True 3-Way Multiplayer (Teammate A + Teammate B + Always-On AI Agent)**—100% inside the web browser with **zero code, zero terminal, and zero extra AI seats required for viewers**.

---

## 1. Invite Teammates & Assign Clear Roles in the Browser (`/team`)

Open your Web Dashboard and click **`Team & Playbook`** in the top bar:

| Role | Who It's For | What They Can Do in the Browser |
|---|---|---|
| **Owner / Admin** (`admin`) | Team Lead / Creator | Everything below + invite/remove teammates and pause/add/remove agents. |
| **Editor** (`editor`) | Growth Managers, Ops Leads, On-Call Teammates | Claim/assign `@teammate` owners, override priorities, teach AI rules, edit the **Shared Playbook**, customize the **Shared View**, and click **Trigger Run Now**. |
| **Viewer** (`viewer`) | Executives, Cross-Functional Partners, Clients | Read-only access to the live workspace, 90-day snapshot history, and CSV exports—**even if they don't pay for a Claude/ChatGPT seat!** |

---

## 2. Live `@Teammate` Assignments & `"Assigned to Me"` Queue

- On any signal (`/items/:id`)—or in 1 click on the **Growth & Funnel Kanban Board**—an Editor clicks **Claim** or assigns `alex@company.com`.
- Every teammate immediately sees the updated owner and audit note in the **Live Team Activity Feed**.
- Tomorrow morning's scheduled AI run reads every teammate's assignments and dispositions automatically—so it never re-nags about handled items and learns from human overrides.
- Check **`Assigned to me`** on **Items Explorer** (`/items?mine=1`) to focus strictly on your own action items.

---

## 3. Shared Playbook & Shared View Studio (With 1-Click Version Rollback)

- **Shared Team Playbook (`RUBRIC.md` in the Browser):** Any Editor can update plain-English instructions right on `/team` (e.g. *"Ignore Brand Search CPA spikes during our holiday promo; flag untouched enterprise HubSpot leads >2h as Critical"*). Saved durably to cloud storage (`multiplayer/playbook.json`) with full version history—takes effect automatically on the very next cloud run with zero redeploys, and any prior version can be restored in **1 click**.
- **Shared Dashboard View Studio (`#view-studio`):** Switch everyone's home view (`/`) in 1 click to the **Growth & Funnel Kanban Board** or **Executive & Client Morning Scorecard**, OR type a plain-English customization (*"Highlight Critical items in coral red and group by source"*). Unlike forked chat Artifacts, updates go live on your team's **single shared URL**—with **1-click Undo / Version Restore** if anyone wants to roll back!
