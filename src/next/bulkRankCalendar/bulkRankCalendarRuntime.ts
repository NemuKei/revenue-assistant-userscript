import type {
    NextBookingCurveAcquisitionCoordinator,
    NextBookingCurveStoredSourceEvent
} from "../bookingCurve/bookingCurveAcquisitionCoordinator";
import {
    buildNextBookingCurveSourceKey,
    type NextBookingCurveSourceRecord
} from "../bookingCurve/bookingCurveSourceStore";
import type {
    LiveCalendarReviewContext,
    LiveCalendarSummaryDataSource
} from "../live/liveCalendarSummaryDataSource";
import { shouldReconcileForDomMutations } from "../runtimeDomMutation";
import { detectLegacyClassicRuntime } from "../runtimeLease";
import { collectBulkRankCalendarDom } from "./bulkRankCalendarDom";
import {
    buildBulkRankCalendarCells,
    buildBulkRankCalendarSourceStayDates,
    type BulkRankCalendarCell
} from "./bulkRankCalendarModel";
import { createBulkRankCalendarTooltipController } from "./bulkRankCalendarTooltip";
import {
    BULK_RANK_CALENDAR_BADGE_ATTRIBUTE,
    BULK_RANK_CALENDAR_LEGEND_ATTRIBUTE,
    formatBulkRankCalendarBadge,
    formatMissingBulkRankCalendarBadge,
    removeBulkRankCalendarArtifacts,
    renderBulkRankCalendar,
    type BulkRankCalendarBadge,
    type BulkRankCalendarMissingReason
} from "./bulkRankCalendarView";

const BULK_RANK_CALENDAR_READ_BATCH_SIZE = 32;
const BULK_RANK_CALENDAR_STORED_REFRESH_DELAY_MS = 500;

export interface BulkRankCalendarRuntimeHandle {
    reconcile(): void;
    stop(): void;
}

interface BulkRankCalendarTarget {
    key: string;
    pendingSourceKeys: Set<string>;
    ready: boolean;
    records: Map<string, NextBookingCurveSourceRecord>;
    roomGroupId: string;
    sourceKeyByStayDate: ReadonlyMap<string, string>;
}

