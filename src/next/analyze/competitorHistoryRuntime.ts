import { normalizeDateKey } from "../../curveCore";
import type {
    NextPerformanceOutcome,
    NextPerformanceRecorder,
    NextPerformanceSource
} from "../performance/nextPerformanceRecorder";
import {
    createCompetitorHistoryDataSource,
    type CompetitorHistoryDataSource
} from "./competitorHistoryDataSource";
import { buildCompetitorHistoryComparison } from "./competitorHistoryModel";
import {
    createCompetitorHistoryWriter,
    type CompetitorHistoryCaptureResult,
    type CompetitorHistoryWriter
} from "./competitorHistoryWriter";
import { createPriceComparisonChoices, type PriceComparisonChoices } from "./priceComparison";
import {
    startPriceComparisonRuntime,
    type PriceComparisonRuntimeHandle,
    type PriceComparisonSurface,
    type PriceComparisonTab
} from "./priceComparisonRuntime";
import { PRICE_CONDITION_PRIMARY_ROOM_TYPES } from "./priceConditionFilter";
import { getPriceFeedToday, type PriceCapture, type PriceCaptureResult } from "./priceFeed";
import {
    COMPETITOR_TAB_FRESHNESS,
    getOldestValidTime,
    type PriceFreshness,
    type RateChanges
} from "./rateChanges";
import { isVisiblyRendered, parseAnalyzeStayDate } from "./standardAnalyzePage";

const COMPETITOR_HISTORY_ROOT_ATTRIBUTE = "data-ra-next-competitor-history-root";
/** Stands right above the standard table. */
const STANDARD_TAX_TEXT_SELECTOR = '[data-testid="competitor-price-tax-included-text"]';
const STANDARD_TABLE_CELL_SELECTOR = '[data-testid="competitor-filter-stay-num"]';
/** One batch covers every room type and meal of a stay date. */
export const COMPETITOR_BATCH = "all";

export interface StartCompetitorHistoryRuntimeOptions {
    /** Shared with the price trends, so both tabs show the same choice. */
    choices?: PriceComparisonChoices;
    dataSource?: CompetitorHistoryDataSource;
    performanceRecorder?: NextPerformanceRecorder;
    rateChanges?: RateChanges;
    resolveStayDate?: (location: Location) => string | null;
    writer?: CompetitorHistoryWriter | null;
}

export function startCompetitorHistoryRuntime(
    documentHost: Document = document,
    windowHost: Window = window,
    options: StartCompetitorHistoryRuntimeOptions = {}
): PriceComparisonRuntimeHandle {
    const writer = options.writer === undefined ? createCompetitorHistoryWriter({ windowHost }) : options.writer;
    const performance = createPerformanceMarks(options.performanceRecorder);
    const tab: PriceComparisonTab = {
        anchorSelector: STANDARD_TAX_TEXT_SELECTOR,
        axis: "date",
        buildComparison: buildCompetitorHistoryComparison,
        capture: writer === null ? null : createCompetitorCapture(writer, {
            freshness: COMPETITOR_TAB_FRESHNESS,
            onResult(result) {
                markResult(result, performance.markToday);
            },
            rateChanges: options.rateChanges
        }),
        dataSource: options.dataSource ?? createCompetitorHistoryDataSource({ windowHost }),
        daysAhead: Number.POSITIVE_INFINITY,
        markers: {
            mounted: "mounted-local-history",
            stateAttribute: "data-ra-next-analyze-state",
            waiting: "waiting-native-competitor-tab"
        },
        needsPricesInThePast: false,
        observer: performance,
        place: "below",
        recordKeyName: "snapshotKey",
        resolveSurface: resolveCompetitorHistorySurface,
        // Found in the search over all room types, although no request asks for it alone.
        roomTypes: [...PRICE_CONDITION_PRIMARY_ROOM_TYPES, "SEMI_DOUBLE"],
        rootAttribute: COMPETITOR_HISTORY_ROOT_ATTRIBUTE
    };
    return startPriceComparisonRuntime(documentHost, windowHost, {
        choices: options.choices ?? createPriceComparisonChoices(),
        resolveStayDate: options.resolveStayDate ?? ((location) => parseAnalyzeStayDate(location.pathname)),
        tab
    });
}

