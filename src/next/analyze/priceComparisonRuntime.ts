import { getDaysBetweenDateKeys, normalizeDateKey } from "../../curveCore";
import { shouldReconcileForDomMutations } from "../runtimeDomMutation";
import { detectLegacyClassicRuntime } from "../runtimeLease";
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
import {
    formatPriceConditionMealType,
    formatPriceConditionRoomType,
    PRICE_CONDITION_MEAL_TYPES,
    type PriceConditionFilters
} from "./priceConditionFilter";
import {
    createPriceFeed,
    getPriceFeedToday,
    type PriceCapture,
    type PriceCaptureStatus,
    type PriceSource
} from "./priceFeed";

/** Between the block and the standard part next to it. */
const GAP = 24;
/** The standard page keeps the content of the previous stay date for a moment after the address has changed. */
const PREVIOUS_CONTENT_LIMIT_MS = 400;
const UNREAD_TODAY = "今日の価格を取得できません。時間をおいて再読み込みしてください。";
const UNREAD_PRICES = "価格を取得できません。時間をおいて再読み込みしてください。";

export interface PriceComparisonSurface {
    /** Follows the block, or null when the block is the last element. */
    before: Element | null;
    parent: HTMLElement;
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
    dataSource: PriceSource;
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
    /** Codes of the room types that are offered before any price is there. */
    roomTypes: readonly string[];
    rootAttribute: string;
    /** The block would push standard parts down, so a past stay date gets it only with prices. */
    needsPricesInThePast: boolean;
}

export interface PriceComparisonRuntimeHandle {
    reconcile(): void;
    stop(): void;
}

