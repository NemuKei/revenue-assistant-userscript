import type { CurveSegment } from "../../curveCore";
import type { NextFacilityContext } from "../facilityContext";
import { getJstTodayDate } from "../jstToday";
import { detectLegacyClassicRuntime } from "../runtimeLease";
import { shouldReconcileForDomMutations } from "../runtimeDomMutation";
import { parseSegment } from "../ui/segmentButtons";
import { createWaitTimer, UNREAD_RANKS_NOTICE, UNREAD_ROOMS_NOTICE } from "../ui/waitTimer";
import {
    hasLiveFacilityContextLabel,
    readLiveFacilityContextHints
} from "../live/liveCalendarDomAdapter";
import { parseLiveAsOfDate } from "../live/liveTopPageContext";
import {
    createBookingCurveReferenceDataSource,
    type BookingCurveReferenceDataLoadResult,
    type BookingCurveReferenceDataSource,
    type BookingCurveReferenceScope
} from "./bookingCurveReferenceDataSource";
import {
    buildBookingCurveReferenceViewModel,
    type BookingCurveReferenceVisibility,
    type BookingCurveReferenceViewModel
} from "./bookingCurveReferenceModel";
import {
    buildBookingCurveRankHistoryViewState,
    type BookingCurveRankHistoryViewState,
    type BookingCurveRankStatusSnapshot
} from "./bookingCurveRankMarkerModel";
import {
    createBookingCurveRankStatusDataSource,
    type BookingCurveRankStatusDataSource,
    type BookingCurveRankStatusLoadResult
} from "./bookingCurveRankStatusDataSource";
import { parseBookingCurveReferenceAnalyzeStayDate } from "./bookingCurveReferenceRuntime";
import { BOOKING_CURVE_REFERENCE_VISIBILITY_ATTRIBUTE } from "./bookingCurveChart";
import type { RoomChanges } from "./roomChanges";
import {
    buildSalesSettingClassicViewModel,
    buildSalesSettingRoomRows,
    CHANGE_DAYS,
    SALES_SETTING_HOTEL_LABEL,
    type SalesSettingClassicRankState,
    type SalesSettingRoomRow
} from "./salesSettingClassicModel";
import {
    SALES_SETTING_CLASSIC_ROOT_ATTRIBUTE,
    SALES_SETTING_JUMP_ATTRIBUTE,
    SALES_SETTING_ROOM_ATTRIBUTE,
    SALES_SETTING_SEGMENT_ATTRIBUTE,
    SALES_SETTING_VALUES_ATTRIBUTE,
    createSalesSettingClassicRoot,
    describeRoomChanges,
    ensureSalesSettingClassicStyles,
    removeSalesSettingClassicArtifacts,
    renderSalesSettingClassic,
    resolveSalesSettingLayout,
    type SalesSettingClassicNativeCard
} from "./salesSettingClassicView";
import { isVisiblyRendered, normalizeRoomLabel } from "./standardAnalyzePage";
import {
    resolveNextPerformanceRoomBand,
    type NextPerformanceRecorder,
    type NextPerformanceSource
} from "../performance/nextPerformanceRecorder";

const NEXT_SALES_SETTING_STATE_ATTRIBUTE = "data-ra-next-sales-setting-classic-state";
const SALES_SETTING_HEADING_SELECTOR = '[data-testid="suggestions-heading"]';
const SALES_SETTING_ROOM_LABEL_SELECTOR = '[data-testid="suggestions-room-type-name"]';
const SALES_SETTING_DETAIL_SELECTOR = '[data-testid="suggestions-detail-wrapper"]';

const HOTEL_SCOPE_KEY = "hotel";

type SalesSettingClassicRuntimeState = "idle" | "loading" | "ready";

export interface SalesSettingClassicRuntimeHandle {
    reconcile(): void;
    stop(): void;
}

export interface StartSalesSettingClassicRuntimeOptions {
    dataSource?: BookingCurveReferenceDataSource;
    /** Tells which facility was confirmed for a stay date, so no other part has to ask for it. */
    onFacility?: (stayDate: string, facility: NextFacilityContext) => void;
    /** Hands the rows on to the place beside each standard card. */
    onRooms?: (changes: ReadonlyMap<HTMLElement, RoomChanges>) => void;
    /** Says when the rates of the stay date were last changed, once the history of the ranks was read. */
    onRateChange?: (stayDate: string, changedAt: number) => void;
    performanceRecorder?: NextPerformanceRecorder;
    rankStatusDataSource?: BookingCurveRankStatusDataSource;
    resolveAsOfDate?: (documentHost: Document) => string | null;
    resolveStayDate?: (location: Location) => string | null;
}

export interface SalesSettingClassicSurface {
    insertionAnchor: HTMLElement;
    mountTarget: HTMLElement;
    nativeCards: readonly Omit<SalesSettingClassicNativeCard, "scopeKey">[];
}

