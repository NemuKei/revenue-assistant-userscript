import type { CompetitorHistoryDataSource } from "../analyze/competitorHistoryDataSource";
import { startCompetitorHistoryRuntime } from "../analyze/competitorHistoryRuntime";
import { createFacilityRelay } from "../analyze/facilityRelay";
import { createPriceComparisonChoices } from "../analyze/priceComparison";
import { startRoomPriceRuntime } from "../analyze/roomPriceRuntime";
import { competitorSource, competitorWriter, FIXTURE_FACILITY, FIXTURE_STAY_DATE } from "./priceFixtureData";

const CONFIRMED_AFTER_MS = 40;
const stay = new URLSearchParams(window.location.search).get("stay") ?? FIXTURE_STAY_DATE;
const choices = createPriceComparisonChoices();
const relay = createFacilityRelay(document);
const resolveStayDate = (location: Location): string | null => {
    const { pathname } = location;
    const day = /\/2026-08-(\d{2})$/u.exec(pathname)?.[1];
    return pathname.startsWith("/dev/fixtures/next-analyze-room-prices/")
        ? day === undefined ? stay : `202608${day}`
        : null;
};

// The list above the cards confirms the facility a moment after the cards are there.
document.addEventListener("mock-shown", () => {
    window.setTimeout(() => {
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
    resolveStayDate,
    writer: competitorWriter
});
startRoomPriceRuntime(document, window, { choices, dataSource: source, resolveStayDate, writer: competitorWriter });
