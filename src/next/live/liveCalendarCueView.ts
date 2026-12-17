import type { LiveCalendarDomSnapshot } from "./liveCalendarDomAdapter";
import type { LiveCalendarGroupEvidence } from "./liveCalendarGroupEvidence";
import type { LiveCalendarLatestChange } from "./liveCalendarSummaryDataSource";

export const LIVE_CALENDAR_GROUP_BADGE_ATTRIBUTE = "data-ra-next-calendar-group-badge";
export const LIVE_CALENDAR_LAST_CHANGE_ATTRIBUTE = "data-ra-next-calendar-last-change";
const LIVE_CALENDAR_CUE_STYLE_ID = "revenue-assistant-next-calendar-cue-style";

export function ensureLiveCalendarCueStyles(documentHost: Document): void {
    if (documentHost.getElementById(LIVE_CALENDAR_CUE_STYLE_ID) !== null) {
        return;
    }
    const style = documentHost.createElement("style");
    style.id = LIVE_CALENDAR_CUE_STYLE_ID;
    style.textContent = getLiveCalendarCueStyles();
    (documentHost.head ?? documentHost.documentElement).append(style);
}

export function syncLiveCalendarCues(
    documentHost: Document,
    snapshot: LiveCalendarDomSnapshot | null,
    calendarGroups: readonly LiveCalendarGroupEvidence[] = [],
    latestChanges: readonly LiveCalendarLatestChange[] = []
): void {
    syncLiveCalendarGroupBadges(documentHost, snapshot, calendarGroups);
    syncLiveCalendarLatestChanges(documentHost, snapshot, latestChanges);
}

export function removeLiveCalendarCues(documentHost: Document): void {
    syncLiveCalendarCues(documentHost, null);
    documentHost.getElementById(LIVE_CALENDAR_CUE_STYLE_ID)?.remove();
}

export function getLiveCalendarCurrentGroupRooms(evidence: LiveCalendarGroupEvidence): number | null {
    return evidence.groupCurve.status === "ready"
        ? evidence.groupCurve.value.points.at(-1)?.value ?? null
        : null;
}

function syncLiveCalendarLatestChanges(
    documentHost: Document,
    snapshot: LiveCalendarDomSnapshot | null,
    latestChanges: readonly LiveCalendarLatestChange[]
): void {
    const daysAgoByStayDate = new Map(latestChanges
        .filter((change) => Number.isInteger(change.daysAgo) && change.daysAgo >= 0)
        .map((change) => [change.stayDate, change.daysAgo] as const));
    const activeAnchors = new Set(snapshot?.cells.map((cell) => cell.anchor) ?? []);
    documentHost.querySelectorAll<HTMLElement>(
        `[${LIVE_CALENDAR_LAST_CHANGE_ATTRIBUTE}]`
    ).forEach((badge) => {
        const anchor = badge.parentElement;
        const stayDate = anchor?.getAttribute("data-testid")?.replace(/^calendar-date-/u, "") ?? null;
        const compactStayDate = stayDate === null ? null : compactDateKey(stayDate);
        if (
            !(anchor instanceof HTMLAnchorElement)
            || !activeAnchors.has(anchor)
            || compactStayDate === null
            || !daysAgoByStayDate.has(compactStayDate)
        ) {
            badge.remove();
        }
    });
    if (snapshot === null) {
        return;
    }
    for (const cell of snapshot.cells) {
        const compactStayDate = compactDateKey(cell.stayDate);
        const daysAgo = compactStayDate === null ? undefined : daysAgoByStayDate.get(compactStayDate);
        const existingBadge = cell.anchor.querySelector<HTMLElement>(
            `:scope > [${LIVE_CALENDAR_LAST_CHANGE_ATTRIBUTE}]`
        );
        if (daysAgo === undefined) {
            existingBadge?.remove();
            continue;
        }
        const label = `${daysAgo}日前`;
        const accessibleLabel = `前回調整 ${label}`;
        const badge = existingBadge ?? documentHost.createElement("span");
        badge.setAttribute(LIVE_CALENDAR_LAST_CHANGE_ATTRIBUTE, "");
        if (badge.textContent !== label) {
            badge.textContent = label;
        }
        if (badge.getAttribute("aria-label") !== accessibleLabel) {
            badge.setAttribute("aria-label", accessibleLabel);
        }
        if (badge.title !== accessibleLabel) {
            badge.title = accessibleLabel;
        }
        if (existingBadge === null) {
            cell.anchor.append(badge);
        }
    }
}

