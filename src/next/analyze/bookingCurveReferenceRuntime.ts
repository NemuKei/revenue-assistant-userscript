import type { CurveSegment } from "../../curveCore";
import { getJstTodayDate } from "../jstToday";
import {
    hasLiveFacilityContextLabel,
    readLiveFacilityContextHints
} from "../live/liveCalendarDomAdapter";
import { parseLiveAsOfDate } from "../live/liveTopPageContext";
import { shouldReconcileForDomMutations } from "../runtimeDomMutation";
import { detectLegacyClassicRuntime } from "../runtimeLease";
import { parseSegment } from "../ui/segmentButtons";
import { createWaitTimer, UNREAD_RANKS_NOTICE, UNREAD_ROOMS_NOTICE, type WaitTimer } from "../ui/waitTimer";
import { BOOKING_CURVE_REFERENCE_VISIBILITY_ATTRIBUTE } from "./bookingCurveChart";
import { resolveLeadDays } from "./bookingCurveComparison";
import {
    buildBookingCurveRankHistoryViewState,
    type BookingCurveRankStatusSnapshot
} from "./bookingCurveRankMarkerModel";
import {
    createBookingCurveRankStatusDataSource,
    type BookingCurveRankStatusDataSource,
    type BookingCurveRankStatusLoadResult
} from "./bookingCurveRankStatusDataSource";
import {
    createBookingCurveReferenceDataSource,
    type BookingCurveReferenceDataLoadResult,
    type BookingCurveReferenceDataSource,
    type BookingCurveReferenceScope
} from "./bookingCurveReferenceDataSource";
import {
    buildBookingCurveReferenceViewModel,
    type BookingCurveReferenceSecondarySegment,
    type BookingCurveReferenceVisibility,
    type BookingCurveReferenceViewModel
} from "./bookingCurveReferenceModel";
import {
    BOOKING_CURVE_REFERENCE_ROOT_ATTRIBUTE,
    BOOKING_CURVE_REFERENCE_SCOPE_ATTRIBUTE,
    BOOKING_CURVE_REFERENCE_SEGMENT_ATTRIBUTE,
    BOOKING_CURVE_REFERENCE_VALUES_ATTRIBUTE,
    createBookingCurveReferenceRoot,
    ensureBookingCurveReferenceStyles,
    removeBookingCurveReferenceArtifacts,
    renderBookingCurveReference
} from "./bookingCurveReferenceView";
import {
    isStandardRoomButton,
    isVisiblyRendered,
    normalizeRoomLabel,
    readStandardRoomChoice
} from "./standardAnalyzePage";

const NEXT_BOOKING_CURVE_STATE_ATTRIBUTE = "data-ra-next-booking-curve-state";
/** Sits between the standard room buttons and the standard charts. */
const STANDARD_CHART_HEADER_SELECTOR = '[data-testid="booking-curve-main-chart-header"]';
const HOTEL_SCOPE_KEY = "hotel";

type ReadyData = Extract<BookingCurveReferenceDataLoadResult, { status: "ready" }>;

interface BuiltCurve {
    curve: BookingCurveReferenceViewModel | null;
    data: ReadyData;
    rankSnapshot: BookingCurveRankStatusSnapshot | null;
    secondarySegment: BookingCurveReferenceSecondarySegment;
}

interface BookingCurveSurface {
    anchor: HTMLElement;
    mountTarget: HTMLElement;
}

export interface BookingCurveReferenceRuntimeHandle {
    reconcile(): void;
    stop(): void;
}

export interface StartBookingCurveReferenceRuntimeOptions {
    dataSource?: BookingCurveReferenceDataSource;
    rankStatusDataSource?: BookingCurveRankStatusDataSource;
    resolveAsOfDate?: (documentHost: Document) => string | null;
    resolveStayDate?: (location: Location) => string | null;
}

