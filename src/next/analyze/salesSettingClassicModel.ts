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
    BookingCurveReferenceViewModel
} from "./bookingCurveReferenceModel";
import {
    buildBookingCurveRankHistoryViewState,
    type BookingCurveRankHistoryViewState,
    type BookingCurveRankStatusSnapshot
} from "./bookingCurveRankMarkerModel";
import type { BookingCurveRankStatusLoadResult } from "./bookingCurveRankStatusDataSource";

/** The list and the cards show the changes since so many days ago. */
export const CHANGE_DAYS = [1, 7, 14, 30] as const;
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
    /** One change for each of the days above, in the selected segment. */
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
        14: metric.previousFortnightValue,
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
        previousFortnightValue: sumComplete(summaries.map((summary) => summary?.previousFortnightValue ?? null)),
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
        previousFortnightValue: null,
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
