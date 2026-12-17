import {
    type BookingCurveRawSourceRecord
} from "../../bookingCurveRawSourceContract";
import {
    getDaysBetweenDateKeys,
    shiftDate,
    toCompactDateKey,
    type BookingCurveApiPoint
} from "../../curveCore";
import {
    resolveRankRecommendationRankChangeDirection,
    type RankRecommendationRankOrderResolution,
    type RankRecommendationRankOrderSource
} from "../../rankOrder";

const JST_DATE_FORMATTER = new Intl.DateTimeFormat("en-CA", {
    day: "2-digit",
    month: "2-digit",
    timeZone: "Asia/Tokyo",
    year: "numeric"
});

export const ADJUSTMENT_REVIEW_HORIZONS = [3, 7] as const;

export type AdjustmentReviewHorizon = typeof ADJUSTMENT_REVIEW_HORIZONS[number];
export type AdjustmentReviewDirection = "lower" | "raise" | "unknown";
export type AdjustmentReviewIntentState = "aligned" | "opposed" | "unavailable" | "unchanged";
export type AdjustmentReviewNextAction =
    | "monitor"
    | "needs-evidence"
    | "review-adjustment"
    | "review-response";
export interface AdjustmentReviewRoom {
    order: number;
    roomGroupId: string;
    roomGroupName: string | null;
}

export interface AdjustmentReviewEvent {
    actorName: string | null;
    afterRankName: string | null;
    beforeRankName: string | null;
    daysBeforeStay: number;
    direction: AdjustmentReviewDirection;
    directionSource: RankRecommendationRankOrderSource;
    eventKey: string;
    reflectedAt: string;
    reflectedDate: string;
    roomGroupId: string;
    stayDate: string;
}

export type AdjustmentReviewObservation =
    | {
        afterPace: number;
        beforePace: number;
        delta: number;
        state: "ready";
    }
    | {
        reason: "future-window";
        state: "pending";
    }
    | {
        reason: "later-adjustment";
        state: "censored";
    }
    | {
        reason: "exact-point-missing";
        state: "missing";
    }
    | {
        reason: "crosses-stay" | "same-day-multiple";
        state: "excluded";
    };

export interface AdjustmentReviewIntentAssessment {
    followUpDirection: Exclude<AdjustmentReviewDirection, "unknown"> | null;
    nextAction: AdjustmentReviewNextAction;
    state: AdjustmentReviewIntentState;
}

export interface EvaluatedAdjustmentReviewEvent extends AdjustmentReviewEvent {
    intentAssessments: Record<AdjustmentReviewHorizon, AdjustmentReviewIntentAssessment>;
    observations: Record<AdjustmentReviewHorizon, AdjustmentReviewObservation>;
    roomOrder: number;
    roomGroupName: string | null;
}

export function buildAdjustmentReviewEventKey(options: {
    afterRankName: string | null;
    beforeRankName: string | null;
    reflectedAt: string;
    roomGroupId: string;
    stayDate: string;
}): string {
    const timestamp = Date.parse(options.reflectedAt);
    const canonicalTimestamp = Number.isFinite(timestamp)
        ? new Date(timestamp).toISOString()
        : options.reflectedAt;
    return JSON.stringify([
        toCompactDateKey(options.stayDate) ?? options.stayDate,
        options.roomGroupId,
        canonicalTimestamp,
        options.beforeRankName,
        options.afterRankName
    ]);
}

