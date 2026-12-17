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
    LiveCalendarSummaryDataSource,
    LiveCalendarSummarySnapshot
} from "../live/liveCalendarSummaryDataSource";
import { shouldReconcileForDomMutations } from "../runtimeDomMutation";
import { detectLegacyClassicRuntime } from "../runtimeLease";
import {
    collectBulkRankCalendarDom,
    isBulkRankDialogOpen,
    readBulkRankCalendarPalette,
    type BulkRankCalendarDomSnapshot
} from "./bulkRankCalendarDom";
import {
    buildBulkRankCalendarCells,
    buildBulkRankCalendarOverviewCells,
    buildBulkRankCalendarRoomStocks,
    buildBulkRankCalendarRoomWindows,
    buildBulkRankCalendarSourceStayDates
} from "./bulkRankCalendarModel";
import { createBulkRankCalendarTooltipController } from "./bulkRankCalendarTooltip";
import {
    BULK_RANK_CALENDAR_BADGE_ATTRIBUTE,
    BULK_RANK_CALENDAR_LEGEND_ATTRIBUTE,
    formatBulkRankCalendarBadge,
    formatBulkRankCalendarOverviewBadge,
    formatMissingBulkRankCalendarBadge,
    removeBulkRankCalendarArtifacts,
    renderBulkRankCalendar,
    type BulkRankCalendarBadge,
    type BulkRankCalendarMissingReason
} from "./bulkRankCalendarView";

const BULK_RANK_CALENDAR_READ_BATCH_SIZE = 32;
const BULK_RANK_CALENDAR_STORED_REFRESH_DELAY_MS = 500;
const BULK_RANK_CALENDAR_APPLY_LABEL = "一括反映する";

export interface BulkRankCalendarRuntimeHandle {
    reconcile(): void;
    stop(): void;
}

interface BulkRankCalendarTarget {
    /** Dates whose current source is being fetched for this selection. */
    acquiringStayDates: Set<string>;
    key: string;
    pendingSourceKeys: Set<string>;
    prioritization: "done" | "idle" | "running";
    ready: boolean;
    records: Map<string, NextBookingCurveSourceRecord>;
    roomGroupId: string | null;
    sourceKeyByStayDate: ReadonlyMap<string, string>;
}