export function parseBookingCurveReferenceAnalyzeStayDate(pathname: string): string | null {
    const match = /^\/analyze\/(\d{4})-(\d{2})-(\d{2})\/?$/u.exec(pathname.trim());
    if (match === null) {
        return null;
    }
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year
        && date.getUTCMonth() === month - 1
        && date.getUTCDate() === day
        ? `${match[1]}${match[2]}${match[3]}`
        : null;
}

export function startBookingCurveReferenceRuntime(
    documentHost: Document = document,
    windowHost: Window = window,
    options: StartBookingCurveReferenceRuntimeOptions = {}
): BookingCurveReferenceRuntimeHandle {
    const dataSource = options.dataSource ?? createBookingCurveReferenceDataSource({ windowHost });
    const rankStatusDataSource = options.rankStatusDataSource
        ?? createBookingCurveRankStatusDataSource({ windowHost });
    const resolveStayDate = options.resolveStayDate
        ?? ((location: Location) => parseBookingCurveReferenceAnalyzeStayDate(location.pathname));
    const resolveAsOfDate = options.resolveAsOfDate ?? parseLiveAsOfDate;
    let stopped = false;
    let activeStayDate: string | null = null;
    let activeAsOfDate: string | null = null;
    let contextBlocked = false;
    /** The browser tab is hidden or the standard tab is closed, so nothing is read until both are back. */
    let readingSuspended = false;
    /** Kept between stay dates, so the room chosen on the standard page is read first on the next one too. */
    let scopes: readonly BookingCurveReferenceScope[] = [];
    /** Null when the standard page shows a room type that has no comparison. */
    let selectedScopeKey: string | null = HOTEL_SCOPE_KEY;
    let offersRoomChoice = false;
    /** A room the user returns to is shown from here while it is read again. */
    const dataByScope = new Map<string, ReadyData>();
    const curveByScope = new Map<string, BuiltCurve>();
    let hasStarted = false;
    let isReading = false;
    let hasFailed = false;
    /** Something for the chosen room was stored after it was last read. */
    let isDirty = false;
    let loadGeneration = 0;
    let rankSnapshot: BookingCurveRankStatusSnapshot | null = null;
    let rankLoadError: Extract<BookingCurveRankStatusLoadResult, { status: "error" }>["reason"] | null = null;
    let rankLoading = false;
    let rankGeneration = 0;
    let segment: CurveSegment = "transient";
    let showsValues = false;
    let visibility: BookingCurveReferenceVisibility = { recent: true, seasonal: true };
    let root: HTMLElement | null = null;
    let renderedWidth = 0;
    let reconcileTimer: number | null = null;
    const roomsWait = createWaitTimer(windowHost, showWhatArrived);
    const referenceWait = createWaitTimer(windowHost, showWhatArrived);
    const abortController = new AbortController();
    // The callback only asks for the next frame, because redrawing changes the observed element.
    const resizeObserver = new ResizeObserver(() => windowHost.requestAnimationFrame(renderAfterResize));
    const observer = new MutationObserver((records) => {
        if (!shouldReconcileForDomMutations(records)) {
            return;
        }
        if (isOutOfStepWithStandardTab()) {
            reconcile();
        } else {
            scheduleReconcile();
        }
    });
    const unsubscribeDataSource = dataSource.subscribe?.(handleStoredSource) ?? (() => undefined);

    const { signal } = abortController;
    documentHost.addEventListener("click", handleClick, { capture: true, signal });
    documentHost.addEventListener("change", handleChange, { capture: true, signal });
    documentHost.addEventListener("transitionend", handleTransitionEnd, { capture: true, signal });
    documentHost.addEventListener("visibilitychange", scheduleReconcile, { signal });
    windowHost.addEventListener("load", scheduleReconcile, { signal });
    windowHost.addEventListener("pageshow", scheduleReconcile, { signal });
    windowHost.addEventListener("popstate", scheduleReconcile, { signal });
    observer.observe(documentHost.body, {
        attributeFilter: ["aria-hidden", "class", "data-testid", "hidden", "inert", "style"],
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
            stopReading();
        }
        const surface = resolveBookingCurveSurface(documentHost);
        if (surface === null) {
            stopReading();
            removeMountedArtifacts();
            setRuntimeMarker("waiting-native-booking-tab");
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
        if (!ensureMountedRoot(surface)) {
            return;
        }
        if (isHidden) {
            setRuntimeMarker("suspended-hidden");
            return;
        }
        if (asOfDate === null) {
            setRuntimeMarker("comparison-preparing");
            return;
        }
        const isResuming = readingSuspended;
        readingSuspended = false;
        followStandardRoom();
        if (!hasStarted) {
            hasStarted = true;
            readSelectedScope();
            render();
        } else if (isResuming && !isReading) {
            resumeReading();
        }
    }

    /** The block comes and goes with the standard tab before the browser draws it, so the charts never jump. */
    function isOutOfStepWithStandardTab(): boolean {
        const hasStandardTab = documentHost.querySelector(STANDARD_CHART_HEADER_SELECTOR) !== null;
        return !contextBlocked && hasStandardTab !== (root?.isConnected === true);
    }

    function resetContext(stayDate: string | null, asOfDate: string | null): void {
        loadGeneration += 1;
        rankGeneration += 1;
        dataSource.reset();
        rankStatusDataSource.reset();
        activeStayDate = stayDate;
        activeAsOfDate = asOfDate;
        contextBlocked = false;
        selectedScopeKey = HOTEL_SCOPE_KEY;
        offersRoomChoice = false;
        dataByScope.clear();
        curveByScope.clear();
        hasStarted = false;
        isReading = false;
        hasFailed = false;
        isDirty = false;
        rankSnapshot = null;
        rankLoadError = null;
        rankLoading = false;
        showsValues = false;
        removeMountedArtifacts();
        startWaits();
    }

    /** The standard room buttons choose the room. The block offers a choice of its own when it cannot follow them. */
    function followStandardRoom(): void {
        const choice = readStandardRoomChoice(documentHost);
        if (scopes.length === 0 || choice.status === "unclear") {
            return;
        }
        const canFollow = choice.status === "chosen"
            && (choice.labels.length === 0 || choice.labels.some((label) => findRoomScopeKey(label) !== null));
        if (offersRoomChoice === canFollow) {
            offersRoomChoice = !canFollow;
            render();
        }
        if (!canFollow) {
            return;
        }
        const scopeKey = choice.label === null ? HOTEL_SCOPE_KEY : findRoomScopeKey(choice.label);
        if (scopeKey !== selectedScopeKey) {
            selectScope(scopeKey);
        }
    }

    function findRoomScopeKey(label: string): string | null {
        const matches = scopes.filter((scope) => (
            scope.kind === "roomGroup" && normalizeRoomLabel(scope.label) === label
        ));
        return matches.length === 1 ? matches[0]?.key ?? null : null;
    }

    function selectScope(scopeKey: string | null): void {
        selectedScopeKey = scopeKey;
        hasFailed = false;
        startWaits();
        if (hasStarted) {
            readSelectedScope();
        }
        render();
    }

    /** Asks for this room only. Stored sources are shown at once, missing ones together when the last has arrived. */
    function readSelectedScope(): void {
        const stayDate = activeStayDate;
        const asOfDate = activeAsOfDate;
        const scopeKey = selectedScopeKey;
        isDirty = false;
        const generation = ++loadGeneration;
        dataSource.cancel();
        isReading = stayDate !== null && asOfDate !== null && scopeKey !== null;
        if (stayDate === null || asOfDate === null || scopeKey === null) {
            return;
        }
        void dataSource.load(stayDate, asOfDate, scopeKey, {
            currentPriority: "critical-current",
            readProfile: "full",
            referencePriority: "selected-reference",
            waitForCurrent: false
        }).then((result) => {
            if (stopped || generation !== loadGeneration) {
                return;
            }
            isReading = false;
            if (result.status === "error") {
                handleLoadError(result.reason, scopeKey);
                return;
            }
            if (!hasLiveFacilityContextLabel(readLiveFacilityContextHints(documentHost), result.facilityLabel)) {
                blockMismatchedContext();
                return;
            }
            hasFailed = false;
            scopes = result.scopes;
            dataByScope.set(scopeKey, result);
            if (!isCurrentUnread(result)) {
                roomsWait.clear();
            }
            if (!isReferenceUnread(result)) {
                referenceWait.clear();
            }
            // The names of the rooms may only be known now.
            followStandardRoom();
            startRankLoad(result);
            render();
            setRuntimeMarker("mounted-booking-comparison");
            const { current, reference } = result.acquisitionDiagnostics ?? {};
            void current?.completion?.then(() => {
                handleSettled(generation, roomsWait);
            });
            void reference?.completion?.then(() => {
                handleSettled(generation, referenceWait);
            });
        });
    }

    /** Every missing source has arrived or failed. Reading after each of them would slow the others down. */
    function handleSettled(generation: number, wait: WaitTimer): void {
        // The page may have moved on, which ends this read.
        reconcile();
        if (stopped || generation !== loadGeneration) {
            return;
        }
        if (isDirty) {
            readSelectedScope();
        } else {
            wait.end();
        }
    }

    function showWhatArrived(): void {
        if (isDirty) {
            readSelectedScope();
        } else {
            render();
        }
    }

    function handleLoadError(
        reason: Extract<BookingCurveReferenceDataLoadResult, { status: "error" }>["reason"],
        scopeKey: string
    ): void {
        if (reason === "aborted") {
            return;
        }
        if (reason === "facility-context-mismatch") {
            blockMismatchedContext();
            return;
        }
        if (reason === "scope-invalid" && scopeKey !== HOTEL_SCOPE_KEY) {
            // The remembered rooms belong to another facility. The hotel brings the rooms of this one.
            scopes = [];
            selectScope(HOTEL_SCOPE_KEY);
            return;
        }
        hasFailed = true;
        render();
        setRuntimeMarker("mounted-booking-comparison");
    }

    function handleStoredSource(scopeKey?: string): void {
        // Another room is read again when it is chosen.
        if (scopeKey === undefined || scopeKey === selectedScopeKey) {
            isDirty = true;
            referenceWait.extend();
        }
    }

    function readSelectedData(): ReadyData | undefined {
        return selectedScopeKey === null ? undefined : dataByScope.get(selectedScopeKey);
    }

    function isCurrentUnread(data: ReadyData): boolean {
        return (data.acquisitionDiagnostics?.current.dueTaskCount ?? 0) > 0;
    }

    function isReferenceUnread(data: ReadyData): boolean {
        return (data.acquisitionDiagnostics?.reference.dueTaskCount ?? 0) > 0;
    }

    function startRankLoad(data: ReadyData): void {
        const stayDate = activeStayDate;
        if (
            data.scope.kind !== "roomGroup"
            || stayDate === null
            || rankLoading
            || rankSnapshot !== null
            || rankLoadError !== null
        ) {
            return;
        }
        const generation = ++rankGeneration;
        rankLoading = true;
        void rankStatusDataSource.load(data.facilityId, stayDate).then((result) => {
            if (stopped || generation !== rankGeneration) {
                return;
            }
            rankLoading = false;
            if (result.status === "ready") {
                rankSnapshot = result.snapshot;
            } else if (result.reason !== "aborted") {
                rankLoadError = result.reason;
            }
            render();
        });
    }

    function resolveCurve(): BookingCurveReferenceViewModel | null {
        const data = readSelectedData();
        if (data === undefined) {
            return null;
        }
        const usedSnapshot = data.scope.kind === "roomGroup" ? rankSnapshot : null;
        const secondarySegment = segment === "group" ? "group" : "transient";
        const built = curveByScope.get(data.scope.key);
        if (
            built !== undefined
            && built.data === data
            && built.rankSnapshot === usedSnapshot
            && (segment === "all" || built.secondarySegment === secondarySegment)
        ) {
            return built.curve;
        }
        const history = usedSnapshot === null
            ? null
            : buildBookingCurveRankHistoryViewState(usedSnapshot, data.scope);
        const result = buildBookingCurveReferenceViewModel({
            asOfDate: data.asOfDate,
            facilityId: data.facilityId,
            rankAssessmentEvents: usedSnapshot?.assessmentEvents ?? [],
            rankEvents: history?.status === "ready" ? history.events : [],
            readStatus: data.readStatus,
            records: data.records,
            scope: data.scope,
            secondarySegment,
            stayDate: data.stayDate
        });
        const curve = result.status === "ready" ? result.viewModel : null;
        curveByScope.set(data.scope.key, { curve, data, rankSnapshot: usedSnapshot, secondarySegment });
        return curve;
    }

    function render(): void {
        if (root === null || !root.isConnected || activeStayDate === null) {
            return;
        }
        const data = readSelectedData();
        const hasChoice = selectedScopeKey !== null;
        const isUnread = data === undefined ? !hasFailed : isCurrentUnread(data);
        const pending = hasChoice && !roomsWait.expired && isUnread;
        const hasMissingRooms = hasChoice
            && !pending
            && (data === undefined || data.readStatus.status !== "ready" || isCurrentUnread(data));
        const isRoom = data?.scope.kind === "roomGroup";
        const curve = resolveCurve();
        renderedWidth = root.clientWidth;
        renderBookingCurveReference(root, {
            curve,
            emptyText: hasChoice ? UNREAD_ROOMS_NOTICE : "この部屋タイプの比較はありません。",
            leadDays: resolveLeadDays({
                asOfDate: activeAsOfDate ?? getJstTodayDate(),
                stayDate: activeStayDate
            }) ?? 0,
            // Without a curve the same sentence already stands in its place.
            notice: hasMissingRooms
                ? curve === null ? null : UNREAD_ROOMS_NOTICE
                : isRoom && rankLoadError !== null ? UNREAD_RANKS_NOTICE : null,
            pending,
            referencePending: hasChoice
                && !referenceWait.expired
                && (data === undefined ? !hasFailed : isReferenceUnread(data)),
            roomChoices: offersRoomChoice ? scopes.map(({ key, label }) => ({ key, label })) : [],
            scopeKey: selectedScopeKey ?? "",
            segment,
            showsValues,
            visibility,
            width: renderedWidth
        });
    }

    function renderAfterResize(): void {
        if (!stopped && root !== null && root.clientWidth !== renderedWidth) {
            render();
        }
    }

    /** Returns false when the page already holds two blocks, which means that another copy is running. */
    function ensureMountedRoot({ anchor, mountTarget }: BookingCurveSurface): boolean {
        const candidates = Array.from(
            documentHost.querySelectorAll<HTMLElement>(`[${BOOKING_CURVE_REFERENCE_ROOT_ATTRIBUTE}]`)
        );
        if (candidates.length > 1) {
            stop("suspended-duplicate-root");
            return false;
        }
        for (const candidate of candidates) {
            if (candidate !== root) {
                candidate.remove();
            }
        }
        const isMounted = root?.isConnected === true;
        root ??= createBookingCurveReferenceRoot(documentHost);
        if (root.nextElementSibling !== anchor) {
            mountTarget.insertBefore(root, anchor);
        }
        ensureBookingCurveReferenceStyles(documentHost);
        if (!isMounted) {
            resizeObserver.disconnect();
            resizeObserver.observe(root);
            render();
        }
        return true;
    }

    function handleClick(event: MouseEvent): void {
        if (stopped || root === null || !(event.target instanceof Element) || !root.contains(event.target)) {
            return;
        }
        const { target } = event;
        const read = (attribute: string): string | null => (
            target.closest(`[${attribute}]`)?.getAttribute(attribute) ?? null
        );
        const nextSegment = parseSegment(read(BOOKING_CURVE_REFERENCE_SEGMENT_ATTRIBUTE));
        const referenceId = read(BOOKING_CURVE_REFERENCE_VISIBILITY_ATTRIBUTE);
        if (nextSegment !== null) {
            segment = nextSegment;
        } else if (referenceId === "recent" || referenceId === "seasonal") {
            visibility = { ...visibility, [referenceId]: !visibility[referenceId] };
        } else if (read(BOOKING_CURVE_REFERENCE_VALUES_ATTRIBUTE) !== null) {
            showsValues = !showsValues;
        } else {
            return;
        }
        render();
    }

    /** A standard button may fade to its new colour, so the choice is only clear after the fade. */
    function handleTransitionEnd(event: Event): void {
        if (isStandardRoomButton(event.target)) {
            scheduleReconcile();
        }
    }

    function handleChange(event: Event): void {
        const { target } = event;
        if (
            !stopped
            && offersRoomChoice
            && root !== null
            && target instanceof HTMLSelectElement
            && target.hasAttribute(BOOKING_CURVE_REFERENCE_SCOPE_ATTRIBUTE)
            && root.contains(target)
            && scopes.some((scope) => scope.key === target.value)
        ) {
            selectScope(target.value);
        }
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

    /** The block stays when the browser tab is hidden, so the charts are in the same place when it is shown again. */
    function stopReading(): void {
        readingSuspended = true;
        loadGeneration += 1;
        isReading = false;
        dataSource.cancel();
        if (rankLoading) {
            rankGeneration += 1;
            rankLoading = false;
        }
        rankStatusDataSource.cancel();
        roomsWait.clear();
        referenceWait.clear();
    }

    /** Reads what was stored meanwhile and asks again only for the sources that are still missing. */
    function resumeReading(): void {
        const data = readSelectedData();
        if (isDirty || data === undefined || isCurrentUnread(data) || isReferenceUnread(data)) {
            hasFailed = false;
            startWaits();
            readSelectedScope();
        } else {
            startRankLoad(data);
        }
        render();
        setRuntimeMarker("mounted-booking-comparison");
    }

    function startWaits(): void {
        roomsWait.start();
        referenceWait.start();
    }

    function blockMismatchedContext(): void {
        stopReading();
        contextBlocked = true;
        removeMountedArtifacts();
        setRuntimeMarker("suspended-facility-context-mismatch");
    }

    function suspendForInactiveRoute(): void {
        if (activeStayDate !== null || root !== null) {
            resetContext(null, null);
            roomsWait.clear();
            referenceWait.clear();
        }
        setRuntimeMarker("suspended-route");
    }

    function removeMountedArtifacts(): void {
        // The standard tab can leave the page with the block inside, where a document query no longer finds it.
        root?.remove();
        removeBookingCurveReferenceArtifacts(documentHost);
        resizeObserver.disconnect();
        root = null;
    }

    function setRuntimeMarker(value: string): void {
        documentHost.documentElement.setAttribute(NEXT_BOOKING_CURVE_STATE_ATTRIBUTE, value);
    }

    function stop(finalState = "stopped-local-reference"): void {
        if (stopped) {
            return;
        }
        stopReading();
        stopped = true;
        unsubscribeDataSource();
        dataSource.stop();
        rankStatusDataSource.stop();
        abortController.abort();
        observer.disconnect();
        if (reconcileTimer !== null) {
            windowHost.clearTimeout(reconcileTimer);
            reconcileTimer = null;
        }
        removeMountedArtifacts();
        setRuntimeMarker(finalState);
    }
}

function resolveBookingCurveSurface(documentHost: Document): BookingCurveSurface | null {
    const anchor = documentHost.querySelector<HTMLElement>(STANDARD_CHART_HEADER_SELECTOR);
    const mountTarget = anchor?.parentElement ?? null;
    return anchor !== null && mountTarget !== null && isVisiblyRendered(anchor) ? { anchor, mountTarget } : null;
}
