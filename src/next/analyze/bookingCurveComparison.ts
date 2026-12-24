import { getDaysBetweenDateKeys, normalizeDateKey, type CurveSegment } from "../../curveCore";
import type {
    BookingCurveReferenceSeriesPoint,
    BookingCurveReferenceViewModel
} from "./bookingCurveReferenceModel";

export type BookingCurveReferenceId = "recent" | "seasonal";

export interface BookingCurveReferenceComparison {
    /** Rooms on hand minus the usual number of rooms on the same day before the stay date. */
    gap: number | null;
    /** Rooms the usual line still gains from today until the final number. */
    toCome: number | null;
}

export interface BookingCurveComparison {
    current: number | null;
    /** Negative once the stay date has passed. */
    leadDays: number | null;
    recent: BookingCurveReferenceComparison;
    /** Below zero when more rooms are sold than the room type has. */
    remainingRooms: number | null;
    seasonal: BookingCurveReferenceComparison;
}

/** Reads both usual lines at today's position on the drawn line, not at the nearest labelled day. */
export function resolveBookingCurveComparison(
    curve: BookingCurveReferenceViewModel,
    segment: CurveSegment
): BookingCurveComparison {
    const current = curve.currentSummary[segment].currentValue;
    const leadDays = resolveLeadDays(curve);
    const panel = curve.panels.find((item) => item.segment === segment);
    const compare = (id: BookingCurveReferenceId): BookingCurveReferenceComparison => {
        const points = panel?.[id].points ?? [];
        const usual = leadDays === null ? null : readLineValueAtLeadDays(points, leadDays);
        const landing = points.find((point) => point.tick === "ACT")?.value ?? null;
        return {
            gap: current === null || usual === null ? null : current - usual,
            toCome: leadDays === null || leadDays <= 0 || usual === null || landing === null ? null : landing - usual
        };
    };
    const soldRooms = curve.currentSummary.all.currentValue;
    return {
        current,
        leadDays,
        recent: compare("recent"),
        remainingRooms: curve.capacityRooms === null || soldRooms === null ? null : curve.capacityRooms - soldRooms,
        seasonal: compare("seasonal")
    };
}

export function resolveLeadDays(curve: Pick<BookingCurveReferenceViewModel, "asOfDate" | "stayDate">): number | null {
    const stayDate = normalizeDateKey(curve.stayDate);
    const asOfDate = normalizeDateKey(curve.asOfDate);
    return stayDate === null || asOfDate === null ? null : getDaysBetweenDateKeys(stayDate, asOfDate);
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
