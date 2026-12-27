"use client";

import Link from "next/link";
import { useEffect, useRef, type CSSProperties, type PointerEvent } from "react";
import { ChevronLeft, ChevronRight, CircleAlert, CalendarDays } from "lucide-react";
import { formatMoney } from "@/lib/format";
import type { TimeBasedMonitoringWorkspace, TimeBasedTimelineFilter } from "../types";
import { compactDateLabel, currentMonthStart, shiftWindowStart, timelineCanvasWidth, timelineDateLabel, timelineSegmentGeometry, timelineTicks, todayMarkerPosition } from "./time-based-timeline.utils";
import timelineStyles from "./TimeBasedCoverageTimeline.module.css";
import styles from "./TimeBasedMonitoring.module.css";

const FILTERS: Array<{ value: TimeBasedTimelineFilter; label: string }> = [
  { value: "ALL", label: "All" }, { value: "EXPIRING", label: "Expiring ≤30 Days" },
  { value: "NO_COVERAGE", label: "No Coverage" }, { value: "EXPIRED", label: "Expired" }
];

function sourceLabel(source: string) {
  if (source === "TRANSACTION") return "Transaction";
  if (source === "TRANSFER") return "Transfer";
  if (source === "OPENING") return "Opening";
  return source;
}

function coverageStatus(row: TimeBasedMonitoringWorkspace["timeline"]["rows"][number]) {
  if (row.coverageStatus === "INACTIVE") return { label: "Inactive", tone: "muted" };
  if (row.coverageStatus === "COVERED") return { label: "Covered", tone: "positive" };
  if (row.coverageStatus === "SCHEDULED") return { label: "Scheduled", tone: "neutral" };
  if (row.coverageStatus === "EXPIRED") return { label: "Expired", tone: "warning" };
  return { label: "No Coverage", tone: "neutral" };
}

function programLabel(row: TimeBasedMonitoringWorkspace["timeline"]["rows"][number]) {
  return `${row.program.code} · ${row.program.eventName}${row.eventCodeChild ? ` · ${row.eventCodeChild.childCode}` : ""}`;
}

