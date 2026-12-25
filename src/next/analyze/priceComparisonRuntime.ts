import { getDaysBetweenDateKeys, normalizeDateKey } from "../../curveCore";
import { getJstTodayDate } from "../jstToday";
import {
    hasLiveFacilityContextLabel,
    readLiveFacilityContextHints
} from "../live/liveCalendarDomAdapter";
import { shouldReconcileForDomMutations } from "../runtimeDomMutation";
import { detectLegacyClassicRuntime } from "../runtimeLease";
import { createWaitTimer } from "../ui/waitTimer";
import {
    parsePriceBase,
    PRICE_GUEST_COUNTS,
    type PriceComparison,
    type PriceComparisonChoices
} from "./priceComparison";
import type { PriceAxis } from "./priceComparisonChart";
import {
    createPriceComparisonRoot,
    ensurePriceComparisonStyles,
    PRICE_BASE_ATTRIBUTE,
    PRICE_FACILITY_ATTRIBUTE,
    PRICE_GUEST_ATTRIBUTE,
    PRICE_MEAL_ATTRIBUTE,
    PRICE_ROOM_ATTRIBUTE,
    PRICE_VALUES_ATTRIBUTE,
    removePriceComparisonArtifacts,
    renderPriceComparison
} from "./priceComparisonView";
import type { PriceConditionFilters } from "./priceConditionFilter";

/** Between the block and the standard parts around it. */
const GAP = 24;
const MINIMUM_FREE_WIDTH = 560;
/** The standard page keeps the content of the previous stay date for a moment after the address has changed. */
const PREVIOUS_CONTENT_LIMIT_MS = 400;
const UNREAD_TODAY = "今日の価格を取得できません。時間をおいて再読み込みしてください。";
const UNREAD_PRICES = "価格を取得できません。時間をおいて再読み込みしてください。";

export interface PriceComparisonSurface {
    /** Follows the block, or null when the block is the last element. */
    before: Element | null;
    /** The standard part right before the block, which may use the free space on its right. */
    neighbour: HTMLElement | null;
    parent: HTMLElement;
}

export type PriceLoadResult =
    | { status: "ready"; facilityId: string; facilityLabel: string; records: unknown[] }
    | { status: "missing" | "unavailable"; facilityId: string; facilityLabel: string }
    | { status: "error"; reason: string };

export interface PriceCaptureContext {
    facilityId: string;
    facilityLabel: string;
    records: readonly unknown[];
    stayDate: string;
}

export interface PriceCaptureResult {
    records: readonly unknown[];
    status: "aborted" | "failed" | "no-competitors" | "settled";
}

/** Fetches the prices of today and stores them. */
export interface PriceCapture {
    cancel(): void;
    /** Names the batch that belongs to the filters. Null when there is nothing to ask for. */
    keyOf(filters: PriceConditionFilters): string | null;
    /** An attempt that failed is repeated when the standard tab is opened again. */
    repeatsOnReturn: boolean;
    run(context: PriceCaptureContext, key: string): Promise<PriceCaptureResult>;
    stop(): void;
}

/** What differs between the competitor prices and the price trends. */
export interface PriceComparisonTab {
    /** Present as long as the standard tab is open. */
    anchorSelector: string;
    axis: PriceAxis;
    buildComparison(options: {
        facilityId: string;
        filters: PriceConditionFilters;
        records: readonly unknown[];
        stayDate: string;
    }): PriceComparison | null;
    capture: PriceCapture | null;
    dataSource: {
        cancel(): void;
        load(stayDate: string): Promise<PriceLoadResult>;
        stop(): void;
    };
    /** The source has no prices for later stay dates. */
    daysAhead: number;
    markers: { mounted: string; stateAttribute: string; waiting: string };
    observer?: {
        onLeave(): void;
        onShown(): void;
        onStored(outcome: "error" | "partial" | "ready"): void;
    };
    place: "above" | "below";
    recordKeyName: "recordKey" | "snapshotKey";
    resolveSurface(documentHost: Document): PriceComparisonSurface | null;
    rootAttribute: string;
    /** The block would push standard parts down, so a past stay date gets it only with prices. */
    needsPricesInThePast: boolean;
}

