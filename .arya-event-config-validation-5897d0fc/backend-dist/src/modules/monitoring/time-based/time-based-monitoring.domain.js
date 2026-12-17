export function dateOnly(value) {
    return value ? value.toISOString().slice(0, 10) : null;
}
export function addUtcMonths(value, months) {
    return new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth() + months, 1));
}
export function timelineWindow(today, requestedStart) {
    const start = requestedStart
        ? new Date(`${requestedStart}T00:00:00.000Z`)
        : new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
    const nextWindowStart = addUtcMonths(start, 6);
    const end = new Date(nextWindowStart.getTime() - 86_400_000);
    return { start, end, monthCount: 6 };
}
export function extendTimelineWindow(base, furthestCoverageTo) {
    if (!furthestCoverageTo)
        return base;
    const trailingMonthStart = addUtcMonths(furthestCoverageTo, 1);
    const end = new Date(addUtcMonths(trailingMonthStart, 1).getTime() - 86_400_000);
    if (end <= base.end)
        return base;
    const monthCount = (end.getUTCFullYear() - base.start.getUTCFullYear()) * 12 + end.getUTCMonth() - base.start.getUTCMonth() + 1;
    return { start: base.start, end, monthCount };
}
export function coverageState(coverages, today, expiringUntil) {
    const active = coverages.filter(coverage => coverage.coverageStatus === "ACTIVE");
    const currentlyCovered = active.some(coverage => coverage.coverageFrom <= today && coverage.coverageTo >= today);
    const hasFutureCoverage = active.some(coverage => coverage.coverageFrom > today);
    const hasHistoricalCoverage = active.some(coverage => coverage.coverageTo < today);
    const expired = hasHistoricalCoverage && !currentlyCovered && !hasFutureCoverage;
    return {
        currentlyCovered,
        expiring: active.some(coverage => coverage.coverageFrom <= today && coverage.coverageTo >= today && coverage.coverageTo <= expiringUntil),
        expired,
        noCoverage: active.length === 0
    };
}
export function isTimelineSegmentVisible(coverage, window) {
    return coverage.coverageFrom <= window.end && coverage.coverageTo >= window.start;
}