export function parseAdjustmentReviewEvents(
    payload: unknown,
    options: {
        asOfDate: string;
        rankOrder?: RankRecommendationRankOrderResolution | null;
        visibleStayDates: readonly string[];
    }
): AdjustmentReviewEvent[] | null {
    if (!isRecord(payload) || !Array.isArray(payload.suggest_statuses)) {
        return null;
    }
    const asOfDate = toCompactDateKey(options.asOfDate);
    const visibleStayDates = new Set(options.visibleStayDates
        .map(toCompactDateKey)
        .filter((value): value is string => value !== null));
    if (asOfDate === null || visibleStayDates.size === 0) {
        return [];
    }
    const parsed = new Map<string, AdjustmentReviewEvent>();
    for (const value of payload.suggest_statuses) {
        if (!isRecord(value)) {
            continue;
        }
        const stayDate = toCompactDateKey(typeof value.date === "string" ? value.date : "");
        const roomGroupId = typeof value.rm_room_group_id === "string"
            ? value.rm_room_group_id.trim()
            : "";
        const reflectedAt = resolveStatusTimestamp(value);
        const beforeRankName = readRankName(value.before_price_rank_name);
        const afterRankName = readRankName(value.after_price_rank_name);
        if (
            stayDate === null
            || !visibleStayDates.has(stayDate)
            || roomGroupId === ""
            || reflectedAt === null
            || beforeRankName === undefined
            || afterRankName === undefined
            || (beforeRankName === null && afterRankName === null)
        ) {
            continue;
        }
        const reflectedDate = formatJstDate(Date.parse(reflectedAt));
        const daysBeforeStay = reflectedDate === null
            ? null
            : getDaysBetweenDateKeys(stayDate, reflectedDate);
        if (
            reflectedDate === null
            || reflectedDate > asOfDate
            || daysBeforeStay === null
            || daysBeforeStay < 0
            || daysBeforeStay > 360
        ) {
            continue;
        }
        const canonicalReflectedAt = new Date(Date.parse(reflectedAt)).toISOString();
        const eventKey = buildAdjustmentReviewEventKey({
            afterRankName,
            beforeRankName,
            reflectedAt: canonicalReflectedAt,
            roomGroupId,
            stayDate
        });
        const direction = resolveRankRecommendationRankChangeDirection({
            afterRankName,
            beforeRankName,
            rankOrder: options.rankOrder ?? null
        });
        parsed.set(eventKey, {
            actorName: readActorName(value.reflector_name),
            afterRankName,
            beforeRankName,
            daysBeforeStay,
            direction: direction.direction,
            directionSource: direction.source,
            eventKey,
            reflectedAt: canonicalReflectedAt,
            reflectedDate,
            roomGroupId,
            stayDate
        });
    }
    return Array.from(parsed.values()).sort(compareEventNewestFirst);
}

function buildAdjustmentReviewScopeKey(
    event: Pick<AdjustmentReviewEvent, "roomGroupId" | "stayDate">
): string {
    return `${event.stayDate}|${event.roomGroupId}`;
}

export function assessAdjustmentReviewIntent(
    direction: AdjustmentReviewDirection,
    observation: AdjustmentReviewObservation
): AdjustmentReviewIntentAssessment {
    if (observation.state !== "ready" || direction === "unknown") {
        return {
            followUpDirection: null,
            nextAction: "needs-evidence",
            state: "unavailable"
        };
    }
    if (observation.delta === 0) {
        return {
            followUpDirection: direction,
            nextAction: "review-response",
            state: "unchanged"
        };
    }
    const aligned = (direction === "raise" && observation.delta < 0)
        || (direction === "lower" && observation.delta > 0);
    return aligned
        ? {
            followUpDirection: null,
            nextAction: "monitor",
            state: "aligned"
        }
        : {
            followUpDirection: direction,
            nextAction: "review-adjustment",
            state: "opposed"
        };
}

export function evaluateAdjustmentReviewEvents(options: {
    asOfDate: string;
    events: readonly AdjustmentReviewEvent[];
    records: readonly BookingCurveRawSourceRecord[];
    rooms: readonly AdjustmentReviewRoom[];
}): EvaluatedAdjustmentReviewEvent[] {
    const asOfDate = toCompactDateKey(options.asOfDate) ?? "";
    const roomById = new Map(options.rooms.map((room) => [room.roomGroupId, room]));
    const curveByStayRoom = buildCurveIndex(options.records);
    const sameDayCounts = new Map<string, number>();
    const eventsByStayRoom = new Map<string, AdjustmentReviewEvent[]>();
    for (const event of options.events) {
        const sameDayKey = `${buildAdjustmentReviewScopeKey(event)}|${event.reflectedDate}`;
        sameDayCounts.set(sameDayKey, (sameDayCounts.get(sameDayKey) ?? 0) + 1);
        const stayRoomKey = buildAdjustmentReviewScopeKey(event);
        const scoped = eventsByStayRoom.get(stayRoomKey) ?? [];
        scoped.push(event);
        eventsByStayRoom.set(stayRoomKey, scoped);
    }
    return options.events.map((event) => {
        const room = roomById.get(event.roomGroupId);
        const scopedEvents = eventsByStayRoom.get(buildAdjustmentReviewScopeKey(event)) ?? [];
        const curve = curveByStayRoom.get(buildAdjustmentReviewScopeKey(event)) ?? new Map<string, number>();
        const sameDayCount = sameDayCounts.get(
            `${buildAdjustmentReviewScopeKey(event)}|${event.reflectedDate}`
        ) ?? 0;
        const observations = {
            3: evaluateHorizon(event, 3, asOfDate, curve, scopedEvents, sameDayCount),
            7: evaluateHorizon(event, 7, asOfDate, curve, scopedEvents, sameDayCount)
        };
        return {
            ...event,
            intentAssessments: {
                3: assessAdjustmentReviewIntent(event.direction, observations[3]),
                7: assessAdjustmentReviewIntent(event.direction, observations[7])
            },
            observations,
            roomGroupName: room?.roomGroupName ?? null,
            roomOrder: room?.order ?? Number.MAX_SAFE_INTEGER
        };
    }).sort(compareEvaluatedEventDetailOrder);
}