export function TimeBasedCoverageTimeline({
  timeline, filter, onFilterChange, onWindowChange, onPageChange, canViewMemberData, today
}: {
  timeline: TimeBasedMonitoringWorkspace["timeline"];
  filter: TimeBasedTimelineFilter;
  onFilterChange: (filter: TimeBasedTimelineFilter) => void;
  onWindowChange: (start: string) => void;
  onPageChange: (page: number) => void;
  canViewMemberData: boolean;
  today: string;
}) {
  const ticks = timelineTicks(timeline.window);
  const marker = todayMarkerPosition(today, timeline.window);
  const { pagination } = timeline;
  const atCurrentWindow = timeline.window.start === currentMonthStart(today);
  const canvasWidth = timelineCanvasWidth(timeline.window);
  const scrollRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ pointerId: number; startX: number; startScroll: number } | null>(null);
  const gridStyle = {
    "--timeline-months": ticks.length,
    "--timeline-width": `${canvasWidth}px`,
    width: `${canvasWidth}px`
  } as CSSProperties;

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollLeft = 0;
  }, [timeline.window.start, timeline.window.end, filter]);

  const startDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !scrollRef.current) return;
    dragRef.current = { pointerId: event.pointerId, startX: event.clientX, startScroll: scrollRef.current.scrollLeft };
    scrollRef.current.setPointerCapture(event.pointerId);
    scrollRef.current.dataset.dragging = "true";
  };
  const moveDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current || dragRef.current.pointerId !== event.pointerId || !scrollRef.current) return;
    scrollRef.current.scrollLeft = dragRef.current.startScroll - (event.clientX - dragRef.current.startX);
  };
  const endDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current || dragRef.current.pointerId !== event.pointerId || !scrollRef.current) return;
    dragRef.current = null;
    scrollRef.current.dataset.dragging = "false";
    if (scrollRef.current.hasPointerCapture(event.pointerId)) scrollRef.current.releasePointerCapture(event.pointerId);
  };

  return <section className={`${styles.panel} ${styles.timelinePanel}`} aria-labelledby="coverage-timeline-title">
    <div className={`${styles.sectionHeading} ${styles.timelineHeading}`}>
      <div>
        <h2 id="coverage-timeline-title">Coverage Timeline</h2>
        <p>Start date sits on the left of each bar, end date on the right. Drag the timeline or use the bottom scroll to inspect both sides.</p>
      </div>
      <div className={styles.windowControls}>
        <button type="button" aria-label="Previous period" onClick={() => onWindowChange(shiftWindowStart(timeline.window.start, -6))}><ChevronLeft size={15} /></button>
        <strong>{timelineDateLabel(timeline.window.start)} – {timelineDateLabel(timeline.window.end)}</strong>
        <button type="button" aria-label="Next period" onClick={() => onWindowChange(shiftWindowStart(timeline.window.start, 6))}><ChevronRight size={15} /></button>
        <button type="button" className={styles.todayButton} disabled={atCurrentWindow} onClick={() => onWindowChange(currentMonthStart(today))}>Today</button>
      </div>
    </div>
    <div className={styles.toolbar}>
      <div className={styles.filterRow} role="group" aria-label="Timeline filter">{FILTERS.map(item => <button type="button" key={item.value} aria-pressed={filter === item.value} data-active={filter === item.value} onClick={() => onFilterChange(item.value)}>{item.label}</button>)}</div>
      <div className={styles.sourceLegend} aria-label="Coverage sources"><span data-source="TRANSACTION"><i /> Transaction</span><span data-source="TRANSFER"><i /> Transfer</span><span data-source="OPENING"><i /> Opening</span></div>
    </div>
    <div className={timelineStyles.timelineViewport}>
      <div className={timelineStyles.identityPane}>
        <div className={timelineStyles.identityHeader}><span>Donor</span><span>Program</span><span>Valid until</span><span>Carry</span></div>
        <div className={timelineStyles.identityRuler} aria-hidden="true" />
        {timeline.rows.map(row => {
          const status = coverageStatus(row);
          return <div className={timelineStyles.identityRow} key={row.subscriptionId}>
            <div className={styles.memberCell}>{canViewMemberData ? <Link href={`/member/data/${row.member.id}`}>{row.member.memberName}</Link> : <strong>{row.member.memberName}</strong>}</div>
            <div className={styles.programCell}><strong>{programLabel(row)}</strong>{row.eventCodeChild ? <small>{row.eventCodeChild.childName}</small> : null}{!row.activeFlag ? <em>INACTIVE</em> : null}</div>
            <div className={timelineStyles.validCell}>
              <strong>{row.validUntil ? compactDateLabel(row.validUntil) : "—"}</strong>
              <span className={timelineStyles.status} data-tone={status.tone}>{status.label}</span>
            </div>
            <div className={timelineStyles.carryCell}>{formatMoney(row.carryBalance)}</div>
          </div>;
        })}
      </div>
      <div className={timelineStyles.canvasScroll} ref={scrollRef} onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={endDrag}>
        <div className={timelineStyles.canvas} style={gridStyle}>
          <div className={styles.monthHeader}>{ticks.map(tick => <span key={tick.key} style={{ left: `${tick.left}%`, width: `${tick.width}%` }}>{tick.label}</span>)}</div>
          <div className={timelineStyles.todayRuler} aria-label={marker !== null ? `Today, ${timelineDateLabel(today)}` : undefined}>
            {marker !== null ? <i className={timelineStyles.todayMarker} style={{ left: `${marker}%` }}><b>Today</b></i> : null}
          </div>
          <div className={timelineStyles.timelineBody}>
            {ticks.map(tick => <i className={timelineStyles.tickLine} key={`line-${tick.key}`} style={{ left: `${tick.left}%` }} aria-hidden="true" />)}
            {marker !== null ? <i className={timelineStyles.todayLine} style={{ left: `${marker}%` }} aria-hidden="true" /> : null}
            {timeline.rows.map(row => <div className={`${styles.timelineLane} ${timelineStyles.timelineLane}`} key={row.subscriptionId}>{row.coverageSegments.map(segment => {
              const geometry = timelineSegmentGeometry(segment, timeline.window);
              if (!geometry) return null;
              const startLabel = compactDateLabel(segment.coverageFrom);
              const endLabel = compactDateLabel(segment.coverageTo);
              const range = `${startLabel} – ${endLabel}`;
              const barPx = geometry.width / 100 * canvasWidth;
              const showStartInside = barPx >= 78;
              const showEndInside = barPx >= 168;
              return <span key={segment.coverageId}>
                <span className={styles.coverageBar} data-source={segment.source} data-continues-before={geometry.continuesBefore} data-continues-after={geometry.continuesAfter} style={{ left: `${geometry.left}%`, width: `${geometry.width}%` }} title={`${sourceLabel(segment.source)} · ${range}`}>
                  {showStartInside ? <b className={styles.barStart}>{startLabel}</b> : null}
                  {showEndInside ? <b className={styles.barEnd}>{endLabel}</b> : null}
                </span>
                {!showEndInside ? <em className={timelineStyles.barEndLabel} style={{ left: `calc(${geometry.left + geometry.width}% + 6px)` }}>{endLabel}</em> : null}
              </span>;
            })}{!row.coverageSegments.length ? <span className={styles.noCoverage}><CircleAlert size={14} /> No coverage in this window</span> : null}</div>)}
          </div>
        </div>
      </div>
    </div>
    {!timeline.rows.length ? <div className={`${styles.empty} ${styles.timelineEmpty}`}><CalendarDays size={18} /> No programs match this filter.</div> : null}
    {pagination.totalPages > 1 ? <div className={timelineStyles.pager}><button type="button" disabled={pagination.page <= 1} onClick={() => onPageChange(pagination.page - 1)}>Previous</button><span>Page {pagination.page} of {pagination.totalPages} · {pagination.total} programs</span><button type="button" disabled={pagination.page >= pagination.totalPages} onClick={() => onPageChange(pagination.page + 1)}>Next</button></div> : null}
  </section>;
}
