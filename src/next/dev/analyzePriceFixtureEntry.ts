import { startCompetitorHistoryRuntime } from "../analyze/competitorHistoryRuntime";
import { createPriceComparisonChoices } from "../analyze/priceComparison";
import { startPriceTrendComparisonRuntime } from "../analyze/priceTrendComparisonRuntime";
import { createNextPerformanceRecorder } from "../performance/nextPerformanceRecorder";
import { competitorSource, competitorWriter, FIXTURE_STAY_DATE, trendSource, trendWriter } from "./priceFixtureData";

const stay = new URLSearchParams(window.location.search).get("stay") ?? FIXTURE_STAY_DATE;
const choices = createPriceComparisonChoices();
const resolveStayDate = (location: Location): string | null => (
    location.pathname.startsWith("/dev/fixtures/next-analyze-price/")
        ? location.pathname.endsWith("/2026-08-13") ? "20260813" : stay
        : null
);

startCompetitorHistoryRuntime(document, window, {
    choices,
    dataSource: competitorSource,
    performanceRecorder: createNextPerformanceRecorder({
        documentHost: document,
        sourceRevision: "fixture",
        windowHost: window
    }),
    resolveStayDate,
    writer: competitorWriter
});
startPriceTrendComparisonRuntime(document, window, {
    choices,
    dataSource: trendSource,
    resolveStayDate,
    writer: trendWriter
});