export function startPriceComparisonRuntime(documentHost: Document, windowHost: Window, options: {
    choices: PriceComparisonChoices;
    resolveStayDate: (location: Location) => string | null;
    tab: PriceComparisonTab;
}): PriceComparisonRuntimeHandle {
    const { choices, resolveStayDate, tab } = options;
    let stopped = false;
    /** The standard content still belongs to the previous stay date, and so does the block. */
    let previousAnchor: Element | null = null;
    let previousTimer: number | null = null;
    let built: { comparison: PriceComparison | null; inputs: readonly unknown[] } | null = null;
    /** Names that were offered once stay, so no button moves when another stay date has fewer of them. */
    let offered = createUsualNames(tab);
    let showsValues = false;
    let root: HTMLElement | null = null;
    /** The tab is open, but there is a reason not to show the block. */
    let isWithheld = false;
    let renderedWidth = 0;
    let reconcileTimer: number | null = null;
    const feed = createPriceFeed({
        capture: tab.capture,
        documentHost,
        getBatch: () => previousAnchor === null && root?.isConnected === true ? tab.capture?.keyOf(choices) ?? null : null,
        onChange: render,
        onContext: reconcile,
        onStored: (outcome) => tab.observer?.onStored(outcome),
        recordKeyName: tab.recordKeyName,
        source: tab.dataSource,
        windowHost
    });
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
        if (feed.stayDate !== stayDate) {
            const anchor = feed.stayDate === null ? null : documentHost.querySelector(tab.anchorSelector);
            const wasShown = root !== null;
            resetContext(stayDate);
            waitForNewContent(anchor);
            if (wasShown && !isHidden && isInRange(stayDate)) {
                // The standard page takes a moment to bring the new content. What is stored is read meanwhile.
                feed.load();
            }
        } else if (!isHidden && feed.day !== getPriceFeedToday()) {
            resetContext(stayDate);
        }
        if (isHidden) {
            // The block stays, so the page is the same when it is shown again.
            feed.pause();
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
            feed.leave();
            removeMountedArtifacts();
            tab.observer?.onLeave();
            setMarker(tab.markers.waiting);
            return;
        }
        const facility = feed.checkFacility();
        if (facility === "blocked") {
            isWithheld = true;
            removeMountedArtifacts();
            setMarker("suspended-facility-context-mismatch");
            return;
        }
        if (facility === "moved") {
            resetContext(stayDate);
            offered = createUsualNames(tab);
            removeMountedArtifacts();
        }
        if (tab.needsPricesInThePast && isPast(stayDate) && (feed.context?.records.length ?? 0) === 0) {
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
        if (feed.resume() || hasPreviousContent) {
            render();
        }
        tab.observer?.onShown();
        feed.read();
    }

    /** The block comes and goes with the standard tab before the browser draws it, so nothing jumps. */
    function isOutOfStepWithStandardTab(): boolean {
        const isOpen = documentHost.querySelector(tab.anchorSelector) !== null;
        const isMounted = root?.isConnected === true;
        if (isOpen !== isMounted) {
            return !isWithheld || !isOpen;
        }
        const surface = isMounted ? tab.resolveSurface(documentHost) : null;
        return surface !== null && surface.before !== root?.nextElementSibling;
    }

    function resetContext(stayDate: string | null): void {
        feed.open(stayDate);
        forgetPreviousContent();
        built = null;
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
        const daysAhead = getDaysBetweenDateKeys(normalizeDateKey(stayDate) ?? "", getPriceFeedToday());
        return daysAhead !== null && daysAhead <= tab.daysAhead;
    }

    function isPast(stayDate: string): boolean {
        return (normalizeDateKey(stayDate) ?? "") < getPriceFeedToday();
    }

    function buildComparison(): PriceComparison | null {
        const { context, stayDate } = feed;
        if (context === null || stayDate === null) {
            return null;
        }
        const inputs = [context.records, choices.mealType, choices.roomType];
        if (built === null || built.inputs.some((input, index) => input !== inputs[index])) {
            const { facilityId, records } = context;
            built = {
                comparison: tab.buildComparison({ facilityId, filters: choices, records, stayDate }),
                inputs
            };
        }
        return built.comparison;
    }

    function render(): void {
        if (root === null || !root.isConnected || feed.stayDate === null || previousAnchor !== null) {
            return;
        }
        renderedWidth = root.clientWidth;
        const comparison = buildComparison();
        if (comparison !== null) {
            choices.rowCount = comparison.facilities.length;
            offered = {
                mealTypes: [...new Set([...offered.mealTypes, ...comparison.mealTypes])],
                roomTypes: [...new Set([...offered.roomTypes, ...comparison.roomTypes])]
            };
        }

        const { hasFailed, outdatedAt, pending, status } = feed.describe(
            tab.capture?.keyOf(choices) ?? null,
            comparison?.readAt ?? null
        );
        const hasPrices = comparison?.hasPrices === true;
        renderPriceComparison(root, {
            axis: tab.axis,
            choices,
            comparison,
            emptyText: pending || hasPrices ? null : describeMissingPrices(hasFailed, status),
            mealTypes: offered.mealTypes,
            notice: outdatedAt !== null
                ? `最新の価格を取得できません。${outdatedAt}の価格を表示しています。`
                : hasFailed && hasPrices ? UNREAD_TODAY : null,
            pending,
            roomTypes: offered.roomTypes,
            showsValues,
            today: getPriceFeedToday(),
            width: renderedWidth
        });
        setMarker(documentHost.visibilityState === "hidden" ? "suspended-hidden" : tab.markers.mounted);
    }

    function describeMissingPrices(hasFailed: boolean, status: PriceCaptureStatus | null): string {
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
        if (!stopped && root !== null && root.clientWidth !== renderedWidth) {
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
            const gap = `${GAP - readRowGap(surface.parent)}px`;
            root.style.margin = tab.place === "above" ? `0 0 ${gap}` : `${gap} 0 0`;
        }
        ensurePriceComparisonStyles(documentHost, tab.rootAttribute);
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
        const base = parsePriceBase(read(PRICE_BASE_ATTRIBUTE));
        const guestCount = PRICE_GUEST_COUNTS.find((count) => String(count) === read(PRICE_GUEST_ATTRIBUTE));
        const facilityId = read(PRICE_FACILITY_ATTRIBUTE);
        const mealType = read(PRICE_MEAL_ATTRIBUTE);
        const roomType = read(PRICE_ROOM_ATTRIBUTE);
        if (mealType !== null || roomType !== null) {
            choices.mealType = mealType === null ? choices.mealType : mealType || null;
            choices.roomType = roomType === null ? choices.roomType : roomType || null;
            // Another room type may need a batch of its own.
            feed.askAgain();
        } else if (base !== null) {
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
        if (feed.stayDate !== null || root !== null) {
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
    }

    function setMarker(value: string): void {
        documentHost.documentElement.setAttribute(tab.markers.stateAttribute, value);
    }

    function stop(finalState = "stopped"): void {
        if (stopped) {
            return;
        }
        feed.stop();
        forgetPreviousContent();
        stopped = true;
        tab.observer?.onLeave();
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

function createUsualNames({ roomTypes }: PriceComparisonTab): { mealTypes: string[]; roomTypes: string[] } {
    return {
        mealTypes: PRICE_CONDITION_MEAL_TYPES.map(formatPriceConditionMealType),
        roomTypes: roomTypes.map(formatPriceConditionRoomType)
    };
}

/** A standard grid already keeps its parts apart. */
function readRowGap(parent: HTMLElement): number {
    const style = parent.ownerDocument.defaultView?.getComputedStyle(parent);
    return style !== undefined && /flex|grid/u.test(style.display) ? Number.parseFloat(style.rowGap) || 0 : 0;
}
