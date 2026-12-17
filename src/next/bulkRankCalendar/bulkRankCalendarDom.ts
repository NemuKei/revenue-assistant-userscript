import { getUtcWeekday, toCompactDateKey } from "../../curveCore";

export const BULK_RANK_CALENDAR_NATIVE_ID = "sales-settings-calendar";
const CALENDAR_PANE_SELECTOR = '[data-testid="sales-settings-calendar-pane"]';
const MONTH_SELECTOR = '[data-testid="price-ranks-bulk-update-modal-year-month-select-wrapper"]'
    + ' [data-testid="form-dropdown-button"]';
const ROOM_GROUPS_SELECTOR = '[data-testid="rm-room-group-radios-pane"]';
const WEEKDAY_LABELS = ["日", "月", "火", "水", "木", "金", "土"];

export interface BulkRankCalendarDomCell {
    anchor: HTMLAnchorElement;
    stayDate: string;
}

export interface BulkRankCalendarDomSnapshot {
    calendar: HTMLElement;
    cells: readonly BulkRankCalendarDomCell[];
    pane: HTMLElement;
    roomGroupId: string;
}

/**
 * The standard dialog exposes only day numbers, so every date is derived from the selected month
 * and accepted only when the whole month and its weekday columns agree.
 */
export function collectBulkRankCalendarDom(
    documentHost: Document
): BulkRankCalendarDomSnapshot | null {
    const calendar = documentHost.getElementById(BULK_RANK_CALENDAR_NATIVE_ID);
    const pane = calendar?.closest<HTMLElement>(CALENDAR_PANE_SELECTOR) ?? null;
    if (calendar === null || pane === null) {
        return null;
    }
    const roomGroupId = documentHost.querySelector<HTMLInputElement>(
        `${ROOM_GROUPS_SELECTOR} input[type="radio"]:checked`
    )?.value.trim() ?? "";
    const month = parseBulkRankCalendarMonth(
        documentHost.querySelector(MONTH_SELECTOR)?.textContent ?? ""
    );
    if (roomGroupId === "" || month === null) {
        return null;
    }
    const children = Array.from(calendar.children);
    const hasExpectedWeekdays = WEEKDAY_LABELS.every((label, index) => (
        children[index]?.textContent?.trim() === label
    ));
    if (!hasExpectedWeekdays) {
        return null;
    }
    const cells: BulkRankCalendarDomCell[] = [];
    for (const [index, child] of children.entries()) {
        const day = child.querySelector('[data-testid="day"]');
        const anchor = day?.closest("a") ?? null;
        if (day === null || anchor === null) {
            continue;
        }
        const expectedDay = cells.length + 1;
        const stayDate = toCompactDateKey(`${month}${String(expectedDay).padStart(2, "0")}`);
        if (
            stayDate === null
            || day.textContent?.trim() !== String(expectedDay)
            || getUtcWeekday(stayDate) !== index % 7
        ) {
            return null;
        }
        cells.push({ anchor, stayDate });
    }
    return cells.length === getDaysInMonth(month) ? { calendar, cells, pane, roomGroupId } : null;
}

export function parseBulkRankCalendarMonth(value: string): string | null {
    const match = /^\s*(\d{4})年\s*(\d{1,2})月\s*$/u.exec(value);
    const month = Number(match?.[2]);
    return match === null || month < 1 || month > 12
        ? null
        : `${match[1]}${String(month).padStart(2, "0")}`;
}

function getDaysInMonth(month: string): number {
    return new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(4, 6)), 0)).getUTCDate();
}