/** Null until the standard table is there, because the block stands right below it. */
function resolveCompetitorHistorySurface(documentHost: Document): PriceComparisonSurface | null {
    const parent = documentHost.querySelector<HTMLElement>(STANDARD_TAX_TEXT_SELECTOR)?.parentElement ?? null;
    const standardParts = Array.from(parent?.children ?? []).filter((child): child is HTMLElement => (
        child instanceof HTMLElement && !child.hasAttribute(COMPETITOR_HISTORY_ROOT_ATTRIBUTE)
    ));
    const position = standardParts.findIndex((part) => part.querySelector(STANDARD_TABLE_CELL_SELECTOR) !== null);
    const table = standardParts[position];
    return parent === null || table === undefined || !isVisiblyRendered(table)
        ? null
        : { before: standardParts[position + 1] ?? null, parent };
}

export function createCompetitorCapture(
    writer: CompetitorHistoryWriter,
    { freshness, onResult, rateChanges }: {
        freshness: PriceFreshness;
        onResult(result: CompetitorHistoryCaptureResult): void;
        rateChanges: RateChanges | undefined;
    }
): PriceCapture {
    return {
        cancel: () => writer.cancel(),
        keyOf: () => COMPETITOR_BATCH,
        repeatsOnReturn: true,
        async run({ facilityId, records, stayDate }) {
            // The prices of a stay date that has passed do not change any more.
            const validFrom = (normalizeDateKey(stayDate) ?? "") < getPriceFeedToday()
                ? Number.NEGATIVE_INFINITY
                : getOldestValidTime(Date.now(), rateChanges?.read(stayDate) ?? null, freshness);
            const result = await writer.capture({ existingRecords: records, facilityId, stayDate, validFrom });
            onResult(result);
            return toCaptureResult(result);
        },
        stop: () => writer.stop()
    };
}

function toCaptureResult(result: CompetitorHistoryCaptureResult): PriceCaptureResult {
    switch (result.status) {
        case "stored":
            return { records: result.records, status: "settled" };
        case "skipped":
            return {
                records: result.records,
                status: result.reason === "no-competitors" && result.records.length === 0 ? "no-competitors" : "settled"
            };
        case "unavailable":
            return { records: [], status: "failed" };
        case "error":
            return { records: [], status: result.reason === "aborted" ? "aborted" : "failed" };
    }
}

function markResult(
    result: CompetitorHistoryCaptureResult,
    mark: (outcome: NextPerformanceOutcome, source: NextPerformanceSource) => void
): void {
    if (result.status === "stored") {
        mark("ready", "network");
    } else if (result.status === "skipped") {
        mark(
            result.reason === "already-stored" ? "ready" : "empty",
            result.reason === "already-stored" ? "cache" : "network"
        );
    } else if (result.status === "unavailable") {
        mark("partial", "network");
    } else if (result.reason !== "aborted") {
        mark("error", "network");
    }
}

/** Times from opening the standard tab to the stored prices and to those of today. */
function createPerformanceMarks(recorder: NextPerformanceRecorder | undefined): {
    markToday(outcome: NextPerformanceOutcome, source: NextPerformanceSource): void;
    onLeave(): void;
    onShown(): void;
    onStored(outcome: "error" | "partial" | "ready"): void;
} {
    let contextCount = 0;
    let generation: number | null = null;
    /** After a change of the stay date the stored prices can be there before the standard tab is. */
    let earlyOutcome: "error" | "partial" | "ready" | null = null;
    const markStored = (outcome: "error" | "partial" | "ready"): void => {
        if (generation === null) {
            earlyOutcome = outcome;
            return;
        }
        earlyOutcome = null;
        if (outcome !== "error") {
            recorder?.setCohort(generation, { warmth: outcome === "ready" ? "warm" : "revalidate" });
        }
        recorder?.mark(generation, {
            freshness: "unknown",
            name: "competitorCachePainted",
            outcome,
            source: outcome === "error" ? "network" : "cache"
        });
    };
    return {
        markToday(outcome, source) {
            if (generation !== null) {
                recorder?.mark(generation, {
                    freshness: outcome === "ready" || outcome === "empty" ? "fresh" : "unknown",
                    name: "competitorFreshSettled",
                    outcome,
                    source
                });
            }
        },
        onLeave() {
            if (generation !== null) {
                recorder?.clear(generation);
                generation = null;
            }
        },
        onShown() {
            if (recorder === undefined) {
                return;
            }
            if (generation === null) {
                contextCount += 1;
                generation = recorder.beginContext({
                    contextToken: String(contextCount),
                    operation: "competitor-surface",
                    route: "competitor"
                });
                recorder.mark(generation, { name: "surfaceObserved", outcome: "ready", source: "none" });
            }
            recorder.mark(generation, { name: "shellPainted", outcome: "ready", source: "none" });
            if (earlyOutcome !== null) {
                markStored(earlyOutcome);
            }
        },
        onStored: markStored
    };
}
