import {
    getDaysBetweenDateKeys,
    normalizeDateKey,
    shiftDate,
    type CurveSegment
} from "../../curveCore";
import { resolveRankRecommendationRankChangeDirection } from "../../rankOrder";
import {
    buildAdjustmentReviewEventKey,
    type AdjustmentReviewDirection,
    type AdjustmentReviewIntentAssessment,
    type AdjustmentReviewObservation
} from "../adjustmentReview/adjustmentReviewModel";
import type { BookingCurveReferenceScope } from "./bookingCurveReferenceDataSource";
import type {
    BookingCurveReferenceCurrentSummary,
    BookingCurveReferenceMetricSummary,
    BookingCurveReferenceSeriesPoint,
    BookingCurveReferenceViewModel
} from "./bookingCurveReferenceModel";
import {
    buildBookingCurveRankHistoryViewState,
    type BookingCurveRankHistoryViewState,
    type BookingCurveRankStatusSnapshot
} from "./bookingCurveRankMarkerModel";
import type { BookingCurveRankStatusLoadResult } from "./bookingCurveRankStatusDataSource";

const CHANGE_DAYS = [1, 7, 30] as const;
const PACE_DAYS = 7;
/** Differs from "全体", which means both individual and group bookings. */
export const SALES_SETTING_HOTEL_LABEL = "ホテル全体";

export interface SalesSettingClassicRankSummary {
    afterRankName: string | null;
    beforeRankName: string | null;
    daysAgo: number | null;
    direction: AdjustmentReviewDirection;
    intentAssessment: AdjustmentReviewIntentAssessment;
    observation: AdjustmentReviewObservation | null;
    /** The first date on which the seven days after the change are complete. */
    settledDate: string | null;
}

export interface SalesSettingRoomRow {
    capacityRooms: number | null;
    /** Changes since 1, 7 and 30 days ago, in the selected segment. */
    changes: readonly (number | null)[];
    label: string;
    rank: SalesSettingClassicRankSummary | null;
    scopeKey: string;
    segmentRooms: number | null;
    totalRooms: number | null;
}

export interface SalesSettingClassicCardViewModel {
    curve: BookingCurveReferenceViewModel | null;
    rankHistory: BookingCurveRankHistoryViewState;
    rankSummary: SalesSettingClassicRankSummary | null;
    scope: BookingCurveReferenceScope;
}

export interface SalesSettingClassicOverallViewModel {
    capacityRooms: number | null;
    curve: BookingCurveReferenceViewModel | null;
    summary: BookingCurveReferenceCurrentSummary;
}

export interface SalesSettingClassicViewModel {
    cards: readonly SalesSettingClassicCardViewModel[];
    overall: SalesSettingClassicOverallViewModel;
}

export interface SalesSettingClassicRankState {
    error: Extract<BookingCurveRankStatusLoadResult, { status: "error" }>["reason"] | null;
    loading: boolean;
    snapshot: BookingCurveRankStatusSnapshot | null;
}

export function buildSalesSettingClassicViewModel(options: {
    curves: readonly BookingCurveReferenceViewModel[];
    rankState: SalesSettingClassicRankState;
    scopes: readonly BookingCurveReferenceScope[];
    todayDate: string;
}): SalesSettingClassicViewModel {
    const curveByScope = new Map(options.curves.map((curve) => [curve.scope.key, curve]));
    const hotelCurve = curveByScope.get("hotel") ?? null;
    const roomScopes = options.scopes.filter((scope) => scope.kind === "roomGroup");
    const cards = roomScopes.map((scope): SalesSettingClassicCardViewModel => {
        const curve = curveByScope.get(scope.key) ?? null;
        const rankHistory = resolveRankHistory(scope, options.rankState);
        const latestEvent = rankHistory.status === "ready"
            ? rankHistory.events.slice().sort((left, right) => right.reflectedAt.localeCompare(left.reflectedAt))[0] ?? null
            : null;
        const evaluatedEvent = latestEvent === null || curve === null
            ? null
            : curve.adjustmentReviewEvents.find((event) => event.eventKey === buildAdjustmentReviewEventKey({
                afterRankName: latestEvent.afterRankName,
                beforeRankName: latestEvent.beforeRankName,
                reflectedAt: latestEvent.reflectedAt,
                roomGroupId: latestEvent.roomGroupId,
                stayDate: latestEvent.stayDate
            })) ?? null;
        return {
            curve,
            rankHistory,
            rankSummary: latestEvent === null
                ? null
                : {
                    afterRankName: latestEvent.afterRankName,
                    beforeRankName: latestEvent.beforeRankName,
                    daysAgo: resolveDaysAgo(options.todayDate, latestEvent.reflectedDate),
                    direction: resolveRankRecommendationRankChangeDirection(latestEvent).direction,
                    intentAssessment: evaluatedEvent?.intentAssessments[PACE_DAYS] ?? {
                        followUpDirection: null,
                        nextAction: "needs-evidence",
                        state: "unavailable"
                    },
                    observation: evaluatedEvent?.observations[PACE_DAYS] ?? null,
                    settledDate: shiftDate(latestEvent.reflectedDate, PACE_DAYS)
                },
            scope
        };
    });
    return {
        cards,
        overall: {
            capacityRooms: sumComplete(cards.map((card) => card.curve?.capacityRooms ?? null)),
            curve: hotelCurve,
            summary: {
                all: sumMetricSummaries(cards.map((card) => card.curve?.currentSummary.all ?? null)),
                group: hotelCurve?.currentSummary.group ?? createEmptyMetricSummary(),
                transient: hotelCurve?.currentSummary.transient ?? createEmptyMetricSummary()
            }
        }
    };
}

