import { createPriceComparisonChoices, type PriceComparisonChoices } from "./priceComparison";
import {
    startPriceComparisonRuntime,
    type PriceComparisonRuntimeHandle,
    type PriceComparisonSurface,
    type PriceComparisonTab
} from "./priceComparisonRuntime";
import { formatPriceConditionRoomType, PRICE_CONDITION_PRIMARY_ROOM_TYPES } from "./priceConditionFilter";
import type { PriceCapture, PriceCaptureResult } from "./priceFeed";
import {
    createPriceTrendCaptureWriter,
    PRICE_TREND_CAPTURE_ROOM_TYPES,
    PRICE_TREND_MAX_STAY_DATE_OFFSET_DAYS,
    type PriceTrendCaptureResult,
    type PriceTrendCaptureWriter
} from "./priceTrendCaptureWriter";
import {
    createPriceTrendComparisonDataSource,
    type PriceTrendComparisonDataSource
} from "./priceTrendComparisonDataSource";
import { buildPriceTrendComparison } from "./priceTrendComparisonModel";
import { isVisiblyRendered, parseAnalyzeStayDate } from "./standardAnalyzePage";

const PRICE_TREND_ROOT_ATTRIBUTE = "data-ra-next-price-trend-comparison-root";
const STANDARD_CONTENT_SELECTOR = '[data-testid="price-trends-content"]';
const STANDARD_FILTER_SELECTOR = '[data-testid="price-trends-filter-item"]';
const EVERY_ROOM_TYPE = "unspecified";

export interface StartPriceTrendComparisonRuntimeOptions {
    /** Shared with the competitor prices, so both tabs show the same choice. */
    choices?: PriceComparisonChoices;
    dataSource?: PriceTrendComparisonDataSource;
    resolveStayDate?: (location: Location) => string | null;
    writer?: PriceTrendCaptureWriter | null;
}

export function startPriceTrendComparisonRuntime(
    documentHost: Document = document,
    windowHost: Window = window,
    options: StartPriceTrendComparisonRuntimeOptions = {}
): PriceComparisonRuntimeHandle {
    const writer = options.writer === undefined ? createPriceTrendCaptureWriter({ windowHost }) : options.writer;
    const tab: PriceComparisonTab = {
        anchorSelector: STANDARD_CONTENT_SELECTOR,
        axis: "days-before-stay",
        buildComparison: buildPriceTrendComparison,
        capture: writer === null ? null : createCapture(writer),
        dataSource: options.dataSource ?? createPriceTrendComparisonDataSource({ windowHost }),
        daysAhead: PRICE_TREND_MAX_STAY_DATE_OFFSET_DAYS,
        markers: {
            mounted: "mounted-local-comparison",
            stateAttribute: "data-ra-next-price-trend-state",
            waiting: "waiting-native-price-trend-tab"
        },
        needsPricesInThePast: true,
        place: "above",
        recordKeyName: "recordKey",
        resolveSurface: resolvePriceTrendSurface,
        roomTypes: PRICE_CONDITION_PRIMARY_ROOM_TYPES,
        rootAttribute: PRICE_TREND_ROOT_ATTRIBUTE
    };
    return startPriceComparisonRuntime(documentHost, windowHost, {
        choices: options.choices ?? createPriceComparisonChoices(),
        resolveStayDate: options.resolveStayDate ?? ((location) => parseAnalyzeStayDate(location.pathname)),
        tab
    });
}

/** Above the standard filters, which stay together with the chart they change. */
function resolvePriceTrendSurface(documentHost: Document): PriceComparisonSurface | null {
    const content = documentHost.querySelector<HTMLElement>(STANDARD_CONTENT_SELECTOR);
    const parent = content?.parentElement ?? null;
    if (content === null || parent === null || !isVisiblyRendered(content)) {
        return null;
    }
    const filters = Array.from(parent.children).find((child) => (
        child !== content && child.querySelector(STANDARD_FILTER_SELECTOR) !== null
    ));
    return { before: filters ?? content, parent };
}

function createCapture(writer: PriceTrendCaptureWriter): PriceCapture {
    return {
        cancel: () => writer.cancel(),
        keyOf: ({ roomType }) => (
            roomType === null
                ? EVERY_ROOM_TYPE
                : PRICE_TREND_CAPTURE_ROOM_TYPES.find((code) => formatPriceConditionRoomType(code) === roomType) ?? null
        ),
        repeatsOnReturn: false,
        async run({ facilityId, facilityLabel, records, stayDate }, key) {
            return toCaptureResult(await writer.capture({
                existingRecords: records,
                facilityId,
                facilityLabel,
                roomType: key === EVERY_ROOM_TYPE ? null : key,
                stayDate
            }));
        },
        stop: () => writer.stop()
    };
}

function toCaptureResult(result: PriceTrendCaptureResult): PriceCaptureResult {
    switch (result.status) {
        case "stored":
        case "skipped":
            return { records: result.records, status: "settled" };
        case "unavailable":
            return { records: [], status: "failed" };
        case "error":
            return { records: [], status: result.reason === "aborted" ? "aborted" : "failed" };
    }
}
