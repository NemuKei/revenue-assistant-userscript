import { shiftDate, type CurveSegment } from "../../curveCore";
import type {
    AdjustmentReviewDirection,
    AdjustmentReviewIntentAssessment,
    AdjustmentReviewObservation
} from "../adjustmentReview/adjustmentReviewModel";
import { MISSING_VALUE } from "../ui/designTokens";
import { formatRooms, formatSigned, setCell, type CellContent } from "../ui/tableCell";
import type {
    BookingCurveReferenceSeriesPoint,
    BookingCurveReferenceViewModel,
    BookingCurveReferenceVisibility
} from "./bookingCurveReferenceModel";

export const PACE_LABEL = "前後7日の予約";
export const PACE_HELP = "調整の前の7日間と、後の7日間に増えた個人予約の室数です。";

export interface AdjustmentPace {
    direction: AdjustmentReviewDirection;
    intentAssessment: AdjustmentReviewIntentAssessment;
    observation: AdjustmentReviewObservation | null;
    /** The first date on which the seven days after the change are complete. */
    settledDate: string | null;
}

/** The rank changes of the room type, followed by the rooms of every drawn day. */
export function createBookingCurveTables(
    documentHost: Document,
    curve: BookingCurveReferenceViewModel,
    segment: CurveSegment,
    visibility: BookingCurveReferenceVisibility
): HTMLTableElement[] {
    const panel = curve.panels.find((item) => item.segment === segment);
    if (panel === undefined) {
        return [];
    }
    const series = [
        panel.current,
        ...(visibility.recent ? [panel.recent] : []),
        ...(visibility.seasonal ? [panel.seasonal] : [])
    ];
    const adjustments = curve.adjustmentReviewEvents.map((event): readonly CellContent[] => [
        { text: formatMonthDay(event.reflectedDate) },
        { text: formatDay(event.daysBeforeStay) },
        { text: formatRankChange(event) },
        describePace({
            direction: event.direction,
            intentAssessment: event.intentAssessments[7],
            observation: event.observations[7],
            settledDate: shiftDate(event.reflectedDate, 7)
        })
    ]);
    return [
        ...(adjustments.length === 0
            ? []
            : [createTable(documentHost, ["調整日", "宿泊の何日前", "ランク", PACE_LABEL], adjustments)]),
        createTable(
            documentHost,
            ["宿泊の何日前", ...series.map((item) => item.label)],
            panel.current.points.map((point, index): readonly CellContent[] => [
                { text: formatDay(point.tick) },
                ...series.map((item) => ({ text: formatPoint(item.points[index]) }))
            ])
        )
    ];
}

/** States the two counts. Only a result against the direction of the change is marked. */
export function describePace({ direction, intentAssessment, observation, settledDate }: AdjustmentPace): CellContent {
    if (observation === null) {
        return { text: MISSING_VALUE, tip: "予約の室数を取得できていません。" };
    }
    switch (observation.state) {
        case "ready": {
            const text = `${formatSigned(observation.beforePace)} → ${formatSigned(observation.afterPace)}`;
            if (intentAssessment.state !== "opposed") {
                return { text };
            }
            return {
                notable: true,
                text,
                tip: direction === "raise"
                    ? "ランクを上げた後のほうが、個人予約が多く増えています。"
                    : "ランクを下げた後のほうが、個人予約の増え方が小さくなっています。"
            };
        }
        case "pending":
            return {
                text: MISSING_VALUE,
                tip: `調整から7日たつ${settledDate === null ? "と" : `${formatMonthDay(settledDate)}に`}出ます。`
            };
        case "censored":
            return { text: MISSING_VALUE, tip: "調整から7日たつ前に、次の調整があります。" };
        case "missing":
            return { text: MISSING_VALUE, tip: "調整の前後の室数が足りません。" };
        case "excluded":
            return {
                text: MISSING_VALUE,
                tip: observation.reason === "same-day-multiple"
                    ? "同じ日に2回以上調整しています。"
                    : "調整から宿泊日まで7日ありません。"
            };
    }
}

export function formatRankChange(change: {
    afterRankName: string | null;
    beforeRankName: string | null;
    direction: AdjustmentReviewDirection;
}): string {
    const names = change.beforeRankName !== null && change.afterRankName !== null
        ? `${change.beforeRankName}→${change.afterRankName}`
        : change.afterRankName ?? change.beforeRankName ?? MISSING_VALUE;
    return change.direction === "unknown" ? names : `${names} ${change.direction === "raise" ? "上げ" : "下げ"}`;
}

export function formatMonthDay(value: string): string {
    const compact = value.replaceAll("-", "");
    return /^\d{8}$/u.test(compact)
        ? `${Number(compact.slice(4, 6))}/${Number(compact.slice(6, 8))}`
        : value;
}

function formatDay(day: BookingCurveReferenceSeriesPoint["tick"]): string {
    return day === "ACT" ? "着地" : day === 0 ? "当日" : `${day}日前`;
}

function formatPoint(point: BookingCurveReferenceSeriesPoint | undefined): string {
    return point === undefined || point.value === null
        ? MISSING_VALUE
        : `${formatRooms(point.value)}${point.interpolated ? "（補間）" : ""}`;
}

function createTable(
    documentHost: Document,
    columns: readonly string[],
    rows: readonly (readonly CellContent[])[]
): HTMLTableElement {
    const table = documentHost.createElement("table");
    const headerRow = documentHost.createElement("tr");
    for (const column of columns) {
        const cell = documentHost.createElement("th");
        cell.scope = "col";
        cell.textContent = column;
        headerRow.append(cell);
    }
    const head = documentHost.createElement("thead");
    head.append(headerRow);
    const body = documentHost.createElement("tbody");
    for (const contents of rows) {
        const row = documentHost.createElement("tr");
        for (const [index, content] of contents.entries()) {
            const cell = documentHost.createElement(index === 0 ? "th" : "td");
            if (index === 0) {
                (cell as HTMLTableCellElement).scope = "row";
            }
            setCell(cell, content);
            row.append(cell);
        }
        body.append(row);
    }
    table.append(head, body);
    return table;
}