/** One row per room group in the standard card order, led by the whole hotel. */
export function buildSalesSettingRoomRows(
    viewModel: SalesSettingClassicViewModel,
    segment: CurveSegment
): SalesSettingRoomRow[] {
    return [
        buildRoomRow({
            capacityRooms: viewModel.overall.capacityRooms,
            label: SALES_SETTING_HOTEL_LABEL,
            rank: null,
            scopeKey: "hotel",
            segment,
            summary: viewModel.overall.summary
        }),
        ...viewModel.cards.map((card) => buildRoomRow({
            capacityRooms: card.curve?.capacityRooms ?? null,
            label: card.scope.label,
            rank: card.rankSummary,
            scopeKey: card.scope.key,
            segment,
            summary: card.curve?.currentSummary ?? null
        }))
    ];
}

function buildRoomRow(options: {
    capacityRooms: number | null;
    label: string;
    rank: SalesSettingClassicRankSummary | null;
    scopeKey: string;
    segment: CurveSegment;
    summary: BookingCurveReferenceCurrentSummary | null;
}): SalesSettingRoomRow {
    const metric = options.summary?.[options.segment] ?? createEmptyMetricSummary();
    const previousValues: Record<typeof CHANGE_DAYS[number], number | null> = {
        1: metric.previousDayValue,
        7: metric.previousWeekValue,
        30: metric.previousMonthValue
    };
    return {
        capacityRooms: options.capacityRooms,
        changes: CHANGE_DAYS.map((days) => {
            const previous = previousValues[days];
            return metric.currentValue === null || previous === null ? null : metric.currentValue - previous;
        }),
        label: options.label,
        rank: options.rank,
        scopeKey: options.scopeKey,
        segmentRooms: metric.currentValue,
        totalRooms: options.summary?.all.currentValue ?? null
    };
}

/** How far the rooms on hand are from a reference line, read at today's position on the drawn line. */
export function resolveSalesSettingReferenceGap(
    curve: BookingCurveReferenceViewModel,
    segment: CurveSegment,
    seriesId: "recent" | "seasonal"
): number | null {
    const current = curve.currentSummary[segment].currentValue;
    const points = curve.panels.find((panel) => panel.segment === segment)?.[seriesId].points;
    const stayDate = normalizeDateKey(curve.stayDate);
    const asOfDate = normalizeDateKey(curve.asOfDate);
    const leadDays = stayDate === null || asOfDate === null
        ? null
        : getDaysBetweenDateKeys(stayDate, asOfDate);
    if (current === null || points === undefined || leadDays === null) {
        return null;
    }
    const reference = readLineValueAtLeadDays(points, leadDays);
    return reference === null ? null : current - reference;
}

function readLineValueAtLeadDays(
    points: readonly BookingCurveReferenceSeriesPoint[],
    leadDays: number
): number | null {
    if (leadDays < 0) {
        return points.find((point) => point.tick === "ACT")?.value ?? null;
    }
    let farther: { tick: number; value: number | null } | null = null;
    for (const { tick, value } of points) {
        if (typeof tick !== "number") {
            continue;
        }
        if (tick === leadDays) {
            return value;
        }
        if (tick > leadDays) {
            farther = { tick, value };
            continue;
        }
        if (farther === null || farther.value === null || value === null) {
            return null;
        }
        return farther.value + (value - farther.value) * ((farther.tick - leadDays) / (farther.tick - tick));
    }
    return null;
}

function resolveRankHistory(
    scope: BookingCurveReferenceScope,
    state: SalesSettingClassicRankState
): BookingCurveRankHistoryViewState {
    if (state.snapshot !== null) {
        return buildBookingCurveRankHistoryViewState(state.snapshot, scope);
    }
    if (state.error !== null) {
        return { status: "error", reason: state.error };
    }
    return state.loading ? { status: "loading" } : { status: "empty", invalidEventCount: 0 };
}

function sumMetricSummaries(
    summaries: readonly (BookingCurveReferenceMetricSummary | null)[]
): BookingCurveReferenceMetricSummary {
    return {
        currentValue: sumComplete(summaries.map((summary) => summary?.currentValue ?? null)),
        previousDayValue: sumComplete(summaries.map((summary) => summary?.previousDayValue ?? null)),
        previousMonthValue: sumComplete(summaries.map((summary) => summary?.previousMonthValue ?? null)),
        previousWeekValue: sumComplete(summaries.map((summary) => summary?.previousWeekValue ?? null))
    };
}

function sumComplete(values: readonly (number | null)[]): number | null {
    return values.length === 0 || values.some((value) => value === null)
        ? null
        : values.reduce<number>((sum, value) => sum + (value ?? 0), 0);
}

function createEmptyMetricSummary(): BookingCurveReferenceMetricSummary {
    return {
        currentValue: null,
        previousDayValue: null,
        previousMonthValue: null,
        previousWeekValue: null
    };
}

function resolveDaysAgo(todayDate: string, reflectedDate: string): number | null {
    const today = normalizeDateKey(todayDate);
    const reflected = normalizeDateKey(reflectedDate);
    if (today === null || reflected === null) {
        return null;
    }
    const value = getDaysBetweenDateKeys(today, reflected);
    return value === null || value < 0 ? null : value;
}
