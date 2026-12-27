"use client";

import Link from "next/link";
import { useId, useState } from "react";
import { ArrowRight, ChevronDown } from "lucide-react";
import { formatMoney } from "@/lib/format";
import type { DashboardSummary } from "../types";

function moneyOrZero(value: string | undefined) {
  return formatMoney(value && value !== "0" ? value : "0");
}

function expenseClass(value: string | undefined) {
  return !value || value === "0.00" ? "is-zero" : "is-out";
}

export function TopFinalEvents({ data, loading, monthLabel, canViewInquiry }: {
  data: DashboardSummary["eventGroups"];
  loading: boolean;
  monthLabel: string;
  canViewInquiry: boolean;
}) {
  const accordionId = useId();
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());

  function toggle(category: string) {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(category)) next.delete(category);
      else next.add(category);
      return next;
    });
  }

  return (
    <article className="ui-card dashboard-panel dashboard-event-panel">
      <div className="dashboard-panel-header">
        <div>
          <h2>Final Event Categories</h2>
          <p>Finalized incoming and assigned expenses grouped by Event Code</p>
        </div>
        {canViewInquiry ? <Link href="/reconciliation/transaction-inquiry" className="dashboard-panel-link">View inquiry <ArrowRight size={13} /></Link> : null}
      </div>
      <div className="dashboard-event-accordion">
        {loading ? <div className="dashboard-table-empty"><span role="status">Loading event data…</span></div> : null}
        {!loading && data.length === 0 ? <div className="dashboard-table-empty">No finalized event data in {monthLabel}.</div> : null}
        {!loading && data.length > 0 ? (
          <div className="dashboard-event-line dashboard-event-legend" aria-hidden="true">
            <span>Event</span>
            <span>Incoming</span>
            <span>Expense</span>
          </div>
        ) : null}
        {!loading ? data.map((group, index) => {
          const expandedGroup = expanded.has(group.category);
          const panelId = `${accordionId}-group-${index}`;
          return (
            <section className="dashboard-event-group" key={group.category}>
              <button type="button" className="dashboard-event-line dashboard-event-group-trigger" aria-expanded={expandedGroup} aria-controls={panelId} onClick={() => toggle(group.category)}>
                <span className="dashboard-event-identity">
                  <ChevronDown size={16} className={expandedGroup ? "is-expanded" : ""} aria-hidden="true" />
                  <strong>{group.category}</strong>
                  <small>{group.transactionCount.toLocaleString("id-ID")} tx</small>
                </span>
                <em className="is-in">{moneyOrZero(group.totalAmount)}</em>
                <em className={expenseClass(group.expenseAmount)}>{moneyOrZero(group.expenseAmount)}</em>
              </button>
              {expandedGroup ? (
                <div id={panelId} className="dashboard-event-group-content">
                  {group.events.map((event) => (
                    <div className="dashboard-event-block" key={event.eventCodeId}>
                      <div className="dashboard-event-line dashboard-event-row">
                        <span className="dashboard-event-identity">
                          <strong>{event.code}</strong>
                          <span>{event.eventName}</span>
                          <small>{event.transactionCount.toLocaleString("id-ID")} tx</small>
                        </span>
                        <em className="is-in">{moneyOrZero(event.totalAmount)}</em>
                        <em className={expenseClass(event.expenseAmount)}>{moneyOrZero(event.expenseAmount)}</em>
                      </div>
                      {event.children.length > 0 ? (
                        <div className="dashboard-child-rows">
                          {event.children.map((child) => (
                            <div className="dashboard-event-line dashboard-child-row" key={child.eventCodeChildId}>
                              <span className="dashboard-event-identity">
                                <strong>{child.childCode}</strong>
                                <span>{child.childName}</span>
                                <small>{child.transactionCount.toLocaleString("id-ID")} tx</small>
                              </span>
                              <em className="is-in">{moneyOrZero(child.totalAmount)}</em>
                              <em className={expenseClass(child.expenseAmount)}>{moneyOrZero(child.expenseAmount)}</em>
                            </div>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>
              ) : null}
            </section>
          );
        }) : null}
      </div>
    </article>
  );
}