export function startSalesSettingClassicRuntime(
    documentHost: Document = document,
    windowHost: Window = window,
    options: StartSalesSettingClassicRuntimeOptions = {}
): SalesSettingClassicRuntimeHandle {
    const dataSource = options.dataSource ?? createBookingCurveReferenceDataSource({
        documentHost,
        windowHost
    });
    const rankStatusDataSource = options.rankStatusDataSource
        ?? createBookingCurveRankStatusDataSource({ windowHost });
    const resolveStayDate = options.resolveStayDate
        ?? ((location: Location) => parseBookingCurveReferenceAnalyzeStayDate(location.pathname));
    const resolveAsOfDate = options.resolveAsOfDate ?? parseLiveAsOfDate;
    let state: SalesSettingClassicRuntimeState = "idle";
    let activeStayDate: string | null = null;
    let activeAsOfDate: string | null = null;
    let activeScopes: readonly BookingCurveReferenceScope[] = [];
    let activeData = new Map<string, Extract<BookingCurveReferenceDataLoadResult, { status: "ready" }>>();
    let activeCurves = new Map<string, BookingCurveReferenceViewModel>();
    let activeRankSnapshot: BookingCurveRankStatusSnapshot | null = null;
    let rankLoadError: Extract<BookingCurveRankStatusLoadResult, { status: "error" }>["reason"] | null = null;
    let rankFacilityId: string | null = null;
    let rankLoading = false;
    let scopeBatchLoading = false;
    let initialScopeBatchLoading = false;
    let root: HTMLElement | null = null;
    let surface: SalesSettingClassicSurface | null = null;
    let contextBlocked = false;
    /** The browser tab is hidden or the standard cards are gone, so nothing is read until both are back. */
    let readingSuspended = false;
    let loadGeneration = 0;
    let rankGeneration = 0;
    let scheduledReconcileTimer: number | null = null;
    let scheduledDataRefreshTimer: number | null = null;
    let dataRefreshPending = false;
    const dirtyScopeKeys = new Set<string>();
    /** Settles for each scope when its missing references have arrived or failed. */
    const awaitedReferences = new Map<string, Promise<void>>();
    let selectedScopeKey = HOTEL_SCOPE_KEY;
    let segment: CurveSegment = "transient";
    let visibility: BookingCurveReferenceVisibility = { recent: true, seasonal: true };
    let showsValues = false;
    let renderedLayout: ReturnType<typeof resolveSalesSettingLayout> | null = null;
    const roomsWait = createWaitTimer(windowHost, renderCurrentState);
    const rankWait = createWaitTimer(windowHost, renderCurrentState);
    const referenceWait = createWaitTimer(windowHost, () => {
        schedulePendingDataRefresh();
        renderCurrentState();
    });
    let stopped = false;
    let performanceContextSequence = 0;
    let performanceGeneration: number | null = null;
    let performanceOperation: "analyze-surface" | "room-open" | null = null;
    let performanceSelectedScope: string | null = null;
    let performanceWarmth: "revalidate" | "unknown" | "warm" = "unknown";
    const performanceSourceByScope = new Map<string, NextPerformanceSource>();
    let selectedScopeReadyAtOpen = false;
    const hydratingScopeTokens = new Map<string, symbol>();
    const abortController = new AbortController();
    // The callback only asks for the next frame, because redrawing can change the height of the observed element.
    const resizeObserver = new ResizeObserver(() => windowHost.requestAnimationFrame(renderAfterResize));
    const observer = new MutationObserver((records) => {
        if (!shouldReconcileForDomMutations(records)) {
            return;
        }
        if (isOutOfStepWithCards()) {
            reconcile();
        } else {
            scheduleReconcile();
        }
    });
    const unsubscribeDataSource = dataSource.subscribe?.((scopeKey) => {
        scheduleDataRefresh(scopeKey ?? null);
    }) ?? (() => undefined);

    documentHost.addEventListener("click", handleDocumentClick, {
        capture: true,
        signal: abortController.signal
    });
    windowHost.addEventListener("load", scheduleReconcile, { signal: abortController.signal });
    windowHost.addEventListener("pageshow", scheduleReconcile, { signal: abortController.signal });
    windowHost.addEventListener("popstate", scheduleReconcile, { signal: abortController.signal });
    documentHost.addEventListener("visibilitychange", scheduleReconcile, { signal: abortController.signal });
    observer.observe(documentHost.body, {
        attributeFilter: ["aria-hidden", "aria-selected", "class", "data-testid", "hidden", "inert", "style"],
        attributes: true,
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
        const stayDate = resolveStayDate(windowHost.location);
        if (stayDate === null) {
            suspendForInactiveRoute();
            return;
        }
        if (activeStayDate !== null && activeStayDate !== stayDate) {
            resetContext(stayDate, null);
        }
        const isHidden = documentHost.visibilityState === "hidden";
        if (isHidden) {
            stopReadingWhileHidden();
        }
        const nextSurface = resolveSalesSettingClassicSurface(documentHost);
        if (nextSurface === null) {
            waitForNativeSalesSettingSurface();
            return;
        }
        const asOfDate = resolveAsOfDate(documentHost);
        if (activeStayDate !== stayDate || activeAsOfDate !== asOfDate) {
            resetContext(stayDate, asOfDate);
        }
        if (contextBlocked) {
            removeMountedArtifacts();
            setRuntimeMarker("suspended-facility-context-mismatch");
            return;
        }
        surface = nextSurface;
        if (isHidden) {
            ensureMountedRoot(nextSurface);
            setRuntimeMarker("suspended-hidden");
            return;
        }
        if (performanceGeneration === null) {
            beginAnalyzePerformance("analyze-surface");
        }
        ensureMountedRoot(nextSurface);
        markAnalyzeShell();
        if (asOfDate === null) {
            renderCurrentState();
            setRuntimeMarker("comparison-preparing");
            return;
        }
        if (readingSuspended) {
            readingSuspended = false;
            resumeReading(stayDate, asOfDate);
        }
        if (state === "ready") {
            const hotelData = activeData.get("hotel");
            if (
                hotelData !== undefined
                && !rankLoading
                && activeRankSnapshot === null
                && rankLoadError === null
            ) {
                startRankLoad(hotelData.facilityId, stayDate);
            }
        }
        if (state === "idle") {
            startLoadAll(stayDate, asOfDate, true);
        }
    }

    /** The list comes and goes with the standard cards before the browser draws them, so the cards never jump. */
    function isOutOfStepWithCards(): boolean {
        const hasCards = documentHost.querySelector(SALES_SETTING_HEADING_SELECTOR) !== null;
        return !contextBlocked && hasCards !== (root?.isConnected === true);
    }

    function resetContext(stayDate: string, asOfDate: string | null): void {
        loadGeneration += 1;
        rankGeneration += 1;
        dataSource.reset();
        rankStatusDataSource.reset();
        activeStayDate = stayDate;
        activeAsOfDate = asOfDate;
        activeScopes = [];
        activeData = new Map();
        activeCurves = new Map();
        activeRankSnapshot = null;
        rankLoadError = null;
        rankFacilityId = null;
        rankLoading = false;
        scopeBatchLoading = false;
        initialScopeBatchLoading = false;
        contextBlocked = false;
        state = "idle";
        selectedScopeKey = HOTEL_SCOPE_KEY;
        showsValues = false;
        hydratingScopeTokens.clear();
        discardPendingDataRefresh();
        performanceSourceByScope.clear();
        clearPerformanceContext();
        removeMountedArtifacts();
        startWaits();
    }

    function startLoadAll(stayDate: string, asOfDate: string, showLoading: boolean): void {
        const generation = ++loadGeneration;
        dataSource.cancel();
        dirtyScopeKeys.clear();
        dataRefreshPending = false;
        scopeBatchLoading = true;
        initialScopeBatchLoading = showLoading;
        startWaits();
        if (showLoading) {
            state = "loading";
            renderCurrentState();
        }
        void loadAllScopes(generation, stayDate, asOfDate);
    }

    async function loadAllScopes(generation: number, stayDate: string, asOfDate: string): Promise<void> {
        const hotelResult = await dataSource.load(stayDate, asOfDate, "hotel", {
            currentPriority: "critical-current",
            referencePriority: null,
            waitForCurrent: false
        });
        if (!isCurrentLoad(generation, stayDate, asOfDate)) {
            return;
        }
        if (hotelResult.status === "error") {
            scopeBatchLoading = false;
            initialScopeBatchLoading = false;
            if (hotelResult.reason !== "aborted") {
                state = "ready";
                renderCurrentState();
                setRuntimeMarker(hotelResult.reason === "facility-context-mismatch"
                    ? "suspended-facility-context-mismatch"
                    : "comparison-preparing");
            }
            return;
        }
        if (!hasLiveFacilityContextLabel(readLiveFacilityContextHints(documentHost), hotelResult.facilityLabel)) {
            blockMismatchedContext();
            return;
        }
        options.onFacility?.(stayDate, {
            facilityId: hotelResult.facilityId,
            facilityLabel: hotelResult.facilityLabel
        });
        activeScopes = hotelResult.scopes;
        updateAnalyzePerformanceCohort(hotelResult);
        storeScopeData(hotelResult);
        state = "ready";
        rebuildCurves();
        renderCurrentState();
        startRankLoad(hotelResult.facilityId, stayDate);

        const roomScopes = activeScopes.filter((scope) => scope.kind === "roomGroup");
        await Promise.all(roomScopes.map(async (scope) => {
            const result = await dataSource.load(stayDate, asOfDate, scope.key, {
                currentPriority: "visible-current",
                readProfile: scope.key === selectedScopeKey ? "full" : "current-only",
                referencePriority: scope.key === selectedScopeKey ? "selected-reference" : null,
                waitForCurrent: false
            });
            if (!isCurrentLoad(generation, stayDate, asOfDate)) {
                return;
            }
            if (result.status === "ready") {
                storeScopeData(result);
                updateAnalyzePerformanceCohort(result);
                return;
            }
            if (result.reason === "facility-context-mismatch") {
                blockMismatchedContext();
            }
        }));
        if (!isCurrentLoad(generation, stayDate, asOfDate)) {
            return;
        }
        dataSource.prioritize?.(stayDate, asOfDate, "hotel", {
            currentPriority: "critical-current",
            referencePriority: "visible-reference"
        });
        scopeBatchLoading = false;
        initialScopeBatchLoading = false;
        rebuildCurves(new Set(roomScopes.map((scope) => scope.key)));
        renderCurrentState();
        setRuntimeMarker("mounted-classic-ui");
        if (dataRefreshPending || dirtyScopeKeys.size > 0) {
            schedulePendingDataRefresh();
        }
    }

    /** A short read that ends after the full read of a selected room must not drop its references. */
    function storeScopeData(result: Extract<BookingCurveReferenceDataLoadResult, { status: "ready" }>): void {
        if (result.readProfile === "full" || activeData.get(result.scope.key)?.readProfile !== "full") {
            activeData.set(result.scope.key, result);
        }
        awaitReferences(result.scope.key, result.acquisitionDiagnostics?.reference.completion);
    }

    function awaitReferences(scopeKey: string, completion: Promise<void> | undefined): void {
        if (completion === undefined) {
            return;
        }
        awaitedReferences.set(scopeKey, completion);
        void completion.then(() => {
            if (awaitedReferences.get(scopeKey) === completion) {
                awaitedReferences.delete(scopeKey);
                schedulePendingDataRefresh();
            }
        });
    }

    function isCurrentLoad(generation: number, stayDate: string, asOfDate: string): boolean {
        return !stopped
            && generation === loadGeneration
            && activeStayDate === stayDate
            && activeAsOfDate === asOfDate;
    }

    function rebuildCurves(scopeKeys?: ReadonlySet<string>): void {
        measureAnalyzePhase("curveBuild", () => rebuildCurvesNow(scopeKeys));
    }

    function rebuildCurvesNow(scopeKeys?: ReadonlySet<string>): void {
        const curves = scopeKeys === undefined
            ? new Map<string, BookingCurveReferenceViewModel>()
            : new Map(activeCurves);
        for (const [scopeKey, data] of activeData) {
            if (scopeKeys !== undefined && !scopeKeys.has(scopeKey)) {
                continue;
            }
            const rankHistory = resolveRankHistory(data.scope);
            const result = buildBookingCurveReferenceViewModel({
                asOfDate: data.asOfDate,
                facilityId: data.facilityId,
                readStatus: data.readStatus,
                records: data.records,
                rankAssessmentEvents: activeRankSnapshot?.assessmentEvents ?? [],
                rankEvents: rankHistory.status === "ready" ? rankHistory.events : [],
                scope: data.scope,
                secondarySegment: segment === "group" ? "group" : "transient",
                stayDate: data.stayDate
            });
            if (result.status === "ready") {
                curves.set(scopeKey, result.viewModel);
            } else {
                curves.delete(scopeKey);
            }
        }
        activeCurves = curves;
    }

    /** Other rooms keep the segment they were built with until they are selected. */
    function ensureSelectedCurveSegment(): void {
        const curve = activeCurves.get(selectedScopeKey);
        if (curve !== undefined && segment !== "all" && curve.secondarySegment !== segment) {
            rebuildCurves(new Set([selectedScopeKey]));
        }
    }

    function resolveRankHistory(scope: BookingCurveReferenceScope): BookingCurveRankHistoryViewState {
        if (scope.kind !== "roomGroup") {
            return { status: "scope-required" } as const;
        }
        if (activeRankSnapshot !== null) {
            return buildBookingCurveRankHistoryViewState(activeRankSnapshot, scope);
        }
        if (rankLoadError !== null) {
            return { status: "error", reason: rankLoadError } as const;
        }
        return rankLoading ? { status: "loading" } as const : { status: "empty", invalidEventCount: 0 } as const;
    }

    function startRankLoad(facilityId: string, stayDate: string): void {
        if (rankLoading || activeRankSnapshot !== null || rankLoadError !== null) {
            return;
        }
        const generation = ++rankGeneration;
        rankFacilityId = facilityId;
        rankLoading = true;
        rankWait.start();
        if (!scopeBatchLoading) {
            renderCurrentState();
        }
        void rankStatusDataSource.load(facilityId, stayDate).then((result) => {
            if (
                stopped
                || generation !== rankGeneration
                || activeStayDate !== stayDate
                || rankFacilityId !== facilityId
            ) {
                return;
            }
            rankLoading = false;
            if (result.status === "ready") {
                activeRankSnapshot = result.snapshot;
                rankLoadError = null;
                const changes = result.snapshot.assessmentEvents.map(({ reflectedAt }) => Date.parse(reflectedAt));
                if (changes.length > 0) {
                    options.onRateChange?.(stayDate, Math.max(...changes));
                }
            } else if (result.reason !== "aborted") {
                activeRankSnapshot = null;
                rankLoadError = result.reason;
            }
            if (!scopeBatchLoading) {
                if (activeRankSnapshot !== null) {
                    rebuildAllRoomCurves();
                }
                renderCurrentState();
            }
        });
    }

    function rebuildAllRoomCurves(): void {
        const scopeKeys = new Set(activeScopes
            .filter((scope) => scope.kind === "roomGroup")
            .map((scope) => scope.key));
        if (scopeKeys.size > 0) {
            rebuildCurves(scopeKeys);
        }
    }

    function rankState(): SalesSettingClassicRankState {
        return {
            error: rankLoadError,
            loading: rankLoading,
            snapshot: activeRankSnapshot
        };
    }

    function ensureMountedRoot(nextSurface: SalesSettingClassicSurface): void {
        const candidates = Array.from(
            documentHost.querySelectorAll<HTMLElement>(`[${SALES_SETTING_CLASSIC_ROOT_ATTRIBUTE}]`)
        );
        if (candidates.length > 1) {
            stop("suspended-duplicate-root");
            return;
        }
        const candidate = candidates[0] ?? null;
        if (candidate !== null && candidate.parentElement !== nextSurface.mountTarget) {
            candidate.remove();
        }
        if (root?.isConnected !== true || root.parentElement !== nextSurface.mountTarget) {
            root = candidate?.parentElement === nextSurface.mountTarget
                ? candidate
                : createSalesSettingClassicRoot(documentHost);
            nextSurface.mountTarget.insertBefore(root, nextSurface.insertionAnchor);
            ensureSalesSettingClassicStyles(documentHost);
            resizeObserver.disconnect();
            resizeObserver.observe(nextSurface.mountTarget);
            renderCurrentState();
            return;
        }
        if (root.nextElementSibling !== nextSurface.insertionAnchor) {
            nextSurface.mountTarget.insertBefore(root, nextSurface.insertionAnchor);
        }
        ensureSalesSettingClassicStyles(documentHost);
    }

    function renderCurrentState(): void {
        measureAnalyzePhase("curveRender", renderCurrentStateNow);
        flushAnalyzePerformance();
    }

    function renderCurrentStateNow(): void {
        if (root === null || !root.isConnected || surface === null) {
            return;
        }
        const model = state === "ready"
            ? buildSalesSettingClassicViewModel({
                curves: Array.from(activeCurves.values()),
                rankState: rankState(),
                scopes: sortScopesByCard(activeScopes, surface.nativeCards),
                todayDate: getJstTodayDate()
            })
            : null;
        const rows = model === null || model.cards.length === 0
            ? createPlaceholderRows(surface)
            : buildSalesSettingRoomRows(model, segment);
        const pendingScopes = resolvePendingScopes(rows);
        const rankPending = !rankWait.expired
            && activeRankSnapshot === null
            && rankLoadError === null
            && (state !== "ready" || activeScopes.length > 0);
        const rowState = {
            pendingScopes,
            rankPending,
            rankUnavailable: activeRankSnapshot === null && !rankPending,
            segment
        };
        options.onRooms?.(new Map(listRowsByCard(surface, rows).map(([cardElement, row]) => (
            [cardElement, describeRoomChanges(row, rowState)]
        ))));
        renderedLayout = resolveSalesSettingLayout(surface.mountTarget.clientWidth);
        renderSalesSettingClassic(root, {
            ...rowState,
            canJump: findNativeCard(selectedScopeKey) !== null,
            canSelect: activeScopes.length > 0,
            curve: activeCurves.get(selectedScopeKey) ?? null,
            layout: renderedLayout,
            notice: resolveNotice(rows, pendingScopes),
            referencePending: isSelectedReferencePending(),
            rows,
            selectedScopeKey,
            showsValues,
            status: model === null ? "loading" : "ready",
            visibility
        });
        if (model === null) {
            markAnalyzeShell();
        } else {
            recordAnalyzeMilestones(model);
        }
    }

    function listRowsByCard(
        { nativeCards }: SalesSettingClassicSurface,
        rows: readonly SalesSettingRoomRow[]
    ): [HTMLElement, SalesSettingRoomRow][] {
        const matched = new Map(mapNativeCards(nativeCards, activeScopes).map((card) => [card.cardElement, card.scopeKey]));
        return nativeCards.flatMap(({ cardElement }, index) => {
            const scopeKey = matched.get(cardElement) ?? getPlaceholderKey(index);
            const row = rows.find((item) => item.scopeKey === scopeKey);
            return row === undefined ? [] : [[cardElement, row]];
        });
    }

    /** Reserves the final number of rows from the standard cards before any scope is known. */
    function createPlaceholderRows(currentSurface: SalesSettingClassicSurface): SalesSettingRoomRow[] {
        return [
            { label: SALES_SETTING_HOTEL_LABEL, scopeKey: HOTEL_SCOPE_KEY },
            ...currentSurface.nativeCards.map((card, index) => ({
                label: card.roomLabel,
                scopeKey: getPlaceholderKey(index)
            }))
        ].map((row) => ({
            ...row,
            capacityRooms: null,
            changes: CHANGE_DAYS.map(() => null),
            rank: null,
            segmentRooms: null,
            totalRooms: null
        }));
    }

    function resolvePendingScopes(rows: readonly SalesSettingRoomRow[]): Set<string> {
        if (roomsWait.expired) {
            return new Set();
        }
        const pending = new Set(rows
            .map((row) => row.scopeKey)
            .filter((scopeKey) => state !== "ready" || isCurrentPending(scopeKey)));
        if (pending.size > 0) {
            // The hotel total is the sum of every room.
            pending.add(HOTEL_SCOPE_KEY);
        }
        return pending;
    }

    function isCurrentPending(scopeKey: string): boolean {
        const data = activeData.get(scopeKey);
        return data === undefined ? scopeBatchLoading : isCurrentRevalidating(data);
    }

    function isSelectedReferencePending(): boolean {
        return !referenceWait.expired
            && (state !== "ready" || activeScopes.length > 0)
            && isReferenceUnread(selectedScopeKey);
    }

    function isReferenceUnread(scopeKey: string): boolean {
        const data = activeData.get(scopeKey);
        if (data === undefined || data.readProfile !== "full" || hydratingScopeTokens.has(scopeKey)) {
            return true;
        }
        const diagnostics = data.acquisitionDiagnostics;
        return diagnostics?.referenceDeferred === true
            // Not requested yet, so the number of outstanding reads is unknown and only the lines can tell.
            ? !hasReferenceLines(activeCurves.get(scopeKey) ?? null)
            : (diagnostics?.reference.dueTaskCount ?? 0) > 0;
    }

    function resolveNotice(
        rows: readonly SalesSettingRoomRow[],
        pendingScopes: ReadonlySet<string>
    ): string | null {
        // A stored source without a value is a fact about the room, and reloading would not change it.
        const hasUnreadRoom = rows.some(({ scopeKey }) => {
            const data = activeData.get(scopeKey);
            return !pendingScopes.has(scopeKey)
                && (data === undefined || data.readStatus.status !== "ready" || isCurrentRevalidating(data));
        });
        if (hasUnreadRoom) {
            return UNREAD_ROOMS_NOTICE;
        }
        return rankLoadError === null ? null : UNREAD_RANKS_NOTICE;
    }

    function startWaits(): void {
        roomsWait.start();
        rankWait.start();
        referenceWait.start();
    }

    function clearWaits(): void {
        for (const wait of [roomsWait, rankWait, referenceWait]) {
            wait.clear();
        }
    }

    function beginAnalyzePerformance(
        operation: "analyze-surface" | "room-open",
        scopeKey: string | null = null
    ): void {
        const recorder = options.performanceRecorder;
        performanceOperation = operation;
        performanceSelectedScope = operation === "room-open" ? scopeKey : null;
        selectedScopeReadyAtOpen = scopeKey !== null && activeData.has(scopeKey);
        if (scopeKey !== null && isCurrentRevalidating(activeData.get(scopeKey))) {
            selectedScopeReadyAtOpen = false;
        }
        performanceWarmth = selectedScopeReadyAtOpen ? "warm" : "unknown";
        if (recorder === undefined) {
            performanceGeneration = null;
            return;
        }
        performanceContextSequence += 1;
        performanceGeneration = recorder.beginContext({
            contextToken: String(performanceContextSequence),
            operation,
            roomBand: resolveNextPerformanceRoomBand(roomScopeCount()),
            route: "analyze",
            warmth: performanceWarmth
        });
        recorder.mark(performanceGeneration, {
            name: "surfaceObserved",
            outcome: "ready",
            source: "none"
        });
    }

    function markAnalyzeShell(): void {
        const recorder = options.performanceRecorder;
        if (recorder === undefined || performanceGeneration === null) {
            return;
        }
        recorder.mark(performanceGeneration, {
            name: "shellPainted",
            outcome: "ready",
            source: "none"
        });
    }

    function measureAnalyzePhase<T>(
        name: "curveBuild" | "curveRender",
        run: () => T
    ): T {
        const recorder = options.performanceRecorder;
        if (recorder === undefined || performanceGeneration === null) {
            return run();
        }
        return recorder.measurePhase(performanceGeneration, name, run);
    }

    function measureAnalyzeAsyncPhase<T>(
        name: "referenceRead",
        run: () => Promise<T>
    ): Promise<T> {
        const recorder = options.performanceRecorder;
        if (recorder === undefined || performanceGeneration === null) {
            return run();
        }
        return recorder.measureAsyncPhase(performanceGeneration, name, run);
    }

    function flushAnalyzePerformance(): void {
        const recorder = options.performanceRecorder;
        if (recorder !== undefined && performanceGeneration !== null) {
            recorder.flush(performanceGeneration);
        }
    }

    function updateAnalyzePerformanceCohort(
        result: Extract<BookingCurveReferenceDataLoadResult, { status: "ready" }>
    ): void {
        const recorder = options.performanceRecorder;
        if (recorder === undefined || performanceGeneration === null) {
            return;
        }
        if (result.acquisitionDiagnostics !== undefined) {
            performanceWarmth = result.acquisitionDiagnostics.current.dueTaskCount > 0
                ? "revalidate"
                : performanceWarmth === "unknown" ? "warm" : performanceWarmth;
            if (result.acquisitionDiagnostics.current.dueTaskCount > 0) {
                performanceSourceByScope.set(
                    result.scope.key,
                    result.records.length > 0 ? "mixed" : "network"
                );
            } else if (!performanceSourceByScope.has(result.scope.key)) {
                performanceSourceByScope.set(result.scope.key, "cache");
            }
        }
        recorder.setCohort(performanceGeneration, {
            roomBand: resolveNextPerformanceRoomBand(roomScopeCount()),
            warmth: performanceWarmth
        });
    }

    function recordAnalyzeMilestones(
        model: ReturnType<typeof buildSalesSettingClassicViewModel>
    ): void {
        const recorder = options.performanceRecorder;
        const generation = performanceGeneration;
        if (recorder === undefined || generation === null) {
            return;
        }
        markAnalyzeShell();
        if (performanceOperation === "analyze-surface") {
            const hotelData = activeData.get("hotel");
            const hotelCurrentReady = isExactCurrentReady(model.overall.curve);
            if (hotelData !== undefined && !isCurrentRevalidating(hotelData)) {
                recorder.mark(generation, {
                    freshness: hotelCurrentReady ? "fresh" : "unknown",
                    name: "overallSettled",
                    outcome: hotelCurrentReady ? "ready" : "partial",
                    source: acquisitionSource(hotelData)
                });
            }
            if (!scopeBatchLoading) {
                const requiredRoomScopes = model.cards.length;
                const readyRequiredRoomScopes = model.cards.filter((card) => (
                    isExactCurrentReady(card.curve)
                    && !isCurrentRevalidating(activeData.get(card.scope.key))
                )).length;
                const revalidationPending = model.cards.some((card) => (
                    isCurrentRevalidating(activeData.get(card.scope.key))
                ));
                if (!revalidationPending) {
                    recorder.mark(generation, {
                        counts: {
                            readyRequiredRoomScopes,
                            requiredRoomScopes
                        },
                        freshness: readyRequiredRoomScopes === requiredRoomScopes
                            && requiredRoomScopes > 0 ? "fresh" : "unknown",
                        name: "allRoomSummarySettled",
                        outcome: requiredRoomScopes > 0
                            && readyRequiredRoomScopes === requiredRoomScopes
                            ? "ready"
                            : "partial",
                        source: combineAcquisitionSources(Array.from(activeData.values()))
                    });
                }
            }
            return;
        }
        if (performanceOperation !== "room-open" || performanceSelectedScope === null) {
            return;
        }
        const selectedCard = model.cards.find(
            (card) => card.scope.key === performanceSelectedScope
        );
        if (selectedCard === undefined) {
            return;
        }
        const selectedData = activeData.get(performanceSelectedScope);
        const currentReady = isExactCurrentReady(selectedCard.curve)
            && !isCurrentRevalidating(selectedData);
        if (currentReady) {
            recorder.mark(generation, {
                freshness: "fresh",
                name: "selectedRoomCurrentSettled",
                outcome: "ready",
                source: selectedScopeReadyAtOpen
                    ? "cache"
                    : selectedData === undefined ? "mixed" : acquisitionSource(selectedData)
            });
        } else if (!scopeBatchLoading && selectedData !== undefined) {
            recorder.mark(generation, {
                freshness: "unknown",
                name: "selectedRoomCurrentSettled",
                outcome: "partial",
                source: acquisitionSource(selectedData)
            });
        }
        const referenceReady = selectedCard.curve !== null
            && selectedCard.curve.panels
                .filter((panel) => panel.segment === "all")
                .every((panel) => (
                    (!visibility.recent || isReferenceSeriesReady(panel.recent))
                    && (!visibility.seasonal || isReferenceSeriesReady(panel.seasonal))
                ));
        const rankSettled = selectedCard.rankHistory.status === "ready"
            || selectedCard.rankHistory.status === "empty";
        if (currentReady && referenceReady && rankSettled) {
            recorder.mark(generation, {
                freshness: "unknown",
                name: "selectedRoomEvidenceSettled",
                outcome: "ready",
                source: "mixed"
            });
        } else if (selectedCard.rankHistory.status === "error") {
            recorder.mark(generation, {
                freshness: "unknown",
                name: "selectedRoomEvidenceSettled",
                outcome: selectedCard.rankHistory.reason === "aborted" ? "aborted" : "error",
                source: "network"
            });
        } else if (
            currentReady
            && rankSettled
            && selectedData?.acquisitionDiagnostics?.referenceDeferred === false
            && selectedData?.acquisitionDiagnostics?.reference.dueTaskCount === 0
        ) {
            recorder.mark(generation, {
                freshness: "unknown",
                name: "selectedRoomEvidenceSettled",
                outcome: "partial",
                source: "mixed"
            });
        }
    }

    function roomScopeCount(): number {
        return activeScopes.filter((scope) => scope.kind === "roomGroup").length;
    }

    function acquisitionSource(
        data: Extract<BookingCurveReferenceDataLoadResult, { status: "ready" }>
    ): NextPerformanceSource {
        const trackedSource = performanceSourceByScope.get(data.scope.key);
        if (trackedSource !== undefined) {
            return trackedSource;
        }
        return data.acquisitionDiagnostics?.current.dueTaskCount === undefined
            ? "cache"
            : data.acquisitionDiagnostics.current.dueTaskCount > 0 ? "network" : "cache";
    }

    function isCurrentRevalidating(
        data: Extract<BookingCurveReferenceDataLoadResult, { status: "ready" }> | undefined
    ): boolean {
        return (data?.acquisitionDiagnostics?.current.dueTaskCount ?? 0) > 0;
    }

    function combineAcquisitionSources(
        data: readonly Extract<BookingCurveReferenceDataLoadResult, { status: "ready" }>[]
    ): NextPerformanceSource {
        const sources = new Set(data.map(acquisitionSource));
        return sources.size > 1 ? "mixed" : sources.values().next().value ?? "cache";
    }

    function handleDocumentClick(event: MouseEvent): void {
        if (stopped || root === null || !(event.target instanceof Element) || !root.contains(event.target)) {
            return;
        }
        const { target } = event;
        const nextSegment = parseSegment(target.closest(`[${SALES_SETTING_SEGMENT_ATTRIBUTE}]`)
            ?.getAttribute(SALES_SETTING_SEGMENT_ATTRIBUTE));
        if (nextSegment !== null) {
            segment = nextSegment;
            ensureSelectedCurveSegment();
            renderCurrentState();
            return;
        }
        const referenceId = target.closest(`[${BOOKING_CURVE_REFERENCE_VISIBILITY_ATTRIBUTE}]`)
            ?.getAttribute(BOOKING_CURVE_REFERENCE_VISIBILITY_ATTRIBUTE);
        if (referenceId === "recent" || referenceId === "seasonal") {
            visibility = { ...visibility, [referenceId]: !visibility[referenceId] };
            renderCurrentState();
            return;
        }
        if (target.closest(`[${SALES_SETTING_VALUES_ATTRIBUTE}]`) !== null) {
            showsValues = !showsValues;
            renderCurrentState();
            return;
        }
        if (target.closest(`[${SALES_SETTING_JUMP_ATTRIBUTE}]`) !== null) {
            findNativeCard(selectedScopeKey)?.cardElement.scrollIntoView({ block: "start" });
            return;
        }
        const scopeKey = target.closest(`[${SALES_SETTING_ROOM_ATTRIBUTE}]`)
            ?.getAttribute(SALES_SETTING_ROOM_ATTRIBUTE) ?? null;
        if (scopeKey !== null && activeScopes.some((scope) => scope.key === scopeKey)) {
            selectScope(scopeKey);
        }
    }

    function selectScope(scopeKey: string): void {
        if (scopeKey === selectedScopeKey) {
            return;
        }
        selectedScopeKey = scopeKey;
        referenceWait.start();
        if (scopeKey !== HOTEL_SCOPE_KEY) {
            beginAnalyzePerformance("room-open", scopeKey);
            if (activeStayDate !== null && activeAsOfDate !== null) {
                hydrateSelectedScope(activeStayDate, activeAsOfDate, scopeKey);
            }
        }
        ensureSelectedCurveSegment();
        renderCurrentState();
    }

    function findNativeCard(scopeKey: string): SalesSettingClassicNativeCard | null {
        return surface === null
            ? null
            : mapNativeCards(surface.nativeCards, activeScopes).find((card) => card.scopeKey === scopeKey) ?? null;
    }

    function hydrateSelectedScope(stayDate: string, asOfDate: string, scopeKey: string): void {
        if (hydratingScopeTokens.has(scopeKey)) {
            return;
        }
        const hydrationToken = Symbol(scopeKey);
        hydratingScopeTokens.set(scopeKey, hydrationToken);
        void measureAnalyzeAsyncPhase("referenceRead", () => dataSource.load(
            stayDate,
            asOfDate,
            scopeKey,
            {
            currentPriority: "visible-current",
            readProfile: "full",
            referencePriority: "selected-reference",
            waitForCurrent: false
            }
        )).then((result) => {
            if (
                stopped
                || activeStayDate !== stayDate
                || activeAsOfDate !== asOfDate
            ) {
                return;
            }
            if (result.status === "ready") {
                storeScopeData(result);
                updateAnalyzePerformanceCohort(result);
                hydratingScopeTokens.delete(scopeKey);
                rebuildCurves(new Set([scopeKey]));
                renderCurrentState();
                return;
            }
            if (result.reason === "facility-context-mismatch") {
                blockMismatchedContext();
            }
        }).finally(() => {
            if (hydratingScopeTokens.get(scopeKey) === hydrationToken) {
                hydratingScopeTokens.delete(scopeKey);
            }
        });
    }

    function renderAfterResize(): void {
        if (stopped || surface === null || renderedLayout === null) {
            return;
        }
        const next = resolveSalesSettingLayout(surface.mountTarget.clientWidth);
        if (next.curveWidth !== renderedLayout.curveWidth || next.listWidth !== renderedLayout.listWidth) {
            renderCurrentState();
        }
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

    function scheduleDataRefresh(scopeKey: string | null): void {
        if (scopeKey === null) {
            dirtyScopeKeys.add("*");
        } else if (scopeKey !== "") {
            dirtyScopeKeys.add(scopeKey);
        }
        referenceWait.extend();
        if (!isWaitingForReferencesOnly()) {
            schedulePendingDataRefresh();
        }
    }

    /** Missing references are read together after the last one, because each reading slows the others down. */
    function isWaitingForReferencesOnly(): boolean {
        return dirtyScopeKeys.size > 0 && Array.from(dirtyScopeKeys).every((scopeKey) => (
            awaitedReferences.has(scopeKey)
            && activeData.get(scopeKey)?.acquisitionDiagnostics?.current.dueTaskCount === 0
        ));
    }

    function schedulePendingDataRefresh(): void {
        if (
            stopped
            || readingSuspended
            || activeStayDate === null
            || activeAsOfDate === null
            || root === null
            || !root.isConnected
            || surface === null
        ) {
            return;
        }
        if (scopeBatchLoading) {
            dataRefreshPending = true;
            return;
        }
        if (
            state !== "ready"
            || dirtyScopeKeys.size === 0
            || scheduledDataRefreshTimer !== null
        ) {
            return;
        }
        dataRefreshPending = false;
        scheduledDataRefreshTimer = windowHost.setTimeout(() => {
            scheduledDataRefreshTimer = null;
            if (
                stopped
                || activeStayDate === null
                || activeAsOfDate === null
                || scopeBatchLoading
                || root === null
                || !root.isConnected
                || surface === null
            ) {
                return;
            }
            const requestedScopeKeys = takeDirtyScopeKeys();
            if (requestedScopeKeys.length === 0) {
                return;
            }
            startScopeRefresh(activeStayDate, activeAsOfDate, requestedScopeKeys);
        }, 250);
    }

    function takeDirtyScopeKeys(): string[] {
        const refreshAll = dirtyScopeKeys.has("*");
        const requested = new Set(dirtyScopeKeys);
        dirtyScopeKeys.clear();
        return activeScopes
            .filter((scope) => refreshAll || requested.has(scope.key))
            .map((scope) => scope.key);
    }

    function startScopeRefresh(
        stayDate: string,
        asOfDate: string,
        scopeKeys: readonly string[]
    ): void {
        const generation = ++loadGeneration;
        scopeBatchLoading = true;
        initialScopeBatchLoading = false;
        dataRefreshPending = false;
        void refreshScopes(generation, stayDate, asOfDate, scopeKeys);
    }

    async function refreshScopes(
        generation: number,
        stayDate: string,
        asOfDate: string,
        scopeKeys: readonly string[]
    ): Promise<void> {
        const requested = new Set(scopeKeys);
        const scopes = activeScopes.filter((scope) => requested.has(scope.key));
        const results = await Promise.all(scopes.map((scope) => measureAnalyzeAsyncPhase(
            "referenceRead",
            () => dataSource.load(
                stayDate,
                asOfDate,
                scope.key,
                {
                    currentPriority: scope.kind === "hotel" ? "critical-current" : "visible-current",
                    readProfile: scope.kind === "hotel"
                        || scope.key === selectedScopeKey
                        || activeData.get(scope.key)?.readProfile === "full"
                        ? "full"
                        : "current-only",
                    referencePriority: scope.kind === "hotel"
                        ? "visible-reference"
                        : scope.key === selectedScopeKey
                            ? "selected-reference"
                            : null,
                    waitForCurrent: false
                }
            )
        )));
        if (!isCurrentLoad(generation, stayDate, asOfDate)) {
            return;
        }
        for (const result of results) {
            if (result.status === "ready") {
                storeScopeData(result);
                updateAnalyzePerformanceCohort(result);
                continue;
            }
            if (result.reason === "facility-context-mismatch") {
                blockMismatchedContext();
                return;
            }
        }
        scopeBatchLoading = false;
        rebuildCurves(requested);
        renderCurrentState();
        setRuntimeMarker("mounted-classic-ui");
        if (dataRefreshPending || dirtyScopeKeys.size > 0) {
            schedulePendingDataRefresh();
        }
    }

    function discardPendingDataRefresh(): void {
        cancelScheduledDataRefresh();
        dirtyScopeKeys.clear();
    }

    /** The scopes stay marked, so they are read when reading resumes. */
    function cancelScheduledDataRefresh(): void {
        if (scheduledDataRefreshTimer !== null) {
            windowHost.clearTimeout(scheduledDataRefreshTimer);
            scheduledDataRefreshTimer = null;
        }
        dataRefreshPending = false;
    }

    function blockMismatchedContext(): void {
        loadGeneration += 1;
        rankGeneration += 1;
        dataSource.cancel();
        rankStatusDataSource.cancel();
        rankFacilityId = null;
        scopeBatchLoading = false;
        initialScopeBatchLoading = false;
        discardPendingDataRefresh();
        contextBlocked = true;
        removeMountedArtifacts();
        setRuntimeMarker("suspended-facility-context-mismatch");
    }

    function suspendForInactiveRoute(): void {
        if (activeStayDate === null && root === null) {
            setRuntimeMarker("suspended-route");
            return;
        }
        loadGeneration += 1;
        rankGeneration += 1;
        dataSource.reset();
        rankStatusDataSource.reset();
        activeStayDate = null;
        activeAsOfDate = null;
        activeScopes = [];
        activeData = new Map();
        activeCurves = new Map();
        activeRankSnapshot = null;
        rankLoadError = null;
        rankFacilityId = null;
        rankLoading = false;
        scopeBatchLoading = false;
        initialScopeBatchLoading = false;
        contextBlocked = false;
        state = "idle";
        selectedScopeKey = HOTEL_SCOPE_KEY;
        showsValues = false;
        hydratingScopeTokens.clear();
        discardPendingDataRefresh();
        clearPerformanceContext();
        removeMountedArtifacts();
        setRuntimeMarker("suspended-route");
    }

    /** The list stays mounted, so the standard cards are in the same place when the browser tab is shown again. */
    function stopReadingWhileHidden(): void {
        readingSuspended = true;
        cancelScheduledDataRefresh();
        clearPerformanceContext();
        if (rankLoading) {
            rankGeneration += 1;
            activeRankSnapshot = null;
            rankLoadError = null;
            rankFacilityId = null;
            rankLoading = false;
            rebuildCurves();
        }
        rankStatusDataSource.cancel();
        cancelScopeBatchForInactiveSurface();
        dataSource.cancel();
        hydratingScopeTokens.clear();
        clearWaits();
    }

    /** Reads what was stored meanwhile and asks again only for the sources that are still missing. */
    function resumeReading(stayDate: string, asOfDate: string): void {
        if (state !== "ready") {
            return;
        }
        const dirty = new Set(takeDirtyScopeKeys());
        const unfinishedScopeKeys = activeScopes
            .map((scope) => scope.key)
            .filter((scopeKey) => (
                dirty.has(scopeKey)
                || !activeData.has(scopeKey)
                || isCurrentRevalidating(activeData.get(scopeKey))
                || ((scopeKey === HOTEL_SCOPE_KEY || scopeKey === selectedScopeKey) && isReferenceUnread(scopeKey))
            ));
        if (unfinishedScopeKeys.length > 0) {
            startWaits();
            startScopeRefresh(stayDate, asOfDate, unfinishedScopeKeys);
        }
        renderCurrentState();
        setRuntimeMarker("mounted-classic-ui");
    }

    function waitForNativeSalesSettingSurface(): void {
        readingSuspended = true;
        cancelScheduledDataRefresh();
        clearPerformanceContext();
        cancelScopeBatchForInactiveSurface();
        removeMountedArtifacts();
        setRuntimeMarker("waiting-native-sales-setting");
    }

    function cancelScopeBatchForInactiveSurface(): void {
        if (!scopeBatchLoading) {
            return;
        }
        const clearInitialBatch = initialScopeBatchLoading;
        loadGeneration += 1;
        dataSource.cancel();
        scopeBatchLoading = false;
        initialScopeBatchLoading = false;
        if (clearInitialBatch) {
            state = "idle";
            activeData = new Map();
            activeCurves = new Map();
            activeScopes = [];
        } else {
            dirtyScopeKeys.add("*");
        }
    }

    function removeMountedArtifacts(): void {
        // The standard cards can leave the page with the root inside, where a document query no longer finds it.
        root?.remove();
        removeSalesSettingClassicArtifacts(documentHost);
        resizeObserver.disconnect();
        root = null;
        surface = null;
        renderedLayout = null;
    }

    function setRuntimeMarker(value: string): void {
        documentHost.documentElement.setAttribute(NEXT_SALES_SETTING_STATE_ATTRIBUTE, value);
    }

    function clearPerformanceContext(): void {
        if (performanceGeneration !== null) {
            options.performanceRecorder?.clear(performanceGeneration);
        }
        performanceGeneration = null;
        performanceOperation = null;
        performanceSelectedScope = null;
        selectedScopeReadyAtOpen = false;
        performanceWarmth = "unknown";
        performanceSourceByScope.clear();
    }

    function stop(finalState = "stopped-classic-ui"): void {
        if (stopped) {
            return;
        }
        stopped = true;
        clearPerformanceContext();
        loadGeneration += 1;
        rankGeneration += 1;
        unsubscribeDataSource();
        dataSource.stop();
        rankStatusDataSource.stop();
        abortController.abort();
        observer.disconnect();
        clearWaits();
        if (scheduledReconcileTimer !== null) {
            windowHost.clearTimeout(scheduledReconcileTimer);
            scheduledReconcileTimer = null;
        }
        discardPendingDataRefresh();
        removeMountedArtifacts();
        setRuntimeMarker(finalState);
    }
}

function isExactCurrentReady(curve: BookingCurveReferenceViewModel | null): boolean {
    const current = curve?.panels.find((panel) => panel.segment === "all")?.current;
    return current !== undefined
        && current.missingReason === null
        && current.points.some((point) => point.value !== null);
}

function hasReferenceLines(curve: BookingCurveReferenceViewModel | null): boolean {
    return curve !== null
        && curve.panels.some((panel) => isReferenceSeriesReady(panel.recent))
        && curve.panels.some((panel) => isReferenceSeriesReady(panel.seasonal));
}

function isReferenceSeriesReady(
    series: BookingCurveReferenceViewModel["panels"][number]["recent"]
): boolean {
    return series.missingReason === null
        && series.points.some((point) => point.value !== null);
}

export function resolveSalesSettingClassicSurface(documentHost: Document): SalesSettingClassicSurface | null {
    const headings = Array.from(documentHost.querySelectorAll<HTMLElement>(SALES_SETTING_HEADING_SELECTOR))
        .filter(isVisiblyRendered);
    const nativeCards: Omit<SalesSettingClassicNativeCard, "scopeKey">[] = [];
    for (const heading of headings) {
        const cardElement = resolveNativeCardElement(heading);
        if (cardElement === null) {
            continue;
        }
        const roomLabelElement = cardElement.querySelector<HTMLElement>(SALES_SETTING_ROOM_LABEL_SELECTOR);
        const roomLabel = normalizeRoomLabel(roomLabelElement?.textContent ?? "");
        if (roomLabel === "") {
            continue;
        }
        nativeCards.push({ cardElement, roomLabel });
    }
    const distinctCards = nativeCards.filter((card, index, all) => (
        all.findIndex((candidate) => candidate.cardElement === card.cardElement) === index
    ));
    const insertionAnchor = distinctCards[0]?.cardElement ?? null;
    const mountTarget = insertionAnchor?.parentElement ?? null;
    return insertionAnchor !== null && mountTarget instanceof HTMLElement
        ? { insertionAnchor, mountTarget, nativeCards: distinctCards }
        : null;
}

function getPlaceholderKey(index: number): string {
    return `pending:${index}`;
}

function resolveNativeCardElement(heading: HTMLElement): HTMLElement | null {
    let candidate: HTMLElement | null = heading;
    while (candidate !== null && !candidate.matches("main, body, html")) {
        if (
            candidate.querySelector(SALES_SETTING_ROOM_LABEL_SELECTOR) !== null
            && candidate.querySelector(SALES_SETTING_DETAIL_SELECTOR) !== null
            && candidate.querySelectorAll(SALES_SETTING_HEADING_SELECTOR).length === 1
        ) {
            return candidate;
        }
        candidate = candidate.parentElement;
    }
    return heading.parentElement;
}

/** The list follows the standard cards from top to bottom. Rooms without a card come last. */
function sortScopesByCard(
    scopes: readonly BookingCurveReferenceScope[],
    cards: SalesSettingClassicSurface["nativeCards"]
): BookingCurveReferenceScope[] {
    const cardKeys = mapNativeCards(cards, scopes).map((card) => card.scopeKey);
    const position = (scope: BookingCurveReferenceScope): number => {
        const index = cardKeys.indexOf(scope.key);
        return index < 0 ? cardKeys.length : index;
    };
    return scopes.slice().sort((left, right) => position(left) - position(right));
}

function mapNativeCards(
    cards: readonly Omit<SalesSettingClassicNativeCard, "scopeKey">[],
    scopes: readonly BookingCurveReferenceScope[]
): SalesSettingClassicNativeCard[] {
    const unmatchedScopes = scopes.filter((scope) => scope.kind === "roomGroup").slice();
    return cards.flatMap((card) => {
        const index = unmatchedScopes.findIndex((scope) => normalizeRoomLabel(scope.label) === card.roomLabel);
        if (index < 0) {
            return [];
        }
        const [scope] = unmatchedScopes.splice(index, 1);
        if (scope === undefined) {
            return [];
        }
        return [{ ...card, scopeKey: scope.key }];
    });
}
