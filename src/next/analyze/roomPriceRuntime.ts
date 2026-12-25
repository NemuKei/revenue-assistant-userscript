import { normalizeDateKey } from "../../curveCore";
import { shouldReconcileForDomMutations } from "../runtimeDomMutation";
import { detectLegacyClassicRuntime } from "../runtimeLease";
import type { CompetitorHistoryDataSource } from "./competitorHistoryDataSource";
import { buildCompetitorHistoryComparison } from "./competitorHistoryModel";
import { COMPETITOR_BATCH, createCompetitorCapture } from "./competitorHistoryRuntime";
import type { CompetitorHistoryCaptureResult, CompetitorHistoryWriter } from "./competitorHistoryWriter";
import {
    PRICE_GUEST_COUNTS,
    type PriceComparison,
    type PriceComparisonChoices
} from "./priceComparison";
import {
    formatPriceConditionMealType,
    formatPriceConditionRoomType,
    PRICE_CONDITION_MEAL_TYPES,
    PRICE_CONDITION_PRIMARY_ROOM_TYPES
} from "./priceConditionFilter";
import { createPriceFeed, getPriceFeedToday } from "./priceFeed";
import { ROOM_CARD_FRESHNESS, type RateChanges } from "./rateChanges";
import type { RoomChangesRelay } from "./roomChanges";
import {
    createRoomPriceConditions,
    getDefaultRoomPriceCondition,
    getUsualGuestCount,
    type RoomPriceCondition
} from "./roomPriceConditions";
import {
    createRoomPriceBox,
    ensureRoomPriceStyles,
    hasRoomPrice,
    removeRoomPriceArtifacts,
    ROOM_PRICE_CONDITION_ATTRIBUTE,
    ROOM_PRICE_GUEST_ATTRIBUTE,
    ROOM_PRICE_MEAL_ATTRIBUTE,
    ROOM_PRICE_PANEL_SELECTOR,
    ROOM_PRICE_ROOT_ATTRIBUTE,
    ROOM_PRICE_TYPE_ATTRIBUTE,
    type RoomPriceBox
} from "./roomPriceView";
import { resolveSalesSettingClassicSurface } from "./salesSettingClassicRuntime";
import { parseAnalyzeStayDate } from "./standardAnalyzePage";

const STATE_ATTRIBUTE = "data-ra-next-room-price-state";
const HEADING_SELECTOR = '[data-testid="suggestions-heading"]';
/** The standard controls of a card, which use only its left part. */
const DETAIL_SELECTOR = '[data-testid="suggestions-detail-wrapper"]';
/** Can stand at the right end of the heading line. */
const HISTORY_SELECTOR = '[data-testid="suggestions-latest-reflection-at"]';
const GAP = 40;
const HEAD_GAP = 16;
/** Going through the stay dates must not ask for the prices of each one. */
const SETTLE_MS = 1_000;
/** The standard page keeps the cards of the previous stay date for a moment after the address has changed. */
const PREVIOUS_CARDS_LIMIT_MS = 400;
const FAILURE_LIMIT = 3;
const UNREAD_PRICES = "競合の価格を取得できません。時間をおいて再読み込みしてください。";
const NO_PRICE = "この条件の価格はありません。";

export interface RoomPriceRuntimeHandle {
    reconcile(): void;
    stop(): void;
}

export interface StartRoomPriceRuntimeOptions {
    /** What the list above the cards says about the bookings of each room. */
    changes?: RoomChangesRelay;
    /** Shared with the price tabs: the chosen hotel and the number of hotels. */
    choices: PriceComparisonChoices;
    dataSource: CompetitorHistoryDataSource;
    rateChanges?: RateChanges;
    resolveStayDate?: (location: Location) => string | null;
    storage?: Pick<Storage, "getItem" | "removeItem" | "setItem">;
    writer: CompetitorHistoryWriter | null;
}

interface RoomCard {
    box: RoomPriceBox;
    element: HTMLElement;
    roomLabel: string;
}