export function startBulkRankCalendarRuntime(
    documentHost: Document,
    windowHost: Window,
    options: {
        acquisition: Pick<
            NextBookingCurveAcquisitionCoordinator,
            "prioritizeVisibleCurrent" | "readLatest" | "subscribeStored"
        >;
        calendarSummary: Pick<LiveCalendarSummaryDataSource, "getSnapshot" | "subscribe">;
    }
): BulkRankCalendarRuntimeHandle {
    const abortController = new AbortController();
    const tooltip = createBulkRankCalendarTooltipController(documentHost, windowHost, {
        triggerSelector: `:is([${BULK_RANK_CALENDAR_BADGE_ATTRIBUTE}], [${BULK_RANK_CALENDAR_LEGEND_ATTRIBUTE}])`
    });
    let badges: ReadonlyMap<string, BulkRankCalendarBadge> | null = null;
    let mounted = false;
    /** Room and date pairs clicked in the open dialog but not applied yet. */
    const selectedEntries = new Set<string>();
    /** Applied pairs whose ranks are outdated until the page context is read again. */
    const appliedEntries = new Set<string>();
    let reconcileTimer: number | null = null;
    let refreshTimer: number | null = null;
    let stopped = false;
    let summaryKey: string | null = null;
    let target: BulkRankCalendarTarget | null = null;
    const observer = new MutationObserver((records) => {
        if (shouldReconcileForDomMutations(records)) {
            scheduleReconcile();
        }
    });
    const unsubscribeSummary = options.calendarSummary.subscribe(() => {
        const summary = options.calendarSummary.getSnapshot();
        const nextKey = `${summary.contextKey ?? ""}|${summary.rankStatus}`;
        if (nextKey === summaryKey) {
            // Calendar group updates share this feed but do not affect the dialog.
            return;
        }
        summaryKey = nextKey;
        badges = null;
        if (summary.contextKey === null) {
            appliedEntries.clear();
        }
        scheduleReconcile();
    });
    const unsubscribeStored = options.acquisition.subscribeStored(handleStoredSource);

    documentHost.addEventListener("change", scheduleReconcile, {
        capture: true,
        signal: abortController.signal
    });
    documentHost.addEventListener("click", handleClick, {
        capture: true,
        passive: true,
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
            || (
                dom.roomGroupId !== null
                && !context.rooms.some((room) => room.roomGroupId === dom.roomGroupId)
            )
        ) {
            clear();
            return;
        }
        const stayDates = dom.cells
            .map((cell) => cell.stayDate)
            .filter((stayDate) => stayDate >= context.asOfDate);
        const currentTarget = selectTarget(context, dom.roomGroupId, stayDates);
        void prioritizeSources(currentTarget, stayDates);
        badges ??= dom.roomGroupId === null
            ? buildOverviewBadges(dom, summary, context, currentTarget, stayDates)
            : buildRoomBadges(dom.roomGroupId, summary, context, currentTarget, stayDates);
        mounted = true;
        renderBulkRankCalendar(dom, badges);
        tooltip.refresh();
    }

    function buildRoomBadges(
        roomGroupId: string,
        summary: LiveCalendarSummarySnapshot,
        context: LiveCalendarReviewContext,
        currentTarget: BulkRankCalendarTarget,
        stayDates: readonly string[]
    ): Map<string, BulkRankCalendarBadge> {
        const records = Array.from(currentTarget.records.values());
        const cells = buildBulkRankCalendarCells({
            asOfDate: context.asOfDate,
            events: summary.adjustmentEvents,
            records,
            roomGroupId,
            stayDates
        });
        const windowsByStayDate = buildBulkRankCalendarRoomWindows({
            asOfDate: context.asOfDate,
            records,
            roomGroupId,
            stayDates
        });
        const stockByStayDate = buildBulkRankCalendarRoomStocks({
            asOfDate: context.asOfDate,
            records,
            roomGroupId,
            stayDates
        });
        const visibleStayDates = new Set(context.visibleStayDates);
        return new Map(stayDates.map((stayDate) => {
            const ranksStale = isRankStale(roomGroupId, stayDate);
            const cell = ranksStale ? undefined : cells.get(stayDate);
            const windows = windowsByStayDate.get(stayDate) ?? [];
            const curvesReady = isCurveReady(currentTarget, stayDate);
            const stock = curvesReady ? stockByStayDate.get(stayDate) ?? null : null;
            return [stayDate, cell === undefined
                ? formatMissingBulkRankCalendarBadge(
                    stayDate,
                    ranksStale
                        ? "ranks-stale"
                        : resolveMissingReason(summary.rankStatus, visibleStayDates.has(stayDate)),
                    curvesReady ? windows : null,
                    stock
                )
                : formatBulkRankCalendarBadge(cell, curvesReady, windows, stock)];
        }));
    }

    function buildOverviewBadges(
        dom: BulkRankCalendarDomSnapshot,
        summary: LiveCalendarSummarySnapshot,
        context: LiveCalendarReviewContext,
        currentTarget: BulkRankCalendarTarget,
        stayDates: readonly string[]
    ): Map<string, BulkRankCalendarBadge> {
        const nameByRoomGroupId = new Map(context.rooms.map((room) => (
            [room.roomGroupId, room.roomGroupName]
        )));
        const cells = buildBulkRankCalendarOverviewCells({
            asOfDate: context.asOfDate,
            currentRanks: context.currentRanks ?? [],
            events: summary.adjustmentEvents,
            records: Array.from(currentTarget.records.values()),
            roomGroups: dom.roomGroupIds.map((roomGroupId) => ({
                roomGroupId,
                roomGroupName: nameByRoomGroupId.get(roomGroupId) ?? "部屋タイプ不明"
            })),
            stayDates
        });
        const palette = readBulkRankCalendarPalette(documentHost);
        const visibleStayDates = new Set(context.visibleStayDates);
        return new Map(Array.from(cells, ([stayDate, cell]) => {
            const missingReason = resolveMissingReason(
                summary.rankStatus,
                visibleStayDates.has(stayDate)
            );
            return [stayDate, formatBulkRankCalendarOverviewBadge(cell, {
                curvesReady: isCurveReady(currentTarget, stayDate),
                missingReason: missingReason === "no-event" ? null : missingReason,
                palette,
                ranksStale: isRankStale(null, stayDate)
            })];
        }));
    }

    function handleClick(event: MouseEvent): void {
        if (!mounted || !(event.target instanceof Element)) {
            return;
        }
        if (event.target.closest("button")?.textContent?.trim() === BULK_RANK_CALENDAR_APPLY_LABEL) {
            for (const entry of selectedEntries) {
                appliedEntries.add(entry);
            }
            selectedEntries.clear();
            badges = null;
            scheduleReconcile();
            return;
        }
        // The standard dialog selects dates only through these anchors.
        const anchor = event.target.closest("a");
        const dom = anchor === null ? null : collectBulkRankCalendarDom(documentHost);
        const stayDate = dom?.cells.find((cell) => cell.anchor === anchor)?.stayDate;
        if (dom !== null && stayDate !== undefined) {
            selectedEntries.add(buildEntryKey(dom.roomGroupId, stayDate));
        }
    }

    function isRankStale(roomGroupId: string | null, stayDate: string): boolean {
        return roomGroupId === null
            ? Array.from(appliedEntries).some((entry) => entry.endsWith(`|${stayDate}`))
            : appliedEntries.has(buildEntryKey(roomGroupId, stayDate))
                || appliedEntries.has(buildEntryKey(null, stayDate));
    }

    function selectTarget(
        context: LiveCalendarReviewContext,
        roomGroupId: string | null,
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
                    scope: roomGroupId === null ? "hotel" : "roomGroup",
                    stayDate
                })
            ])
        );
        const nextTarget: BulkRankCalendarTarget = {
            acquiringStayDates: new Set(),
            key,
            pendingSourceKeys: new Set(),
            prioritization: "idle",
            ready: false,
            records: new Map(),
            roomGroupId,
            sourceKeyByStayDate
        };
        target = nextTarget;
        badges = null;
        void readSources(nextTarget, Array.from(sourceKeyByStayDate.values()));
        return nextTarget;
    }

    async function prioritizeSources(
        requestedTarget: BulkRankCalendarTarget,
        stayDates: readonly string[]
    ): Promise<void> {
        if (requestedTarget.prioritization !== "idle") {
            return;
        }
        requestedTarget.prioritization = "running";
        const prioritized = await options.acquisition.prioritizeVisibleCurrent({
            scopeKey: getScopeKey(requestedTarget.roomGroupId),
            stayDates
        }).catch(() => null);
        if (stopped || target !== requestedTarget) {
            return;
        }
        if (prioritized === null) {
            // The page context is not ready yet, so the next reconciliation may try again.
            requestedTarget.prioritization = "idle";
            return;
        }
        requestedTarget.prioritization = "done";
        if (prioritized.pendingStayDates.length === 0) {
            return;
        }
        for (const stayDate of prioritized.pendingStayDates) {
            requestedTarget.acquiringStayDates.add(stayDate);
        }
        badges = null;
        scheduleReconcile();
        await prioritized.completion;
        if (stopped || target !== requestedTarget) {
            return;
        }
        // Stored dates leave this set after their curve is reread; the rest could not be fetched.
        for (const stayDate of requestedTarget.acquiringStayDates) {
            const sourceKey = requestedTarget.sourceKeyByStayDate.get(stayDate);
            if (sourceKey === undefined || !requestedTarget.pendingSourceKeys.has(sourceKey)) {
                requestedTarget.acquiringStayDates.delete(stayDate);
            }
        }
        badges = null;
        scheduleReconcile();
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
            if (requestedTarget.ready) {
                for (const record of records) {
                    requestedTarget.acquiringStayDates.delete(record.stayDate);
                }
            }
        }
        requestedTarget.ready = true;
        badges = null;
        scheduleReconcile();
    }

    function handleStoredSource(event: NextBookingCurveStoredSourceEvent): void {
        const sourceKey = target !== null && event.scopeKey === getScopeKey(target.roomGroupId)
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
        badges = null;
        if (!isBulkRankDialogOpen(documentHost)) {
            selectedEntries.clear();
        }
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

function getScopeKey(roomGroupId: string | null): string {
    return roomGroupId === null ? "hotel" : `room:${roomGroupId}`;
}

function isCurveReady(target: BulkRankCalendarTarget, stayDate: string): boolean {
    return target.ready && !target.acquiringStayDates.has(stayDate);
}

/** A selection of all room groups applies to every room of that date. */
function buildEntryKey(roomGroupId: string | null, stayDate: string): string {
    return `${roomGroupId ?? "*"}|${stayDate}`;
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