export interface PriceComparisonRuntimeHandle {
    reconcile(): void;
    stop(): void;
}

interface FreeSpace {
    height: number;
    left: number;
}

type CaptureStatus = "failed" | "interrupted" | "no-competitors" | "running" | "settled";

export function startPriceComparisonRuntime(documentHost: Document, windowHost: Window, options: {
    choices: PriceComparisonChoices;
    resolveStayDate: (location: Location) => string | null;
    tab: PriceComparisonTab;
}): PriceComparisonRuntimeHandle {
    const { choices, resolveStayDate, tab } = options;
    let stopped = false;
    let activeStayDate: string | null = null;
    /** The JST day of the shown prices. A page that stays open over midnight starts again. */
    let activeDay = "";
    /** The facility of our own requests is not the one the page shows. */
    let blockedLabel: string | null = null;
    let context: { facilityId: string; facilityLabel: string; records: unknown[] } | null = null;
    let loadStatus: "failed" | "idle" | "reading" | "ready" = "idle";
    let loadGeneration = 0;
    const captures = new Map<string, { resumes: number; status: CaptureStatus }>();
    let runningKey: string | null = null;
    let captureGeneration = 0;
    /** The browser tab is hidden or the standard tab is closed. The wait starts anew when both are back. */
    let isPaused = true;
    /** The standard content still belongs to the previous stay date, and so does the block. */
    let previousAnchor: Element | null = null;
    let previousTimer: number | null = null;
    let built: { comparison: PriceComparison | null; inputs: readonly unknown[] } | null = null;
    let showsValues = false;
    let root: HTMLElement | null = null;
    /** The tab is open, but there is a reason not to show the block. */
    let isWithheld = false;
    let neighbour: HTMLElement | null = null;
    let renderedSpace: FreeSpace | null = null;
    let renderedWidth = 0;
    let reconcileTimer: number | null = null;
    const wait = createWaitTimer(windowHost, render);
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

    const { signal } = abortController;
    documentHost.addEventListener("click", handleClick, { capture: true, signal });
    documentHost.addEventListener("change", handleChange, { capture: true, signal });
    documentHost.addEventListener("visibilitychange", scheduleReconcile, { signal });
    windowHost.addEventListener("load", scheduleReconcile, { signal });
    windowHost.addEventListener("pageshow", scheduleReconcile, { signal });
    windowHost.addEventListener("popstate", scheduleReconcile, { signal });
    windowHost.addEventListener("resize", renderAfterResize, { signal });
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
        const isHidden = documentHost.visibilityState === "hidden";
        if (activeStayDate !== stayDate) {
            const anchor = activeStayDate === null ? null : documentHost.querySelector(tab.anchorSelector);
            const wasShown = root !== null;
            resetContext(stayDate);
            waitForNewContent(anchor);
            if (wasShown && !isHidden && isInRange(stayDate)) {
                // The standard page takes a moment to bring the new content. What is stored is read meanwhile.
                startLoad();
            }
        } else if (!isHidden && activeDay !== getToday()) {
            resetContext(stayDate);
        }
        if (isHidden) {
            pauseReading();
        }
        const hasPreviousContent = previousAnchor !== null;
        if (hasPreviousContent) {
            if (documentHost.querySelector(tab.anchorSelector) === previousAnchor) {
                return;
            }
            forgetPreviousContent();
        }
        const surface = isInRange(stayDate) ? tab.resolveSurface(documentHost) : null;
        isWithheld = surface === null && !isInRange(stayDate);
        if (surface === null) {
            pauseCapture();
            isPaused = true;
            removeMountedArtifacts();
            tab.observer?.onLeave();
            setMarker(tab.markers.waiting);
            return;
        }
        if (!matchesShownFacility(stayDate)) {
            isWithheld = true;
            removeMountedArtifacts();
            setMarker("suspended-facility-context-mismatch");
            return;
        }
        if (tab.needsPricesInThePast && isPast(stayDate) && (context?.records.length ?? 0) === 0) {
            isWithheld = true;
            removeMountedArtifacts();
            setMarker(tab.markers.waiting);
        } else if (!ensureMountedRoot(surface)) {
            return;
        }
        if (isHidden) {
            tab.observer?.onLeave();
            setMarker("suspended-hidden");
            return;
        }
        if (isPaused) {
            wait.start();
        }
        if (isPaused || hasPreviousContent) {
            isPaused = false;
            render();
        }
        tab.observer?.onShown();
        read();
    }

    /** The block comes and goes with the standard tab before the browser draws it, so nothing jumps. */
    function isOutOfStepWithStandardTab(): boolean {
        const isOpen = documentHost.querySelector(tab.anchorSelector) !== null;
        const isMounted = root?.isConnected === true;
        if (isOpen !== isMounted) {
            return !isWithheld || !isOpen;
        }
        const surface = isMounted ? tab.resolveSurface(documentHost) : null;
        return surface !== null && (
            surface.neighbour !== neighbour
            || surface.before !== root?.nextElementSibling
            || (neighbour !== null && !isSameSpace(measureFreeSpace(neighbour), renderedSpace))
        );
    }

    function resetContext(stayDate: string | null): void {
        pauseReading();
        forgetPreviousContent();
        activeStayDate = stayDate;
        activeDay = getToday();
        blockedLabel = null;
        context = null;
        built = null;
        loadStatus = "idle";
        captures.clear();
        showsValues = false;
    }

    /** Until the standard page has changed too, the block keeps showing the stay date the page shows. */
    function waitForNewContent(anchor: Element | null): void {
        if (anchor === null) {
            return;
        }
        previousAnchor = anchor;
        previousTimer = windowHost.setTimeout(() => {
            forgetPreviousContent();
            render();
            reconcile();
        }, PREVIOUS_CONTENT_LIMIT_MS);
    }

    function forgetPreviousContent(): void {
        previousAnchor = null;
        if (previousTimer !== null) {
            windowHost.clearTimeout(previousTimer);
            previousTimer = null;
        }
    }

    function isInRange(stayDate: string): boolean {
        const daysAhead = getDaysBetweenDateKeys(normalizeDateKey(stayDate) ?? "", getToday());
        return daysAhead !== null && daysAhead <= tab.daysAhead;
    }

    function isPast(stayDate: string): boolean {
        return (normalizeDateKey(stayDate) ?? "") < getToday();
    }

    function matchesShownFacility(stayDate: string): boolean {
        const hints = readLiveFacilityContextHints(documentHost);
        if (blockedLabel !== null) {
            if (!hasLiveFacilityContextLabel(hints, blockedLabel)) {
                return false;
            }
            blockedLabel = null;
        }
        // Without any name the header is only being redrawn.
        if (context !== null && hints.length > 0 && !hasLiveFacilityContextLabel(hints, context.facilityLabel)) {
            // The page has moved to another facility, whose prices must not be mixed with these.
            resetContext(stayDate);
            removeMountedArtifacts();
        }
        return true;
    }

    function read(): void {
        if (loadStatus === "idle") {
            startLoad();
        } else if (loadStatus === "ready") {
            captureMissing();
        }
    }

    function startLoad(): void {
        const stayDate = activeStayDate;
        if (stayDate === null) {
            return;
        }
        loadStatus = "reading";
        const generation = ++loadGeneration;
        void tab.dataSource.load(stayDate).then((result) => {
            if (stopped || generation !== loadGeneration || (result.status === "error" && result.reason === "aborted")) {
                return;
            }
            if (result.status === "error") {
                loadStatus = "failed";
                tab.observer?.onStored("error");
                render();
                return;
            }
            const { facilityId, facilityLabel } = result;
            if (!hasLiveFacilityContextLabel(readLiveFacilityContextHints(documentHost), facilityLabel)) {
                blockedLabel = facilityLabel;
                loadStatus = "idle";
                tab.observer?.onStored("error");
                reconcile();
                return;
            }
            loadStatus = "ready";
            context = { facilityId, facilityLabel, records: result.status === "ready" ? [...result.records] : [] };
            tab.observer?.onStored(result.status === "ready" ? "ready" : "partial");
            reconcile();
            render();
        });
    }

    /** One batch at a time, and only the one the filters ask for. */
    function captureMissing(): void {
        const { capture } = tab;
        const stayDate = activeStayDate;
        const key = capture?.keyOf(choices) ?? null;
        if (
            capture === null
            || context === null
            || stayDate === null
            || key === null
            || runningKey !== null
            || previousAnchor !== null
            || root?.isConnected !== true
        ) {
            return;
        }
        const known = captures.get(key);
        if (known !== undefined && known.status !== "interrupted") {
            return;
        }
        const usedContext = context;
        const resumes = known === undefined ? 0 : known.resumes + 1;
        const generation = ++captureGeneration;
        runningKey = key;
        captures.set(key, { resumes, status: "running" });
        void capture.run({ ...usedContext, stayDate }, key).then(({ records, status }) => {
            if (stopped || generation !== captureGeneration) {
                return;
            }
            runningKey = null;
            captures.set(key, { resumes, status: status === "aborted" ? "failed" : status });
            usedContext.records = mergeRecords(usedContext.records, records, tab.recordKeyName);
            // The filters may ask for another batch by now.
            captureMissing();
            render();
        });
    }

    /** An interrupted batch is not stored, so it is asked for once more, but not again and again. */
    function pauseCapture(): void {
        const { capture } = tab;
        if (capture === null) {
            return;
        }
        if (runningKey !== null) {
            const resumes = captures.get(runningKey)?.resumes ?? 0;
            captures.set(runningKey, { resumes, status: resumes === 0 ? "interrupted" : "failed" });
            runningKey = null;
            captureGeneration += 1;
            capture.cancel();
        }
        if (capture.repeatsOnReturn) {
            for (const [key, { status }] of captures) {
                if (status !== "settled") {
                    captures.delete(key);
                }
            }
        }
    }

    /** The block stays when the browser tab is hidden, so the page is the same when it is shown again. */
    function pauseReading(): void {
        pauseCapture();
        if (loadStatus !== "ready") {
            loadGeneration += 1;
            loadStatus = "idle";
            tab.dataSource.cancel();
        }
        wait.clear();
        isPaused = true;
    }

    function buildComparison(): PriceComparison | null {
        if (context === null || activeStayDate === null) {
            return null;
        }
        const inputs = [context.records, choices.mealType, choices.roomType];
        if (built === null || built.inputs.some((input, index) => input !== inputs[index])) {
            const { facilityId, records } = context;
            built = {
                comparison: tab.buildComparison({ facilityId, filters: choices, records, stayDate: activeStayDate }),
                inputs
            };
        }
        return built.comparison;
    }

    function render(): void {
        if (root === null || !root.isConnected || activeStayDate === null || previousAnchor !== null) {
            return;
        }
        const space = neighbour === null ? null : measureFreeSpace(neighbour);
        placeRoot(root, space, neighbour, tab.place);
        renderedSpace = space;
        renderedWidth = root.clientWidth;
        const comparison = buildComparison();
        if (comparison !== null) {
            choices.rowCount = comparison.facilities.length;
        }

        const today = getToday();
        const key = tab.capture?.keyOf(choices) ?? null;
        const status = key === null ? "settled" : captures.get(key)?.status ?? null;
        const isUnsettled = loadStatus === "idle"
            || loadStatus === "reading"
            || status === null
            || status === "running"
            || status === "interrupted";
        const isRead = comparison?.readOn === today;
        const pending = !isRead && loadStatus !== "failed" && isUnsettled && !wait.expired;
        const hasFailed = !isRead && !pending && (loadStatus === "failed" || status === "failed" || isUnsettled);
        const hasPrices = comparison?.hasPrices === true;
        renderPriceComparison(root, {
            axis: tab.axis,
            choices,
            comparison,
            emptyText: pending || hasPrices ? null : describeMissingPrices(hasFailed, status),
            minimumHeight: space?.height ?? null,
            notice: hasFailed && hasPrices ? UNREAD_TODAY : null,
            pending,
            showsValues,
            today,
            width: renderedWidth
        });
        setMarker(documentHost.visibilityState === "hidden" ? "suspended-hidden" : tab.markers.mounted);
    }

    function describeMissingPrices(hasFailed: boolean, status: CaptureStatus | null): string {
        if (status === "no-competitors") {
            return "競合施設が設定されていません。";
        }
        if (hasFailed) {
            return UNREAD_PRICES;
        }
        return choices.mealType !== null || choices.roomType !== null
            ? "この条件の価格はありません。"
            : "この宿泊日の価格はまだありません。";
    }

    function renderAfterResize(): void {
        if (
            !stopped
            && root !== null
            && (root.clientWidth !== renderedWidth || (
                neighbour !== null && !isSameSpace(measureFreeSpace(neighbour), renderedSpace)
            ))
        ) {
            render();
        }
    }

    /** Returns false when the page already holds two blocks, which means that another copy is running. */
    function ensureMountedRoot(surface: PriceComparisonSurface): boolean {
        const candidates = Array.from(documentHost.querySelectorAll<HTMLElement>(`[${tab.rootAttribute}]`));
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
        root ??= createPriceComparisonRoot(documentHost, tab.rootAttribute);
        if (root.parentElement !== surface.parent || root.nextElementSibling !== surface.before) {
            surface.parent.insertBefore(root, surface.before);
        }
        ensurePriceComparisonStyles(documentHost, tab.rootAttribute);
        if (!isMounted || neighbour !== surface.neighbour) {
            neighbour = surface.neighbour;
            resizeObserver.disconnect();
            resizeObserver.observe(root);
            if (neighbour !== null) {
                resizeObserver.observe(neighbour);
            }
            render();
        } else if (neighbour !== null && !isSameSpace(measureFreeSpace(neighbour), renderedSpace)) {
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
        const base = parsePriceBase(read(PRICE_BASE_ATTRIBUTE));
        const guestCount = PRICE_GUEST_COUNTS.find((count) => String(count) === read(PRICE_GUEST_ATTRIBUTE));
        const facilityId = read(PRICE_FACILITY_ATTRIBUTE);
        if (base !== null) {
            choices.base = base;
        } else if (guestCount !== undefined) {
            choices.guestCount = guestCount;
        } else if (facilityId !== null) {
            choices.facilityId = choices.facilityId === facilityId ? null : facilityId;
        } else if (read(PRICE_VALUES_ATTRIBUTE) !== null) {
            showsValues = !showsValues;
        } else {
            return;
        }
        render();
    }

    function handleChange(event: Event): void {
        const { target } = event;
        if (stopped || root === null || !(target instanceof HTMLSelectElement) || !root.contains(target)) {
            return;
        }
        const name = target.value === "" ? null : target.value;
        if (target.hasAttribute(PRICE_ROOM_ATTRIBUTE)) {
            choices.roomType = name;
        } else if (target.hasAttribute(PRICE_MEAL_ATTRIBUTE)) {
            choices.mealType = name;
        } else {
            return;
        }
        // Another room type may need a batch of its own.
        wait.start();
        captureMissing();
        render();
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

    function suspendForInactiveRoute(): void {
        if (activeStayDate !== null || root !== null) {
            resetContext(null);
            removeMountedArtifacts();
        }
        isWithheld = true;
        tab.observer?.onLeave();
        setMarker("suspended-route");
    }

    function removeMountedArtifacts(): void {
        // The standard tab can leave the page with the block inside, where a document query no longer finds it.
        root?.remove();
        removePriceComparisonArtifacts(documentHost, tab.rootAttribute);
        resizeObserver.disconnect();
        root = null;
        neighbour = null;
        renderedSpace = null;
    }

    function setMarker(value: string): void {
        documentHost.documentElement.setAttribute(tab.markers.stateAttribute, value);
    }

    function stop(finalState = "stopped"): void {
        if (stopped) {
            return;
        }
        pauseReading();
        forgetPreviousContent();
        stopped = true;
        tab.observer?.onLeave();
        tab.dataSource.stop();
        tab.capture?.stop();
        abortController.abort();
        observer.disconnect();
        if (reconcileTimer !== null) {
            windowHost.clearTimeout(reconcileTimer);
            reconcileTimer = null;
        }
        removeMountedArtifacts();
        setMarker(finalState);
    }
}

function getToday(): string {
    return normalizeDateKey(getJstTodayDate()) ?? "";
}

/** Null when a standard part leaves too little space on its right. */
function measureFreeSpace(neighbour: HTMLElement): FreeSpace | null {
    const box = neighbour.getBoundingClientRect();
    const end = Math.max(box.left, ...Array.from(neighbour.children, (child) => child.getBoundingClientRect().right));
    const left = end - box.left + GAP;
    return box.height > 0 && box.width - left >= MINIMUM_FREE_WIDTH ? { height: box.height, left } : null;
}

function isSameSpace(left: FreeSpace | null, right: FreeSpace | null): boolean {
    return left === null || right === null
        ? left === right
        : Math.abs(left.height - right.height) < 0.5 && Math.abs(left.left - right.left) < 0.5;
}

/** Only the margins of the block place it. The standard parts themselves are left alone. */
function placeRoot(
    root: HTMLElement,
    space: FreeSpace | null,
    neighbour: HTMLElement | null,
    place: PriceComparisonTab["place"]
): void {
    root.setAttribute("data-place", space === null ? place : "beside");
    root.style.minHeight = space === null ? "" : `${space.height}px`;
    if (space === null || neighbour === null) {
        const gap = GAP - readRowGap(root.parentElement);
        root.style.margin = place === "above" ? `0 0 ${gap}px` : `${gap}px 0 0`;
        return;
    }
    root.style.margin = `${-space.height}px 0 0 ${space.left}px`;
    // A margin of the standard part itself would leave the two out of line.
    const offset = root.getBoundingClientRect().top - neighbour.getBoundingClientRect().top;
    if (Math.abs(offset) >= 0.5) {
        root.style.marginTop = `${-space.height - offset}px`;
    }
}

/** A standard grid already keeps its parts apart. */
function readRowGap(parent: HTMLElement | null): number {
    const style = parent?.ownerDocument.defaultView?.getComputedStyle(parent);
    return style !== undefined && /flex|grid/u.test(style.display) ? Number.parseFloat(style.rowGap) || 0 : 0;
}

/** Keeps the list as it is when nothing in it is new. */
function mergeRecords(
    current: unknown[],
    incoming: readonly unknown[],
    keyName: PriceComparisonTab["recordKeyName"]
): unknown[] {
    const keyOf = (record: unknown): string | null => {
        const key = typeof record === "object" && record !== null ? (record as Record<string, unknown>)[keyName] : null;
        return typeof key === "string" ? key : null;
    };
    if (incoming.every((record) => current.includes(record))) {
        return current;
    }
    const incomingKeys = new Set(incoming.map(keyOf));
    return [...current.filter((record) => {
        const key = keyOf(record);
        return key === null || !incomingKeys.has(key);
    }), ...incoming];
}
