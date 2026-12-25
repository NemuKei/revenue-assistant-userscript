import type { CompetitorHistoryDataSource } from "../analyze/competitorHistoryDataSource";
import { startCompetitorHistoryRuntime } from "../analyze/competitorHistoryRuntime";
import { createFacilityRelay } from "../analyze/facilityRelay";
import { createPriceComparisonChoices } from "../analyze/priceComparison";
import { createRateChanges, watchRateRequests } from "../analyze/rateChanges";
import { createRoomChangesRelay, type RoomChanges } from "../analyze/roomChanges";
import { startRoomPriceRuntime } from "../analyze/roomPriceRuntime";
import { describeChange, type CellContent } from "../ui/tableCell";
import { competitorSource, competitorWriter, FIXTURE_FACILITY, FIXTURE_STAY_DATE } from "./priceFixtureData";

const CONFIRMED_AFTER_MS = 40;
const stay = new URLSearchParams(window.location.search).get("stay") ?? FIXTURE_STAY_DATE;
const choices = createPriceComparisonChoices();
const relay = createFacilityRelay(document);
const changesRelay = createRoomChangesRelay();
/** Rooms in the order of the cards. The last but one has the widest values, the last one no rank change. */
const CHANGES: readonly { changes: readonly number[]; count: number; pace: CellContent; rank: string }[] = [
    { changes: [0, 1, 3, 5], count: 41, pace: { text: "+2 → 0" }, rank: "3→2 上げ" },
    { changes: [0, 1, 2, 4], count: 21, pace: { text: "+1 → +1" }, rank: "4→3 上げ" },
    { changes: [0, 2, 4, 7], count: 18, pace: { notable: true, text: "+1 → +2", tip: "ランクを上げた後のほうが、個人予約が多く増えています。" }, rank: "5→4 上げ" },
    { changes: [-1, 1, 1, 5], count: 19, pace: { text: "+2 → +1" }, rank: "5→4 上げ" },
    { changes: [-12, 57, 105, -105], count: 105, pace: { text: "+13 → +15" }, rank: "12→11 上げ" },
    { changes: [0, 0, 0, 0], count: 0, pace: { text: "" }, rank: "" }
];
const announceChanges = (isKnown: boolean, added = 0): void => {
    const pending: CellContent = { pending: true, text: "" };
    changesRelay.announce(new Map(Array.from(document.querySelectorAll<HTMLElement>("[data-mock-card]"), (card, index) => {
        const { changes = [], count = 0, pace = { text: "" }, rank = "" } = CHANGES[index] ?? {};
        return [card, {
            changes: [1, 7, 14, 30].map((days, position) => ({
                content: isKnown ? describeChange((changes[position] ?? 0) + added) : pending,
                name: `${days}日`
            })),
            count: isKnown ? { text: String(count + added) } : pending,
            pace: isKnown ? pace : pending,
            rank: isKnown ? { text: rank } : pending,
            segmentName: "個人"
        } satisfies RoomChanges];
    })));
};
const resolveStayDate = (location: Location): string | null => {
    const { pathname } = location;
    const day = /\/2026-08-(\d{2})$/u.exec(pathname)?.[1];
    return pathname.startsWith("/dev/fixtures/next-analyze-room-prices/")
        ? day === undefined ? stay : `202608${day}`
        : null;
};

const rateChanges = createRateChanges();
watchRateRequests(window, () => resolveStayDate(window.location), rateChanges);
// The list has read the history of the ranks.
document.addEventListener("mock-rate-history", (event) => {
    rateChanges.announce(resolveStayDate(window.location) ?? "", Date.parse((event as CustomEvent<string>).detail));
});
document.addEventListener("mock-new-booking", () => {
    announceChanges(true, 1);
});
// The list above the cards is there with them, and confirms the facility and the numbers a moment later.
document.addEventListener("mock-shown", () => {
    announceChanges(false);
    window.setTimeout(() => {
        announceChanges(true);
        const stayDate = resolveStayDate(window.location);
        const facilityLabel = document.querySelector("[data-mock-facility]")?.textContent ?? "";
        if (stayDate !== null && document.querySelector("[data-mock-cards]") !== null) {
            relay.announce(stayDate, facilityLabel === FIXTURE_FACILITY.facilityLabel
                ? FIXTURE_FACILITY
                : { facilityId: "yad:other", facilityLabel });
        }
    }, CONFIRMED_AFTER_MS);
});

let controller = new AbortController();
const source: CompetitorHistoryDataSource = {
    cancel() {
        controller.abort();
        controller = new AbortController();
        competitorSource.cancel();
    },
    async load(stayDate) {
        const facility = await relay.read(stayDate, controller.signal);
        const result = facility === null
            ? { status: "error" as const, contextKey: stayDate, reason: "aborted" as const }
            : await competitorSource.load(stayDate);
        return facility === null || result.status === "error" ? result : { ...result, ...facility };
    },
    stop() {
        controller.abort();
    }
};

startCompetitorHistoryRuntime(document, window, {
    choices,
    dataSource: competitorSource,
    rateChanges,
    resolveStayDate,
    writer: competitorWriter
});
startRoomPriceRuntime(document, window, {
    changes: changesRelay,
    choices,
    dataSource: source,
    rateChanges,
    resolveStayDate,
    writer: competitorWriter
});