function evaluateHorizon(
    event: AdjustmentReviewEvent,
    horizon: AdjustmentReviewHorizon,
    asOfDate: string,
    curve: ReadonlyMap<string, number>,
    scopedEvents: readonly AdjustmentReviewEvent[],
    sameDayCount: number
): AdjustmentReviewObservation {
    if (sameDayCount > 1) {
        return { reason: "same-day-multiple", state: "excluded" };
    }
    const beforeDate = toCompactDateKey(shiftDate(event.reflectedDate, -horizon) ?? "");
    const afterDate = toCompactDateKey(shiftDate(event.reflectedDate, horizon) ?? "");
    if (beforeDate === null || afterDate === null || afterDate > event.stayDate) {
        return { reason: "crosses-stay", state: "excluded" };
    }
    if (afterDate > asOfDate) {
        return { reason: "future-window", state: "pending" };
    }
    if (scopedEvents.some((candidate) => (
        candidate.eventKey !== event.eventKey
        && candidate.reflectedAt > event.reflectedAt
        && candidate.reflectedDate <= afterDate
    ))) {
        return { reason: "later-adjustment", state: "censored" };
    }
    const beforeStart = curve.get(beforeDate);
    const atAdjustment = curve.get(event.reflectedDate);
    const afterEnd = curve.get(afterDate);
    if (beforeStart === undefined || atAdjustment === undefined || afterEnd === undefined) {
        return { reason: "exact-point-missing", state: "missing" };
    }
    const beforePace = atAdjustment - beforeStart;
    const afterPace = afterEnd - atAdjustment;
    return {
        afterPace,
        beforePace,
        delta: afterPace - beforePace,
        state: "ready"
    };
}

function buildCurveIndex(
    records: readonly BookingCurveRawSourceRecord[]
): Map<string, Map<string, number>> {
    const result = new Map<string, Map<string, number>>();
    for (const record of records) {
        if (record.scope !== "roomGroup" || record.roomGroupId === null) {
            continue;
        }
        const key = `${record.stayDate}|${record.roomGroupId}`;
        const points = result.get(key) ?? new Map<string, number>();
        for (const point of record.response.booking_curve ?? []) {
            const observedDate = toCompactDateKey(point.date);
            const rooms = readTransientRooms(point);
            if (observedDate !== null && rooms !== null && !points.has(observedDate)) {
                points.set(observedDate, rooms);
            }
        }
        result.set(key, points);
    }
    return result;
}

function readTransientRooms(point: BookingCurveApiPoint): number | null {
    const rooms = point.transient?.this_year_room_sum;
    return typeof rooms === "number" && Number.isFinite(rooms) ? rooms : null;
}

function compareEventNewestFirst(
    left: Pick<AdjustmentReviewEvent, "eventKey" | "reflectedAt" | "roomGroupId" | "stayDate">,
    right: Pick<AdjustmentReviewEvent, "eventKey" | "reflectedAt" | "roomGroupId" | "stayDate">
): number {
    return right.reflectedAt.localeCompare(left.reflectedAt)
        || left.stayDate.localeCompare(right.stayDate)
        || left.roomGroupId.localeCompare(right.roomGroupId)
        || left.eventKey.localeCompare(right.eventKey);
}

function compareEvaluatedEventDetailOrder(
    left: EvaluatedAdjustmentReviewEvent,
    right: EvaluatedAdjustmentReviewEvent
): number {
    return left.roomOrder - right.roomOrder
        || (left.roomGroupName ?? "").localeCompare(right.roomGroupName ?? "", "ja")
        || compareEventNewestFirst(left, right);
}

function resolveStatusTimestamp(value: Record<string, unknown>): string | null {
    for (const key of ["accepted_at", "completed_at", "suggest_calc_datetime"] as const) {
        const candidate = value[key];
        if (candidate === null || candidate === undefined || candidate === "") {
            continue;
        }
        if (typeof candidate !== "string" || !Number.isFinite(Date.parse(candidate))) {
            return null;
        }
        return candidate;
    }
    return null;
}

function readRankName(value: unknown): string | null | undefined {
    if (value === null || value === undefined || value === "") {
        return null;
    }
    if (typeof value !== "string") {
        return undefined;
    }
    return value.trim() === "" ? null : value.trim();
}

function readActorName(value: unknown): string | null {
    return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

function formatJstDate(timestamp: number): string | null {
    if (!Number.isFinite(timestamp)) {
        return null;
    }
    const parts = JST_DATE_FORMATTER.formatToParts(new Date(timestamp));
    const year = parts.find((part) => part.type === "year")?.value;
    const month = parts.find((part) => part.type === "month")?.value;
    const day = parts.find((part) => part.type === "day")?.value;
    return year === undefined || month === undefined || day === undefined
        ? null
        : `${year}${month}${day}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
