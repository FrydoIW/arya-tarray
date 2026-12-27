import { formatMoney } from "@/lib/format";
import type { TimeBasedMonitoringChild, TimeBasedMonitoringWorkspace } from "../types";
import styles from "./TimeBasedMonitoring.module.css";

function durationLabel(months: number) {
  return `${months} ${months === 1 ? "month" : "months"}`;
}

function ruleLabel(unitAmount: string | null | undefined, durationMonths: number | null | undefined) {
  if (!unitAmount || !durationMonths) return "—";
  return `${formatMoney(unitAmount)} / ${durationLabel(durationMonths)}`;
}

function coveredRatio(covered: number, total: number) {
  return total ? covered / total * 100 : 0;
}

function slotSummary(children: TimeBasedMonitoringChild[]) {
  const withCapacity = children.filter(child => child.capacity !== null);
  if (!withCapacity.length) return null;
  return {
    occupied: withCapacity.reduce((sum, child) => sum + child.occupiedSlots, 0),
    capacity: withCapacity.reduce((sum, child) => sum + (child.capacity ?? 0), 0)
  };
}

function CoveredCell({ covered, total, expiringSoon }: { covered: number; total: number; expiringSoon: number }) {
  return <div className={styles.coveredCell}>
    <div className={styles.coveredMeta}>
      <strong>{covered} / {total}</strong>
      {total > 0 && covered === total && expiringSoon === 0 ? <em data-tone="ok">All covered</em> : null}
      {expiringSoon > 0 ? <em data-tone="warn">{expiringSoon} expiring</em> : null}
      {total > 0 && covered < total ? <em data-tone="muted">{total - covered} open</em> : null}
    </div>
    <div className={styles.coverageTrack} role="meter" aria-label="Currently covered donor programs" aria-valuemin={0} aria-valuemax={total} aria-valuenow={covered}>
      <i style={{ width: `${coveredRatio(covered, total)}%` }} />
    </div>
  </div>;
}

function SlotCell({ occupied, capacity, available, pending }: { occupied: number; capacity: number | null; available: number | null; pending?: number }) {
  if (capacity === null) return <span className={styles.mutedValue}>—</span>;
  return <div className={styles.slotCell}>
    <strong>{occupied} / {capacity}</strong>
    <small>{available ?? 0} free{pending ? ` · ${pending} pending` : ""}</small>
  </div>;
}

export function TimeBasedProgramOverview({ rows }: { rows: TimeBasedMonitoringWorkspace["eventGroups"] }) {
  return <section className={styles.panel} aria-labelledby="time-program-overview-title">
    <div className={styles.sectionHeading}>
      <div>
        <h2 id="time-program-overview-title">Program / Event Overview</h2>
        <p>Covered is the donor period that is active today. Slot is child capacity, shown separately.</p>
      </div>
    </div>
    {!rows.length ? <p className={styles.empty}>No active TIME_BASED programs.</p> : <div className={styles.overviewScroll}>
      <div className={styles.overviewTable} role="table" aria-label="TIME_BASED program overview">
        <div className={styles.overviewHeader} role="row">
          <span role="columnheader">Program / Event</span>
          <span role="columnheader">Rule</span>
          <span role="columnheader">Covered</span>
          <span role="columnheader">Slot</span>
          <span role="columnheader">Carry</span>
        </div>
        {rows.map(row => {
          const slots = slotSummary(row.children);
          return <div className={styles.overviewBlock} key={row.code}>
            <div className={`${styles.overviewRow} ${styles.parentRow}`} role="row">
              <div className={styles.eventIdentity} role="cell">
                <span className={styles.eventCode}>{row.code}</span>
                <strong>{row.eventName}</strong>
              </div>
              <div className={styles.rule} role="cell">{row.children.length ? "Child rules" : row.rule ? ruleLabel(row.rule.unitAmount, row.rule.durationMonths) : "Time Rule inactive"}</div>
              <div role="cell"><CoveredCell covered={row.currentlyCovered} total={row.activePrograms} expiringSoon={row.expiringSoon} /></div>
              <div role="cell">{slots ? <SlotCell occupied={slots.occupied} capacity={slots.capacity} available={slots.capacity - slots.occupied} /> : <span className={styles.mutedValue}>—</span>}</div>
              <strong className={styles.eventCarry} role="cell">{formatMoney(row.outstandingCarry)}</strong>
            </div>
            {row.children.map(child => <div className={`${styles.overviewRow} ${styles.childRow}`} role="row" key={child.eventCodeChildId}>
              <div className={styles.childIdentity} role="cell">
                <span className={styles.childCode}>{child.childCode}</span>
                <strong>{child.childName}</strong>
                {child.activeFlag ? null : <em>Inactive</em>}
                {child.configurationComplete ? null : <em className={styles.childWarn}>Incomplete</em>}
              </div>
              <div className={styles.rule} role="cell">{ruleLabel(child.unitAmount, child.durationMonths)}</div>
              <div role="cell"><CoveredCell covered={child.currentlyCovered} total={child.activePrograms} expiringSoon={child.expiringSoon} /></div>
              <div role="cell"><SlotCell occupied={child.occupiedSlots} capacity={child.capacity} available={child.availableSlots} pending={child.pendingEnrollment} /></div>
              <strong className={styles.eventCarry} role="cell">{formatMoney(child.outstandingCarry)}</strong>
            </div>)}
          </div>;
        })}
      </div>
    </div>}
  </section>;
}
