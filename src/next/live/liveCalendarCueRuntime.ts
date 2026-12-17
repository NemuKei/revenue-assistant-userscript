import type { NextPerformanceRecorder } from "../performance/nextPerformanceRecorder";
import { shouldReconcileForDomMutations } from "../runtimeDomMutation";
import { detectLegacyClassicRuntime } from "../runtimeLease";
import {
    ensureLiveCalendarCueStyles,
    LIVE_CALENDAR_GROUP_BADGE_ATTRIBUTE,
    LIVE_CALENDAR_LAST_CHANGE_ATTRIBUTE,
    removeLiveCalendarCues,
    syncLiveCalendarCues
} from "./liveCalendarCueView";
import { collectLiveCalendarDom, type LiveCalendarDomSnapshot } from "./liveCalendarDomAdapter";
import type { LiveCalendarSummaryDataSource } from "./liveCalendarSummaryDataSource";

const NEXT_LIVE_STATE_ATTRIBUTE = "data-ra-next-live-state";

export interface LiveCalendarCueRuntimeHandle {
    reconcile(): void;
    stop(): void;
}

export function isLiveCalendarRoute(pathname: string): boolean {
    return pathname.trim() === "" || pathname === "/";
}

export function startLiveCalendarCueRuntime(
    documentHost: Document,
    windowHost: Window,
    options: {
        calendarSummary: LiveCalendarSummaryDataSource;
        isCalendarRoute?: (location: Location) => boolean;
        performanceRecorder?: NextPerformanceRecorder;
    }
): LiveCalendarCueRuntimeHandle {
    const isCalendarRoute = options.isCalendarRoute
        ?? ((location: Location) => isLiveCalendarRoute(location.pathname));
    const abortController = new AbortController();
    let snapshot: LiveCalendarDomSnapshot | null = null;
    let stopped = false;
    let scheduledReconcileTimer: number | null = null;
    let calendarSummary = options.calendarSummary.getSnapshot();
    let calendarSummaryRevision = 0;
    let performanceCalendarSummaryRevision = 0;
    let performanceContextSequence = 0;
    let performanceGeneration: number | null = null;
    const observer = new MutationObserver((records) => {
        if (shouldReconcileForDomMutations(records)) {
            scheduleReconcile();
        }
    });
    const unsubscribeCalendarSummary = options.calendarSummary.subscribe(() => {
        calendarSummaryRevision += 1;
        calendarSummary = options.calendarSummary.getSnapshot();
        scheduleReconcile();
    });

    windowHost.addEventListener("popstate", scheduleReconcile, {
        signal: abortController.signal
    });
    observer.observe(documentHost.body, {
        attributeFilter: [
            "aria-hidden",
            "class",
            "data-ra-group-room-toggle",
            "data-ra-monthly-progress-preview-root",
            "data-ra-rank-recommendation-analyze-list",
            "data-ra-rank-recommendation-list",
            "data-ra-rank-recommendation-react-island-host",
            "data-ra-sales-setting-current-ui-root",
            "data-testid",
            "hidden",
            "id",
            "inert",
            "style"
        ],
        attributes: true,
        characterData: true,
        childList: true,
        subtree: true
    });
    reconcile();

    return { reconcile, stop };

    function reconcile(): void {
        if (stopped) {
            return;
        }
        if (detectLegacyClassicRuntime(documentHost)) {
            stop("suspended-classic-detected");
            return;
        }
        if (!isCalendarRoute(windowHost.location)) {
            suspend("suspended-route");
            return;
        }
        const result = collectLiveCalendarDom(documentHost);
        if (!result.ok) {
            suspend(`suspended-${result.reason}`);
            return;
        }
        const previousSnapshot = snapshot;
        snapshot = result.snapshot;
        if (
            performanceGeneration === null
            || previousSnapshot === null
            || previousSnapshot.calendarStrip !== snapshot.calendarStrip
            || previousSnapshot.dateFingerprint !== snapshot.dateFingerprint
        ) {
            beginPerformanceContext(previousSnapshot === null);
        }
        ensureLiveCalendarCueStyles(documentHost);
        syncLiveCalendarCues(
            documentHost,
            snapshot,
            calendarSummary.calendarGroups,
            calendarSummary.latestChanges
        );
        recordPerformance(snapshot);
        documentHost.documentElement.setAttribute(NEXT_LIVE_STATE_ATTRIBUTE, "mounted-read-only");
    }

    function suspend(state: string): void {
        clearPerformanceContext();
        snapshot = null;
        removeLiveCalendarCues(documentHost);
        documentHost.documentElement.setAttribute(NEXT_LIVE_STATE_ATTRIBUTE, state);
    }

    function scheduleReconcile(): void {
        if (stopped || scheduledReconcileTimer !== null) {
            return;
        }
        scheduledReconcileTimer = windowHost.setTimeout(() => {
            scheduledReconcileTimer = null;
            reconcile();
        }, 0);
    }

    function beginPerformanceContext(acceptCurrentCalendarSummary: boolean): void {
        const recorder = options.performanceRecorder;
        if (recorder === undefined) {
            return;
        }
        performanceContextSequence += 1;
        performanceGeneration = recorder.beginContext({
            contextToken: String(performanceContextSequence),
            operation: "top-route",
            route: "top"
        });
        performanceCalendarSummaryRevision = acceptCurrentCalendarSummary
            && calendarSummary.contextKey !== null
            ? calendarSummaryRevision - 1
            : calendarSummaryRevision;
        recorder.mark(performanceGeneration, {
            name: "routeObserved",
            outcome: "ready",
            source: "none"
        });
    }

    function recordPerformance(current: LiveCalendarDomSnapshot): void {
        const recorder = options.performanceRecorder;
        const generation = performanceGeneration;
        if (recorder === undefined || generation === null) {
            return;
        }
        recorder.mark(generation, {
            name: "shellPainted",
            outcome: "ready",
            source: "none"
        });
        if (calendarSummaryRevision <= performanceCalendarSummaryRevision) {
            return;
        }
        const eligibleVisibleDates = current.cells.length;
        if (
            eligibleVisibleDates > 0
            && calendarSummary.contextKey !== null
            && calendarSummary.calendarGroups.length === eligibleVisibleDates
        ) {
            const validGroups = calendarSummary.calendarGroups.filter(
                (group) => group.groupCurve.status === "ready"
            );
            const renderedExactGroupDates = countRenderedCues(current, LIVE_CALENDAR_GROUP_BADGE_ATTRIBUTE);
            const allFresh = validGroups.length > 0 && validGroups.every((group) => (
                group.groupCurve.status === "ready"
                && group.groupCurve.value.source.freshnessDays === 0
            ));
            recorder.mark(generation, {
                counts: {
                    eligibleVisibleDates,
                    renderedExactGroupDates,
                    validExactGroupSourceDates: validGroups.length
                },
                freshness: validGroups.length === 0
                    ? "unknown"
                    : allFresh ? "fresh" : "stale-revalidating",
                name: "cachedGroupSettled",
                outcome: validGroups.length === eligibleVisibleDates
                    && renderedExactGroupDates === validGroups.length
                    ? "ready"
                    : "partial",
                source: "cache"
            });
        }
        if (calendarSummary.rankStatus === "ready") {
            const validRankEventDates = new Set(
                calendarSummary.latestChanges.map((change) => change.stayDate)
            ).size;
            const renderedRankEventDates = countRenderedCues(current, LIVE_CALENDAR_LAST_CHANGE_ATTRIBUTE);
            recorder.mark(generation, {
                counts: {
                    renderedRankEventDates,
                    validRankEventDates
                },
                freshness: "fresh",
                name: "rankSettled",
                outcome: validRankEventDates === 0
                    ? "empty"
                    : renderedRankEventDates === validRankEventDates ? "ready" : "partial",
                source: "network"
            });
        } else if (calendarSummary.rankStatus === "error") {
            recorder.mark(generation, {
                name: "rankSettled",
                outcome: calendarSummary.rankStatusError === "aborted" ? "aborted" : "error",
                source: "network"
            });
        }
    }

    function clearPerformanceContext(): void {
        if (performanceGeneration !== null) {
            options.performanceRecorder?.clear(performanceGeneration);
            performanceGeneration = null;
        }
    }

    function stop(finalState = "stopped-read-only"): void {
        if (stopped) {
            return;
        }
        stopped = true;
        unsubscribeCalendarSummary();
        abortController.abort();
        observer.disconnect();
        if (scheduledReconcileTimer !== null) {
            windowHost.clearTimeout(scheduledReconcileTimer);
            scheduledReconcileTimer = null;
        }
        suspend(finalState);
    }
}

function countRenderedCues(snapshot: LiveCalendarDomSnapshot, attribute: string): number {
    return snapshot.cells.filter((cell) => (
        cell.anchor.querySelector(`:scope > [${attribute}]`) !== null
    )).length;
}