export function startBulkRankCalendarRuntime(
    documentHost: Document,
    windowHost: Window,
    options: {
        acquisition: Pick<NextBookingCurveAcquisitionCoordinator, "readLatest" | "subscribeStored">;
        calendarSummary: Pick<LiveCalendarSummaryDataSource, "getSnapshot" | "subscribe">;
    }
): BulkRankCalendarRuntimeHandle {
    const abortController = new AbortController();
    const tooltip = createBulkRankCalendarTooltipController(documentHost, windowHost, {
        triggerSelector: `:is([${BULK_RANK_CALENDAR_BADGE_ATTRIBUTE}], [${BULK_RANK_CALENDAR_LEGEND_ATTRIBUTE}])`
    });
    let cells: ReadonlyMap<string, BulkRankCalendarCell> | null = null;
    let mounted = false;
    let reconcileTimer: number | null = null;
    let refreshTimer: number | null = null;
    let stopped = false;
    let target: BulkRankCalendarTarget | null = null;
    const observer = new MutationObserver((records) => {
        if (shouldReconcileForDomMutations(records)) {
            scheduleReconcile();
        }
    });
    const unsubscribeSummary = options.calendarSummary.subscribe(() => {
        cells = null;
        scheduleReconcile();
    });
    const unsubscribeStored = options.acquisition.subscribeStored?.(handleStoredSource)
        ?? (() => undefined);

    documentHost.addEventListener("change", scheduleReconcile, {
        capture: true,
        signal: abortController.signal
    });
    observer.observe(documentHost.body, { characterData: true, childList: true, subtree: true });
    reconcile();

    return { reconcile, stop };

    function reconcile(): void {
        if (stopped) {
            return;
        }
        const dom = collectBulkRankCalendarDom(documentHost);
        if (dom === null || detectLegacyClassicRuntime(documentHost)) {
            clear();
            return;
        }
        const summary = options.calendarSummary.getSnapshot();
        const context = summary.reviewContext;
        if (
            context === null
            || !context.rooms.some((room) => room.roomGroupId === dom.roomGroupId)
        ) {
            clear();
            return;
        }
        const stayDates = dom.cells
            .map((cell) => cell.stayDate)
            .filter((stayDate) => stayDate >= context.asOfDate);
        const currentTarget = selectTarget(context, dom.roomGroupId, stayDates);
        cells ??= buildBulkRankCalendarCells({
            asOfDate: context.asOfDate,
            events: summary.adjustmentEvents,
            records: Array.from(currentTarget.records.values()),
            roomGroupId: dom.roomGroupId,
            stayDates
        });
        const visibleStayDates = new Set(context.visibleStayDates);
        const badges = new Map<string, BulkRankCalendarBadge>();
        for (const stayDate of stayDates) {
            const cell = cells.get(stayDate);
            badges.set(stayDate, cell === undefined
                ? formatMissingBulkRankCalendarBadge(stayDate, resolveMissingReason(
                    summary.rankStatus,
                    visibleStayDates.has(stayDate)
                ))
                : formatBulkRankCalendarBadge(cell, currentTarget.ready));
        }
        mounted = true;
        renderBulkRankCalendar(dom, badges);
        tooltip.refresh();
    }

    function selectTarget(
        context: LiveCalendarReviewContext,
        roomGroupId: string,
        stayDates: readonly string[]
    ): BulkRankCalendarTarget {
        const key = JSON.stringify([context.facilityId, context.asOfDate, roomGroupId, stayDates]);
        if (target?.key === key) {
            return target;
        }
        const sourceKeyByStayDate = new Map(
            buildBulkRankCalendarSourceStayDates(stayDates).map((stayDate) => [
                stayDate,
                buildNextBookingCurveSourceKey({
                    facilityId: context.facilityId,
                    roomGroupId,
                    scope: "roomGroup",
                    stayDate
                })
            ])
        );
        const nextTarget: BulkRankCalendarTarget = {
            key,
            pendingSourceKeys: new Set(),
            ready: false,
            records: new Map(),
            roomGroupId,
            sourceKeyByStayDate
        };
        target = nextTarget;
        cells = null;
        void readSources(nextTarget, Array.from(sourceKeyByStayDate.values()));
        return nextTarget;
    }

    async function readSources(
        requestedTarget: BulkRankCalendarTarget,
        sourceKeys: readonly string[]
    ): Promise<void> {
        for (let offset = 0; offset < sourceKeys.length; offset += BULK_RANK_CALENDAR_READ_BATCH_SIZE) {
            const records = await options.acquisition
                .readLatest(sourceKeys.slice(offset, offset + BULK_RANK_CALENDAR_READ_BATCH_SIZE))
                .catch(() => []);
            if (stopped || target !== requestedTarget) {
                return;
            }
            for (const record of records) {
                requestedTarget.records.set(record.sourceKey, record);
            }
        }
        requestedTarget.ready = true;
        cells = null;
        scheduleReconcile();
    }

    function handleStoredSource(event: NextBookingCurveStoredSourceEvent): void {
        const sourceKey = target !== null && event.scopeKey === `room:${target.roomGroupId}`
            ? target.sourceKeyByStayDate.get(event.stayDate)
            : undefined;
        if (stopped || target === null || sourceKey === undefined) {
            return;
        }
        target.pendingSourceKeys.add(sourceKey);
        refreshTimer ??= windowHost.setTimeout(() => {
            refreshTimer = null;
            if (target !== null && target.pendingSourceKeys.size > 0) {
                const sourceKeys = Array.from(target.pendingSourceKeys);
                target.pendingSourceKeys.clear();
                void readSources(target, sourceKeys);
            }
        }, BULK_RANK_CALENDAR_STORED_REFRESH_DELAY_MS);
    }

    function scheduleReconcile(): void {
        if (stopped || reconcileTimer !== null) {
            return;
        }
        reconcileTimer = windowHost.setTimeout(() => {
            reconcileTimer = null;
            reconcile();
        }, 0);
    }

    function clear(): void {
        target = null;
        cells = null;
        if (mounted) {
            mounted = false;
            tooltip.hide();
            removeBulkRankCalendarArtifacts(documentHost);
        }
    }

    function stop(): void {
        if (stopped) {
            return;
        }
        stopped = true;
        observer.disconnect();
        abortController.abort();
        unsubscribeSummary();
        unsubscribeStored();
        for (const timer of [reconcileTimer, refreshTimer]) {
            if (timer !== null) {
                windowHost.clearTimeout(timer);
            }
        }
        clear();
        tooltip.stop();
    }
}

function resolveMissingReason(
    rankStatus: "error" | "idle" | "loading" | "ready",
    insideVisibleRange: boolean
): BulkRankCalendarMissingReason {
    if (!insideVisibleRange) {
        return "outside-range";
    }
    if (rankStatus === "error") {
        return "rank-error";
    }
    return rankStatus === "ready" ? "no-event" : "rank-loading";
}