/** Shows the changes of the bookings and the lowest prices of the competitors beside each standard card of the sales setting tab. */
export function startRoomPriceRuntime(
    documentHost: Document,
    windowHost: Window,
    options: StartRoomPriceRuntimeOptions
): RoomPriceRuntimeHandle {
    const { choices, rateChanges, writer } = options;
    const resolveStayDate = options.resolveStayDate ?? ((location: Location) => parseAnalyzeStayDate(location.pathname));
    const conditions = createRoomPriceConditions(options.storage ?? windowHost.localStorage);
    let stopped = false;
    let cards: RoomCard[] = [];
    /** Headings that got no block, for example without a name. */
    let bareHeadingCount = 0;
    let previousCards: ReadonlySet<HTMLElement> = new Set();
    let previousTimer: number | null = null;
    let openCard: RoomCard | null = null;
    /** The stay date has been open long enough to ask for its prices. */
    let isSettled = false;
    let settleTimer: number | null = null;
    let rateTimer: number | null = null;
    let failureCount = 0;
    /** The server refused or failed too often, so nothing more is asked for until the page is loaded again. */
    let isRefused = false;
    const comparisons = new Map<string, PriceComparison | null>();
    let comparedRecords: unknown = null;
    /** Where the blocks were drawn, so a standard part that has changed its width is noticed. */
    let renderedPlaces = "";
    let hasArtifacts = false;
    let reconcileTimer: number | null = null;
    const feed = createPriceFeed({
        capture: writer === null ? null : createCompetitorCapture(writer, {
            freshness: ROOM_CARD_FRESHNESS,
            onResult: countFailures,
            rateChanges
        }),
        documentHost,
        getBatch: () => isSettled && canAsk() && cards.length > 0 ? COMPETITOR_BATCH : null,
        onChange: render,
        onContext: reconcile,
        recordKeyName: "snapshotKey",
        source: options.dataSource,
        windowHost
    });
    const unsubscribeChanges = options.changes?.subscribe(renderChanges) ?? (() => undefined);
    const unsubscribeRates = rateChanges?.subscribe(followRateChange) ?? (() => undefined);
    const abortController = new AbortController();
    // The callback only asks for the next frame, because redrawing changes what is observed.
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

    const { signal } = abortController;
    documentHost.addEventListener("click", handleClick, { capture: true, signal });
    documentHost.addEventListener("keydown", handleKeydown, { capture: true, signal });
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
            openStayDate(null);
            removeCards();
            setMarker("suspended-route");
            return;
        }
        const isHidden = documentHost.visibilityState === "hidden";
        if (feed.stayDate !== stayDate) {
            const hadStayDate = feed.stayDate !== null;
            openStayDate(stayDate);
            if (hadStayDate) {
                waitForNewCards();
            }
        } else if (!isHidden && feed.day !== getPriceFeedToday()) {
            openStayDate(stayDate);
        }
        if (isHidden) {
            // The blocks stay, so the page is the same when it is shown again.
            feed.pause();
            unsettle();
        }
        const nativeCards = resolveSalesSettingClassicSurface(documentHost)?.nativeCards ?? [];
        if (nativeCards.length === 0) {
            forgetPreviousCards();
            removeCards();
            // The prices are of use in the other standard tabs, too.
            feed.leave({ keepsBatch: true });
            unsettle();
            setMarker("waiting-native-cards");
            return;
        }
        const newCards = nativeCards.filter(({ cardElement }) => !previousCards.has(cardElement));
        if (newCards.length === 0) {
            return;
        }
        forgetPreviousCards();
        if (feed.checkFacility() !== "shown") {
            openStayDate(stayDate);
            removeCards();
        }
        if (!mountCards(newCards)) {
            return;
        }
        if (isHidden) {
            setMarker("suspended-hidden");
            return;
        }
        setMarker("mounted");
        if (feed.resume()) {
            render();
        }
        settle();
        feed.read();
    }

    /** The blocks come and go with the standard cards before the browser draws them. */
    function isOutOfStepWithCards(): boolean {
        const headingCount = documentHost.querySelectorAll(HEADING_SELECTOR).length;
        const mountedCount = cards.filter(({ box, element }) => (
            element.isConnected && element.firstElementChild === box.root
        )).length;
        return headingCount !== mountedCount + bareHeadingCount || mountedCount !== cards.length;
    }

    function openStayDate(stayDate: string | null): void {
        if (stayDate === null && feed.stayDate === null) {
            return;
        }
        feed.open(stayDate);
        comparisons.clear();
        comparedRecords = null;
        unsettle();
        followRateChange();
    }

    /** Fetches the prices again once the booking sites have had time to follow a change of the rate. */
    function followRateChange(): void {
        if (rateTimer !== null) {
            windowHost.clearTimeout(rateTimer);
            rateTimer = null;
        }
        const changedAt = rateChanges?.read(feed.stayDate ?? "") ?? null;
        if (changedAt !== null) {
            rateTimer = windowHost.setTimeout(() => {
                rateTimer = null;
                feed.refresh();
            }, Math.max(0, changedAt + ROOM_CARD_FRESHNESS.changeDelayMs - Date.now()));
        }
    }

    /** The blocks in the old cards keep the prices of the old stay date and leave the page together with them. */
    function waitForNewCards(): void {
        if (cards.length === 0) {
            return;
        }
        forgetPreviousCards();
        previousCards = new Set(cards.map(({ element }) => element));
        cards = [];
        openCard = null;
        previousTimer = windowHost.setTimeout(() => {
            forgetPreviousCards();
            reconcile();
        }, PREVIOUS_CARDS_LIMIT_MS);
    }

    function forgetPreviousCards(): void {
        previousCards = new Set();
        if (previousTimer !== null) {
            windowHost.clearTimeout(previousTimer);
            previousTimer = null;
        }
    }

    /** Nothing new can be found for a stay date that has passed. */
    function canAsk(): boolean {
        return !isRefused && (normalizeDateKey(feed.stayDate ?? "") ?? "") >= getPriceFeedToday();
    }

    function settle(): void {
        if (isSettled || settleTimer !== null) {
            return;
        }
        settleTimer = windowHost.setTimeout(() => {
            settleTimer = null;
            isSettled = true;
            feed.read();
        }, SETTLE_MS);
    }

    function unsettle(): void {
        isSettled = false;
        if (settleTimer !== null) {
            windowHost.clearTimeout(settleTimer);
            settleTimer = null;
        }
    }

    function countFailures(result: CompetitorHistoryCaptureResult): void {
        if (result.status !== "error") {
            failureCount = 0;
        } else if (result.reason !== "aborted") {
            failureCount += 1;
            isRefused = isRefused || result.isRefused === true || failureCount >= FAILURE_LIMIT;
        }
    }

    /** Returns false when a card already holds the block of another copy of this script. */
    function mountCards(nativeCards: readonly { cardElement: HTMLElement; roomLabel: string }[]): boolean {
        const next = nativeCards.map(({ cardElement, roomLabel }): RoomCard => (
            cards.find((card) => card.element === cardElement && card.roomLabel === roomLabel)
            ?? { box: createRoomPriceBox(documentHost, roomLabel), element: cardElement, roomLabel }
        ));
        for (const { box, element } of next) {
            const others = Array.from(element.querySelectorAll(`[${ROOM_PRICE_ROOT_ATTRIBUTE}]`))
                .filter((root) => root !== box.root);
            if (others.length > 0 && box.root.isConnected) {
                stop("suspended-duplicate-root");
                return false;
            }
            for (const other of others) {
                other.remove();
            }
        }
        for (const card of cards) {
            if (!next.includes(card)) {
                card.box.root.remove();
            }
        }
        const isUnchanged = next.length === cards.length && next.every((card, index) => card === cards[index]);
        cards = next;
        hasArtifacts = true;
        if (openCard !== null && !cards.includes(openCard)) {
            openCard = null;
        }
        ensureRoomPriceStyles(documentHost);
        for (const { box, element } of cards) {
            if (element.firstElementChild !== box.root) {
                element.prepend(box.root);
            }
        }
        bareHeadingCount = documentHost.querySelectorAll(HEADING_SELECTOR).length - cards.length;
        if (!isUnchanged) {
            resizeObserver.disconnect();
            const parent = cards[0]?.element.parentElement ?? null;
            if (parent !== null) {
                resizeObserver.observe(parent);
            }
        }
        if (!isUnchanged || JSON.stringify(measurePlaces()) !== renderedPlaces) {
            render();
        }
        return true;
    }

    function removeCards(): void {
        if (!hasArtifacts) {
            return;
        }
        hasArtifacts = false;
        cards = [];
        openCard = null;
        bareHeadingCount = 0;
        resizeObserver.disconnect();
        // Standard cards can leave the page with their blocks inside, where a document query no longer finds them.
        removeRoomPriceArtifacts(documentHost);
    }

    function readCondition(roomLabel: string): RoomPriceCondition | null {
        const { context } = feed;
        return context === null
            ? getDefaultRoomPriceCondition(roomLabel)
            : conditions.read(context.facilityId, roomLabel);
    }

    function compare(condition: RoomPriceCondition | null): PriceComparison | null {
        const { context, stayDate } = feed;
        if (condition === null || context === null || stayDate === null) {
            return null;
        }
        if (comparedRecords !== context.records) {
            comparisons.clear();
            comparedRecords = context.records;
        }
        const key = JSON.stringify([condition.roomType, condition.mealType]);
        if (!comparisons.has(key)) {
            comparisons.set(key, buildCompetitorHistoryComparison({
                facilityId: context.facilityId,
                filters: condition,
                records: context.records,
                stayDate
            }));
        }
        return comparisons.get(key) ?? null;
    }

    function render(): void {
        if (stopped || feed.stayDate === null || cards.length === 0) {
            return;
        }
        const today = getPriceFeedToday();
        const isKnown = feed.context !== null;
        // All places are read before anything is written, so the browser lays out the page only once.
        const places = measurePlaces();
        renderedPlaces = JSON.stringify(places);
        const rooms = cards.map(({ roomLabel }) => {
            const condition = readCondition(roomLabel);
            return { comparison: compare(condition), condition };
        });
        const offered = listOfferedNames(rooms.map(({ comparison }) => comparison));
        const hotelCount = rooms.find(({ comparison }) => comparison !== null)?.comparison?.facilities.length;
        choices.rowCount = hotelCount ?? choices.rowCount;
        const hasPriceOf = ({ comparison, condition }: typeof rooms[number]): boolean => (
            condition !== null && hasRoomPrice(comparison, condition)
        );
        const hasAnyPrice = rooms.some(hasPriceOf);
        for (const [index, card] of cards.entries()) {
            const room = rooms[index] ?? { comparison: null, condition: null };
            const { comparison, condition } = room;
            const { headWidth, left, width } = places[index] ?? { headWidth: 0, left: 0, width: 0 };
            const { hasFailed, outdatedAt, pending, status } = describePrices(comparison?.readAt ?? null);
            const hasNoCompetitors = status === "no-competitors" || (comparison !== null && comparison.facilities.length < 2);
            card.box.render({
                comparison,
                condition,
                hasCompetitors: pending || !hasNoCompetitors,
                headWidth,
                isConditionKnown: isKnown,
                isOpen: card === openCard,
                left,
                mealTypes: offered.mealTypes,
                message: pending || hasPriceOf(room) || (isKnown && condition === null)
                    ? null
                    : !hasFailed || hasAnyPrice
                        ? NO_PRICE
                        // One card speaks for all.
                        : index === 0 ? UNREAD_PRICES : "",
                outdatedAt,
                pending,
                pickedId: choices.facilityId,
                roomTypes: offered.roomTypes,
                rowCount: choices.rowCount,
                today,
                width
            });
        }
        renderChanges();
    }

    /** The list changes more often than the prices, so this touches nothing else. */
    function renderChanges(): void {
        for (const { box, element } of cards) {
            box.renderChanges(options.changes?.read(element) ?? null);
        }
    }

    function describePrices(readAt: string | null): ReturnType<typeof feed.describe> {
        const described = feed.describe(COMPETITOR_BATCH, readAt);
        // Without a batch there is nothing to wait for once the stored prices are read.
        return !canAsk() && feed.context !== null && !described.isRead && described.status !== "running"
            ? { ...described, hasFailed: isRefused, pending: false }
            : described;
    }

    function measurePlaces(): ReturnType<typeof measureFreeSpace>[] {
        return cards.map(({ element }) => measureFreeSpace(element));
    }

    function renderAfterResize(): void {
        if (!stopped && cards.length > 0 && JSON.stringify(measurePlaces()) !== renderedPlaces) {
            render();
        }
    }

    function handleClick(event: MouseEvent): void {
        const { target } = event;
        if (stopped || !(target instanceof Element)) {
            return;
        }
        const card = cards.find(({ box }) => box.root.contains(target)) ?? null;
        if (card !== null && target.closest(`[${ROOM_PRICE_CONDITION_ATTRIBUTE}]`) !== null) {
            openCard = openCard === card ? null : card;
            render();
        } else if (card !== null && card === openCard && target.closest(ROOM_PRICE_PANEL_SELECTOR) !== null) {
            chooseCondition(card, target);
        } else if (openCard !== null) {
            openCard = null;
            render();
        }
    }

    function chooseCondition({ roomLabel }: RoomCard, target: Element): void {
        const read = (attribute: string): string | null => (
            target.closest(`[${attribute}]`)?.getAttribute(attribute) ?? null
        );
        const type = read(ROOM_PRICE_TYPE_ATTRIBUTE);
        const meal = read(ROOM_PRICE_MEAL_ATTRIBUTE);
        const guestCount = PRICE_GUEST_COUNTS.find((count) => String(count) === read(ROOM_PRICE_GUEST_ATTRIBUTE));
        const { context } = feed;
        if (context === null || (type === null && meal === null && guestCount === undefined)) {
            return;
        }
        const current = conditions.read(context.facilityId, roomLabel);
        const roomType = type === null ? current?.roomType ?? null : type || null;
        conditions.write(context.facilityId, roomLabel, {
            guestCount: guestCount ?? current?.guestCount ?? getUsualGuestCount(roomType),
            mealType: meal === null
                ? current === null ? formatPriceConditionMealType("NONE") : current.mealType
                : meal || null,
            roomType
        });
        render();
    }

    function handleKeydown(event: KeyboardEvent): void {
        if (event.key !== "Escape" || openCard === null) {
            return;
        }
        const { box } = openCard;
        openCard = null;
        render();
        if (box.root.contains(documentHost.activeElement)) {
            box.focusCondition();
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

    function setMarker(value: string): void {
        documentHost.documentElement.setAttribute(STATE_ATTRIBUTE, value);
    }

    function stop(finalState = "stopped"): void {
        if (stopped) {
            return;
        }
        feed.stop();
        unsubscribeChanges();
        unsubscribeRates();
        if (rateTimer !== null) {
            windowHost.clearTimeout(rateTimer);
        }
        stopped = true;
        forgetPreviousCards();
        unsettle();
        abortController.abort();
        observer.disconnect();
        if (reconcileTimer !== null) {
            windowHost.clearTimeout(reconcileTimer);
            reconcileTimer = null;
        }
        removeCards();
        setMarker(finalState);
    }
}

function measureFreeSpace(card: HTMLElement): { headWidth: number; left: number; width: number } {
    const box = card.getBoundingClientRect();
    const detail = card.querySelector(DETAIL_SELECTOR)?.getBoundingClientRect();
    const history = card.querySelector(HISTORY_SELECTOR)?.getBoundingClientRect();
    const left = detail === undefined ? box.width : Math.round(detail.right - box.left) + GAP;
    const width = Math.max(0, Math.floor(box.width - left));
    const headEnd = history === undefined || history.width === 0 ? box.width : history.left - box.left - HEAD_GAP;
    return { headWidth: Math.max(0, Math.min(width, Math.floor(headEnd - left))), left, width };
}

function listOfferedNames(comparisons: readonly (PriceComparison | null)[]): { mealTypes: string[]; roomTypes: string[] } {
    const usualRooms = [...PRICE_CONDITION_PRIMARY_ROOM_TYPES, "SEMI_DOUBLE"].map(formatPriceConditionRoomType);
    return {
        mealTypes: [...new Set([
            ...PRICE_CONDITION_MEAL_TYPES.map(formatPriceConditionMealType),
            ...comparisons.flatMap((comparison) => comparison?.mealTypes ?? [])
        ])],
        roomTypes: [...new Set([...usualRooms, ...comparisons.flatMap((comparison) => comparison?.roomTypes ?? [])])]
    };
}
