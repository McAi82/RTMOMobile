// rtmo-mobile/src/lib/dueTime.ts
//
// Mirrors web/src/lib/dueTime.js — computes per-ticket due state and
// aggregates a violator's tickets into an overdue / court summary.

import type { Ticket } from "../types/api";

export type DueState =
  | "overdue"
  | "due_today"
  | "due_soon"
  | "ok"
  | "paid"
  | "unknown";

export const DUE_META: Record<
  DueState,
  { label: string; color: string; bg: string; text: string }
> = {
  overdue: { label: "Overdue", color: "#C8202F", bg: "#FBE7E9", text: "#C8202F" },
  due_today: { label: "Due today", color: "#C2541F", bg: "#FDF0E5", text: "#C2541F" },
  due_soon: { label: "Due soon", color: "#92600A", bg: "#FBF1DC", text: "#92600A" },
  ok: { label: "On time", color: "#1E8449", bg: "#E5F2EA", text: "#1E8449" },
  paid: { label: "Paid", color: "#1E8449", bg: "#E5F2EA", text: "#1E8449" },
  unknown: { label: "—", color: "#64748B", bg: "#EEF1F6", text: "#475569" },
};

/** Days the violator has to pay, starting from violation_datetime. */
const GRACE_DAYS = 30;

export interface DueResult {
  state: DueState;
  dueDate: Date | null;
  daysLeft: number | null;
}

export const getDueState = (ticket: Ticket | null | undefined): DueResult => {
  if (!ticket) return { state: "unknown", dueDate: null, daysLeft: null };

  if (ticket.status === "paid" || ticket.status === "dismissed") {
    return { state: "paid", dueDate: null, daysLeft: null };
  }

  const base =
    ticket.violation_datetime ||
    (ticket as any).created_at ||
    (ticket as any).issued_at;
  if (!base) return { state: "unknown", dueDate: null, daysLeft: null };

  const start = new Date(base);
  if (isNaN(start.getTime()))
    return { state: "unknown", dueDate: null, daysLeft: null };

  const due = new Date(start);
  due.setDate(due.getDate() + GRACE_DAYS);

  const now = Date.now();
  const diffMs = due.getTime() - now;
  const daysLeft = Math.ceil(diffMs / 86_400_000);

  if (daysLeft < 0) return { state: "overdue", dueDate: due, daysLeft };
  if (daysLeft === 0) return { state: "due_today", dueDate: due, daysLeft };
  if (daysLeft <= 7) return { state: "due_soon", dueDate: due, daysLeft };
  return { state: "ok", dueDate: due, daysLeft };
};

/**
 * Aggregate all of a violator's tickets into a single due status.
 */
export interface ViolatorDueSummary {
  state: DueState;
  worstTicket: Ticket | null;
  overdueCount: number;
  dueSoonCount: number;
  earliestDueDate: Date | null;
  totalBalance: number;
}

export const summarizeViolatorTickets = (
  tickets: Ticket[],
): ViolatorDueSummary => {
  const active = tickets.filter(
    (t) => t.status !== "paid" && t.status !== "dismissed",
  );

  let overdueCount = 0;
  let dueSoonCount = 0;
  let earliestDueDate: Date | null = null;
  let worstTicket: Ticket | null = null;
  let worstRank = -1;
  let totalBalance = 0;

  const rank: Record<DueState, number> = {
    overdue: 5,
    due_today: 4,
    due_soon: 3,
    ok: 2,
    paid: 1,
    unknown: 0,
  };

  for (const t of active) {
    const { state, dueDate } = getDueState(t);
    const balance =
      (t as any).balance != null
        ? parseFloat(String((t as any).balance))
        : Math.max(
            0,
            (parseFloat(String(t.total_fine ?? 0)) || 0) -
              (parseFloat(String((t as any).total_paid ?? 0)) || 0),
          );
    totalBalance += balance;

    if (state === "overdue") overdueCount++;
    if (state === "due_soon" || state === "due_today") dueSoonCount++;

    if (dueDate && (!earliestDueDate || dueDate < earliestDueDate)) {
      earliestDueDate = dueDate;
    }

    if (rank[state] > worstRank) {
      worstRank = rank[state];
      worstTicket = t;
    }
  }

  const state: DueState =
    overdueCount > 0
      ? "overdue"
      : dueSoonCount > 0
        ? getDueState(worstTicket).state
        : active.length > 0
          ? "ok"
          : "paid";

  return {
    state,
    worstTicket,
    overdueCount,
    dueSoonCount,
    earliestDueDate,
    totalBalance,
  };
};

/**
 * Court status is derived from ticket status + overdue count,
 * because the backend has no explicit court_status field.
 */
export interface ViolatorCourtSummary {
  onCourt: boolean;
  label: string | null;
}

export const summarizeCourtStatus = (
  tickets: Ticket[],
): ViolatorCourtSummary => {
  const overdue = tickets.filter((t) => getDueState(t).state === "overdue");
  const dismissed = tickets.filter((t) => t.status === "dismissed");

  if (overdue.length >= 2) {
    return { onCourt: true, label: `On court · ${overdue.length} overdue` };
  }
  if (overdue.length === 1) {
    return { onCourt: true, label: "Court risk · 1 overdue" };
  }
  if (dismissed.length > 0) {
    return { onCourt: false, label: `${dismissed.length} dismissed` };
  }
  return { onCourt: false, label: null };
};