function syncLiveCalendarGroupBadges(
    documentHost: Document,
    snapshot: LiveCalendarDomSnapshot | null,
    calendarGroups: readonly LiveCalendarGroupEvidence[]
): void {
    const roomsByStayDate = new Map<string, number>();
    for (const evidence of calendarGroups) {
        const rooms = getLiveCalendarCurrentGroupRooms(evidence);
        if (rooms !== null && Number.isFinite(rooms) && rooms >= 0) {
            roomsByStayDate.set(evidence.stayDate, rooms);
        }
    }
    const activeAnchors = new Set(snapshot?.cells.map((cell) => cell.anchor) ?? []);
    documentHost.querySelectorAll<HTMLElement>(
        `[${LIVE_CALENDAR_GROUP_BADGE_ATTRIBUTE}]`
    ).forEach((badge) => {
        const anchor = badge.parentElement;
        const stayDate = anchor?.getAttribute("data-testid")?.replace(/^calendar-date-/u, "") ?? null;
        const compactStayDate = stayDate === null ? null : compactDateKey(stayDate);
        if (
            !(anchor instanceof HTMLAnchorElement)
            || !activeAnchors.has(anchor)
            || compactStayDate === null
            || !roomsByStayDate.has(compactStayDate)
        ) {
            badge.remove();
        }
    });
    if (snapshot === null) {
        return;
    }

    for (const cell of snapshot.cells) {
        const compactStayDate = compactDateKey(cell.stayDate);
        const rooms = compactStayDate === null ? undefined : roomsByStayDate.get(compactStayDate);
        const existingBadge = cell.anchor.querySelector<HTMLElement>(
            `:scope > [${LIVE_CALENDAR_GROUP_BADGE_ATTRIBUTE}]`
        );
        if (rooms === undefined) {
            existingBadge?.remove();
            continue;
        }
        const label = `団${formatCalendarGroupRooms(rooms)}`;
        const accessibleLabel = `ホテル全体の団体 ${formatCalendarGroupRooms(rooms)}室`;
        const badge = existingBadge ?? documentHost.createElement("span");
        if (!badge.hasAttribute(LIVE_CALENDAR_GROUP_BADGE_ATTRIBUTE)) {
            badge.setAttribute(LIVE_CALENDAR_GROUP_BADGE_ATTRIBUTE, "");
        }
        if (badge.textContent !== label) {
            badge.textContent = label;
        }
        if (badge.getAttribute("aria-label") !== accessibleLabel) {
            badge.setAttribute("aria-label", accessibleLabel);
        }
        if (badge.title !== accessibleLabel) {
            badge.title = accessibleLabel;
        }
        if (existingBadge === null) {
            cell.anchor.append(badge);
        }
    }
}

function formatCalendarGroupRooms(value: number): string {
    return Number.isInteger(value)
        ? String(value)
        : value.toFixed(1).replace(/\.0$/u, "");
}

function compactDateKey(value: string): string | null {
    const compact = value.trim().replace(/-/gu, "");
    return /^\d{8}$/u.test(compact) ? compact : null;
}

export function getLiveCalendarCueStyles(): string {
    return `
        a[data-testid^="calendar-date-"] > [data-ra-next-calendar-group-badge] { position: absolute; top: 24px; left: 6px; z-index: 1; color: #1f5fbf; font-size: 10px; font-weight: 800; line-height: 12px; pointer-events: none; text-shadow: 0 0 2px rgba(255,255,255,.95); white-space: nowrap; }
        a[data-testid^="calendar-date-"] > [data-ra-next-calendar-last-change] { position: absolute; bottom: 28px; left: 2px; z-index: 1; color: #6a7e99; font-size: 10px; font-weight: 600; line-height: 10px; pointer-events: none; text-shadow: 0 0 2px rgba(255,255,255,.95); white-space: nowrap; }
        @media (max-width: 680px) {
            a[data-testid^="calendar-date-"] > [data-ra-next-calendar-group-badge] { left: 0; font-size: 9px; }
            a[data-testid^="calendar-date-"] > [data-ra-next-calendar-last-change] { left: 1px; font-size: 9px; }
        }
    `;
}
