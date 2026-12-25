import {
    detectLegacyClassicRuntime,
    startRevenueAssistantRuntime
} from "./runtimeLease";
import { resolveNextRuntimeMarker } from "./runtimeMarker";
import { startLiveCalendarCueRuntime } from "./live/liveCalendarCueRuntime";
import { createCompetitorHistoryDataSource } from "./analyze/competitorHistoryDataSource";
import { startCompetitorHistoryRuntime } from "./analyze/competitorHistoryRuntime";
import { createCompetitorHistoryWriter } from "./analyze/competitorHistoryWriter";
import { createFacilityRelay } from "./analyze/facilityRelay";
import { startBookingCurveReferenceRuntime } from "./analyze/bookingCurveReferenceRuntime";
import { createBookingCurveReferenceDataSource } from "./analyze/bookingCurveReferenceDataSource";
import { startSalesSettingClassicRuntime } from "./analyze/salesSettingClassicRuntime";
import { createRateChanges, watchRateRequests } from "./analyze/rateChanges";
import { createRoomChangesRelay } from "./analyze/roomChanges";
import { startRoomPriceRuntime } from "./analyze/roomPriceRuntime";
import { createPriceComparisonChoices } from "./analyze/priceComparison";
import { parseAnalyzeStayDate } from "./analyze/standardAnalyzePage";
import { startPriceTrendComparisonRuntime } from "./analyze/priceTrendComparisonRuntime";
import { createNextBookingCurveAcquisitionCoordinator } from "./bookingCurve/bookingCurveAcquisitionCoordinator";
import { startBookingCurveAcquisitionRuntime } from "./bookingCurve/bookingCurveAcquisitionRuntime";
import { createLiveCalendarSummaryDataSource } from "./live/liveCalendarSummaryDataSource";
import { startNextMonthlyProgressRuntime } from "./monthlyProgress/monthlyProgressRuntime";
import { createBookingCurveRankReadCoordinator } from "./analyze/bookingCurveRankReadCoordinator";
import { createRankLearningCaptureWriter } from "./rankLearning/rankLearningCaptureWriter";
import { createNextPerformanceRecorder } from "./performance/nextPerformanceRecorder";
import { startBulkRankCalendarRuntime } from "./bulkRankCalendar/bulkRankCalendarRuntime";
import { startRankStatusRangeProbeHarness } from "./rankLearning/rankStatusRangeProbeHarness";

const SCRIPT_NAME = typeof GM_info === "undefined"
    ? "Revenue Assistant Next (Candidate)"
    : GM_info.script?.name ?? "Revenue Assistant Next (Candidate)";
const SCRIPT_VERSION = typeof GM_info === "undefined"
    ? "local"
    : GM_info.script?.version ?? "unknown";
const NEXT_RUNTIME_STATE_ATTRIBUTE = "data-ra-next-runtime-state";
const NEXT_RUNTIME_VERSION_ATTRIBUTE = "data-ra-next-runtime-version";

const runtimeResult = startRevenueAssistantRuntime({
    requestedMode: "next",
    host: window,
    legacyDomDetected: detectLegacyClassicRuntime(document),
    start: startNextCandidateRuntime
});

const runtimeState = resolveNextRuntimeMarker(
    runtimeResult,
    document.documentElement.getAttribute(NEXT_RUNTIME_STATE_ATTRIBUTE)
);
document.documentElement.setAttribute(NEXT_RUNTIME_STATE_ATTRIBUTE, runtimeState);

if (!runtimeResult.started) {
    console.warn(`[${SCRIPT_NAME}] did not start`, runtimeResult);
}

function startNextCandidateRuntime(): void {
    document.documentElement.setAttribute(NEXT_RUNTIME_VERSION_ATTRIBUTE, SCRIPT_VERSION);
    const performanceRecorder = createNextPerformanceRecorder({
        documentHost: document,
        sourceRevision: SCRIPT_VERSION,
        windowHost: window
    });
    const bookingCurveAcquisition = createNextBookingCurveAcquisitionCoordinator({
        performanceRecorder,
        windowHost: window
    });
    const rankLearningCaptureWriter = createRankLearningCaptureWriter({ windowHost: window });
    const liveCalendarSummary = createLiveCalendarSummaryDataSource({
        acquisition: bookingCurveAcquisition,
        documentHost: document,
        rankLearningCaptureWriter,
        windowHost: window
    });
    const rankReads = createBookingCurveRankReadCoordinator({ windowHost: window });
    const bookingCurveReferenceRankReads = rankReads.createConsumer("booking-curve-reference");
    const salesSettingRankReads = rankReads.createConsumer("sales-setting");
    startBulkRankCalendarRuntime(document, window, {
        acquisition: bookingCurveAcquisition,
        calendarSummary: liveCalendarSummary
    });
    startLiveCalendarCueRuntime(document, window, {
        calendarSummary: liveCalendarSummary,
        performanceRecorder
    });
    const priceChoices = createPriceComparisonChoices();
    // One writer for both places, so neither fetches prices the other one has just fetched.
    const competitorHistoryWriter = createCompetitorHistoryWriter({ windowHost: window });
    const facilityRelay = createFacilityRelay(document);
    const roomChangesRelay = createRoomChangesRelay();
    const rateChanges = createRateChanges();
    watchRateRequests(window, () => parseAnalyzeStayDate(window.location.pathname), rateChanges);
    startCompetitorHistoryRuntime(document, window, {
        choices: priceChoices,
        performanceRecorder,
        rateChanges,
        writer: competitorHistoryWriter
    });
    startBookingCurveReferenceRuntime(document, window, {
        dataSource: createBookingCurveReferenceDataSource({
            acquisition: bookingCurveAcquisition,
            documentHost: document,
            windowHost: window
        }),
        rankStatusDataSource: bookingCurveReferenceRankReads.rankStatusDataSource
    });
    startSalesSettingClassicRuntime(document, window, {
        dataSource: createBookingCurveReferenceDataSource({
            acquisition: bookingCurveAcquisition,
            documentHost: document,
            windowHost: window
        }),
        onFacility: facilityRelay.announce,
        onRateChange: rateChanges.announce,
        onRooms: roomChangesRelay.announce,
        performanceRecorder,
        rankStatusDataSource: salesSettingRankReads.rankStatusDataSource
    });
    startRoomPriceRuntime(document, window, {
        changes: roomChangesRelay,
        choices: priceChoices,
        dataSource: createCompetitorHistoryDataSource({ readFacility: facilityRelay.read, windowHost: window }),
        rateChanges,
        writer: competitorHistoryWriter
    });
    startPriceTrendComparisonRuntime(document, window, { choices: priceChoices });
    startBookingCurveAcquisitionRuntime(document, window, {
        calendarSummary: liveCalendarSummary,
        coordinator: bookingCurveAcquisition
    });
    startNextMonthlyProgressRuntime(document, window);
    startRankStatusRangeProbeHarness(document, window);
    console.info(`[${SCRIPT_NAME}] candidate runtime ready`, {
        href: window.location.href,
        mode: "server-read-only/local-bounded-history",
        version: SCRIPT_VERSION
    });
}
