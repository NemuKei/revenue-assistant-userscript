import { describeAmountChange, formatAmount } from "../ui/amount";
import { createChoiceButtons, getChoiceButtonStyles, type ChoiceButtons } from "../ui/choiceButtons";
import { MISSING_VALUE, NEXT_UI } from "../ui/designTokens";
import { getTableCellStyles, setCell, type CellContent } from "../ui/tableCell";
import {
    attachTextTooltip,
    explainCutNames,
    getTextTooltipStyles,
    TEXT_TOOLTIP_DELAY_ATTRIBUTE
} from "../ui/textTooltip";
import { formatMonthDay } from "./bookingCurveTables";
import {
    findBaseDay,
    OWN_FACILITY_ID,
    PRICE_GUEST_COUNTS,
    sortByLatestPrice,
    type PriceComparison,
    type PriceDay,
    type PriceFacility
} from "./priceComparison";
import {
    createPriceChart,
    createPriceLineSample,
    getPriceChartStyles,
    type PriceChart
} from "./priceComparisonChart";
import { describeSource, listFilterChoices } from "./priceComparisonView";
import { createRoomChangesLine, getRoomChangesStyles, ROOM_CHANGES_HEIGHT, type RoomChanges } from "./roomChanges";
import type { RoomPriceCondition } from "./roomPriceConditions";

export const ROOM_PRICE_ROOT_ATTRIBUTE = "data-ra-next-room-prices";
export const ROOM_PRICE_CONDITION_ATTRIBUTE = "data-ra-next-room-price-condition";
export const ROOM_PRICE_GUEST_ATTRIBUTE = "data-ra-next-room-price-guest";
export const ROOM_PRICE_MEAL_ATTRIBUTE = "data-ra-next-room-price-meal";
export const ROOM_PRICE_TYPE_ATTRIBUTE = "data-ra-next-room-price-type";
export const ROOM_PRICE_PANEL_SELECTOR = '[data-part="panel"]';
const FACILITY_ATTRIBUTE = "data-ra-next-room-price-facility";
const STYLE_ATTRIBUTE = "data-ra-next-room-price-style";

/** With less free space beside the standard card nothing is shown. */
const MINIMUM_WIDTH = 440;
const MINIMUM_TABLE_WIDTH = 480;
/** Shows hotel names of up to 22 letters in full. */
const MAXIMUM_TABLE_WIDTH = 560;
const COLUMN_GAP = 24;
const MINIMUM_CHART_WIDTH = 320;
const NUMBER_WIDTH = 72;
const HEAD_HEIGHT = 28;
const LINE_GAP = 2;
/** Where the competitors begin. The line of the changes stands in the height of the standard heading. */
const COMPETITORS_TOP = ROOM_CHANGES_HEIGHT + LINE_GAP;
const TABLE_HEAD_HEIGHT = 20;
const ROW_HEIGHT = 24;
/** More would reach the heading of the next standard card. */
const MAXIMUM_ROWS = 6;
const BODY_HEIGHT = TABLE_HEAD_HEIGHT + MAXIMUM_ROWS * ROW_HEIGHT;
const ALL = "";

export interface RoomPriceState {
    /** Null until something was read. */
    comparison: PriceComparison | null;
    /** Null when nobody has said yet what the room is compared with. */
    condition: RoomPriceCondition | null;
    /** Without competitors only the changes of the bookings are shown. */
    hasCompetitors: boolean;
    /** Free space in the line of the standard heading, which can hold a text at its right end. */
    headWidth: number;
    /** False until it is known whether the user has chosen another condition. */
    isConditionKnown: boolean;
    isOpen: boolean;
    /** From the left edge of the standard card. */
    left: number;
    mealTypes: readonly string[];
    /** Stands in for the prices. */
    message: string | null;
    /** As in 9:05. The prices are from this time today, and newer ones could not be fetched. */
    outdatedAt: string | null;
    /** The prices of today are still on their way, so older ones must not look like them. */
    pending: boolean;
    /** The hotel that was chosen in the price tabs. */
    pickedId: string | null;
    roomTypes: readonly string[];
    /** Rows to reserve before the hotels are known. */
    rowCount: number;
    /** As in 2026-08-12. */
    today: string;
    /** Free space beside the standard card. */
    width: number;
}

export interface RoomPriceBox {
    readonly root: HTMLElement;
    focusCondition(): void;
    render(state: RoomPriceState): void;
    /** The changes come from the list above the cards, at other times than the prices. */
    renderChanges(changes: RoomChanges | null): void;
}

/**
 * What a rank is decided with, next to its control: how the bookings of the room have changed, and the prices of the
 * competitors. The root has no height of its own, so nothing in the standard card moves.
 */
export function createRoomPriceBox(documentHost: Document, roomLabel: string): RoomPriceBox {
    const part = <K extends keyof HTMLElementTagNameMap>(
        tagName: K,
        name: string,
        ...children: (Node | string)[]
    ): HTMLElementTagNameMap[K] => {
        const element = documentHost.createElement(tagName);
        element.setAttribute("data-part", name);
        element.append(...children);
        return element;
    };
    const conditionText = part("span", "condition-text");
    const condition = part("button", "condition", conditionText, createArrow(documentHost));
    condition.type = "button";
    condition.setAttribute(ROOM_PRICE_CONDITION_ATTRIBUTE, "");
    const types = createChoiceButtons(documentHost, ROOM_PRICE_TYPE_ATTRIBUTE, "部屋タイプ");
    const guests = createChoiceButtons(documentHost, ROOM_PRICE_GUEST_ATTRIBUTE, "人数");
    const meals = createChoiceButtons(documentHost, ROOM_PRICE_MEAL_ATTRIBUTE, "食事");
    const line = (name: string, { element }: ChoiceButtons): HTMLElement => {
        const label = part("span", "line-name", name);
        // The group of buttons already carries the name.
        label.setAttribute("aria-hidden", "true");
        return part("div", "line", label, element);
    };
    const panel = part(
        "div",
        "panel",
        line("部屋タイプ", types),
        line("人数", guests),
        line("食事", meals),
        part("p", "hint", "選んだ条件を、この部屋タイプの条件として覚えます。")
    );
    panel.setAttribute("role", "group");
    panel.setAttribute("aria-label", `${roomLabel}の条件`);
    const body = part("div", "body");
    const head = part("div", "head", part("strong", "title", "競合の最安値"), condition);
    const competitors = part("div", "competitors", head, body, panel);
    competitors.setAttribute("role", "group");
    competitors.setAttribute("aria-label", `${roomLabel}の競合の最安値`);
    const changesLine = createRoomChangesLine(documentHost, roomLabel);
    const block = part("div", "block", changesLine.element, competitors);
    attachTextTooltip(block);
    explainCutNames(body, '[data-part="name"]', '[data-part="name-text"]');
    const root = documentHost.createElement("div");
    root.setAttribute(ROOM_PRICE_ROOT_ATTRIBUTE, "");
    root.append(block);

    let chart: PriceChart | null = null;
    let drawn: readonly unknown[] = [];
    let pickedId: string | null = null;
    let shownChanges: RoomChanges | null = null;
    let changesWidth = 0;
    const highlight = (event: Event | null): void => {
        const hoveredId = event?.target instanceof Element
            ? event.target.closest(`[${FACILITY_ATTRIBUTE}]`)?.getAttribute(FACILITY_ATTRIBUTE) ?? null
            : null;
        const highlightedId = hoveredId ?? pickedId;
        for (const row of body.querySelectorAll(`[${FACILITY_ATTRIBUTE}]`)) {
            row.toggleAttribute("data-highlighted", row.getAttribute(FACILITY_ATTRIBUTE) === highlightedId);
        }
        chart?.highlight(highlightedId);
    };
    body.addEventListener("pointerover", highlight);
    body.addEventListener("pointerleave", () => {
        highlight(null);
    });

    return {
        root,
        focusCondition() {
            condition.focus({ preventScroll: true });
        },
        render(state) {
            block.hidden = state.width < MINIMUM_WIDTH;
            block.style.left = `${state.left}px`;
            block.style.width = `${state.width}px`;
            changesWidth = state.headWidth;
            changesLine.render(shownChanges, changesWidth);
            competitors.hidden = !state.hasCompetitors;
            condition.style.visibility = state.isConditionKnown ? "" : "hidden";
            condition.setAttribute("aria-expanded", String(state.isOpen));
            setText(conditionText, state.condition === null ? "条件を選ぶ" : describeCondition(state.condition));
            panel.hidden = !state.isOpen;
            if (state.isOpen) {
                const chosen = state.condition;
                types.show(
                    listFilterChoices(state.roomTypes, chosen?.roomType ?? null),
                    chosen === null ? "none" : chosen.roomType ?? ALL
                );
                guests.show(
                    PRICE_GUEST_COUNTS.map((count) => ({ label: `${count}名`, value: String(count) })),
                    String(chosen?.guestCount)
                );
                meals.show(
                    listFilterChoices(state.mealTypes, chosen?.mealType ?? null),
                    chosen === null ? "none" : chosen.mealType ?? ALL
                );
            }

            pickedId = state.pickedId;
            const inputs = [
                state.comparison, JSON.stringify(state.condition), state.isConditionKnown, state.message,
                state.outdatedAt, state.pending, state.rowCount, state.today, state.width
            ];
            if (inputs.some((input, index) => input !== drawn[index])) {
                drawn = inputs;
                const hadFocus = body.contains(documentHost.activeElement);
                chart = drawBody(body, state);
                if (hadFocus) {
                    body.querySelector<HTMLElement>("[tabindex]")?.focus({ preventScroll: true });
                }
            }
            highlight(null);
        },
        renderChanges(changes) {
            shownChanges = changes;
            changesLine.render(changes, changesWidth);
        }
    };
}

export function ensureRoomPriceStyles(documentHost: Document): void {
    if (documentHost.querySelector(`[${STYLE_ATTRIBUTE}]`) !== null) {
        return;
    }
    const style = documentHost.createElement("style");
    style.setAttribute(STYLE_ATTRIBUTE, "");
    style.textContent = getRoomPriceStyles(`[${ROOM_PRICE_ROOT_ATTRIBUTE}]`);
    documentHost.head.append(style);
}

export function removeRoomPriceArtifacts(documentHost: Document): void {
    for (const element of documentHost.querySelectorAll(`[${ROOM_PRICE_ROOT_ATTRIBUTE}], [${STYLE_ATTRIBUTE}]`)) {
        element.remove();
    }
}

/** True when at least one hotel has a price for the condition on the newest day. */
export function hasRoomPrice(comparison: PriceComparison | null, { guestCount }: RoomPriceCondition): boolean {
    const latest = comparison?.days.at(-1);
    return comparison !== null && latest !== undefined && comparison.facilities.some((facility) => (
        comparison.read(guestCount, facility.id, latest) !== null
    ));
}

function describeCondition({ guestCount, mealType, roomType }: RoomPriceCondition): string {
    return `${roomType ?? "すべての部屋タイプ"}・${guestCount}名・${mealType ?? "すべての食事"}`;
}

function drawBody(body: HTMLElement, state: RoomPriceState): PriceChart | null {
    const documentHost = body.ownerDocument;
    const { comparison, condition, message, today, width } = state;
    if (message !== null) {
        const text = documentHost.createElement("p");
        text.setAttribute("data-part", "message");
        text.textContent = message;
        body.replaceChildren(text);
        return null;
    }
    if (condition === null) {
        body.replaceChildren();
        return null;
    }
    const hasChart = width >= MINIMUM_TABLE_WIDTH + COLUMN_GAP + MINIMUM_CHART_WIDTH;
    const tableWidth = Math.min(MAXIMUM_TABLE_WIDTH, hasChart ? width - COLUMN_GAP - MINIMUM_CHART_WIDTH : width);
    const table = createTable(documentHost, state, condition, tableWidth);
    const pricedDays = comparison?.days.filter((day) => comparison.facilities.some((facility) => (
        comparison.read(condition.guestCount, facility.id, day) !== null
    ))) ?? [];
    if (!hasChart || comparison === null || pricedDays.length < 2) {
        body.replaceChildren(table);
        return null;
    }
    const chart = createPriceChart(documentHost, {
        axis: "date",
        comparison,
        guestCount: condition.guestCount,
        height: BODY_HEIGHT,
        today,
        width: width - tableWidth - COLUMN_GAP
    });
    body.replaceChildren(table, chart.element);
    return chart;
}

function createTable(
    documentHost: Document,
    { comparison, outdatedAt, pending, rowCount, today }: RoomPriceState,
    condition: RoomPriceCondition,
    width: number
): HTMLTableElement {
    const latest = comparison?.days.at(-1) ?? null;
    const baseDay = comparison === null || pending ? null : findBaseDay(comparison.days, 7);
    const sorted = comparison === null ? null : sortByLatestPrice(comparison, condition.guestCount);
    const { first, rows } = pickRows(sorted, comparison, condition, rowCount);
    const range = sorted === null || pending || sorted.length <= MAXIMUM_ROWS
        ? ""
        : `（${sorted.length}施設中${first + 1}〜${first + rows.length}番目）`;
    const asOf = outdatedAt
        ?? (pending || latest === null || latest.date === today ? null : formatMonthDay(latest.date));
    const order = asOf === null ? "安い順" : `${asOf}の${range === "" ? "価格が" : ""}安い順`;

    const table = documentHost.createElement("table");
    table.setAttribute("data-part", "prices");
    table.style.width = `${width}px`;
    const headRow = documentHost.createElement("tr");
    const names = [
        `${order}${range}`,
        "税込価格",
        "自社との差",
        // The column keeps its place while its day is not known yet.
        ...(pending ? [""] : baseDay === null ? [] : [`${formatMonthDay(baseDay.date)}から`])
    ];
    headRow.append(...names.map((name) => {
        const cell = documentHost.createElement("th");
        cell.scope = "col";
        cell.textContent = name;
        return cell;
    }));
    const head = documentHost.createElement("thead");
    head.append(headRow);
    const bodyPart = documentHost.createElement("tbody");
    bodyPart.append(...rows.map((facility) => {
        const cells = facility === null || comparison === null || pending
            ? Array.from({ length: names.length - 1 }, (): CellContent => ({ pending: true, text: "" }))
            : describeRow(comparison, condition, facility, latest, baseDay);
        return createRow(documentHost, facility, cells);
    }));
    table.append(head, bodyPart);
    return table;
}

/** The own hotel is always among the rows, with the ones that are next to it in price. */
function pickRows(
    sorted: readonly PriceFacility[] | null,
    comparison: PriceComparison | null,
    { guestCount }: RoomPriceCondition,
    rowCount: number
): { first: number; rows: readonly (PriceFacility | null)[] } {
    if (sorted === null || comparison === null) {
        return { first: 0, rows: Array.from({ length: Math.min(rowCount, MAXIMUM_ROWS) }, () => null) };
    }
    if (sorted.length <= MAXIMUM_ROWS) {
        return { first: 0, rows: sorted };
    }
    const own = sorted.findIndex(({ id }) => id === OWN_FACILITY_ID);
    const ownFacility = sorted[own];
    const latest = comparison.days.at(-1);
    const hasOwnPrice = latest !== undefined && comparison.read(guestCount, OWN_FACILITY_ID, latest) !== null;
    if (!hasOwnPrice && ownFacility !== undefined) {
        const others = sorted.filter((facility) => facility !== ownFacility);
        return { first: 0, rows: [...others.slice(0, MAXIMUM_ROWS - 1), ownFacility] };
    }
    const first = Math.max(0, Math.min(own - 2, sorted.length - MAXIMUM_ROWS));
    return { first, rows: sorted.slice(first, first + MAXIMUM_ROWS) };
}

function describeRow(
    comparison: PriceComparison,
    condition: RoomPriceCondition,
    facility: PriceFacility,
    latest: PriceDay | null,
    baseDay: PriceDay | null
): CellContent[] {
    const readPrice = (facilityId: string, day: PriceDay | null): number | null => (
        day === null ? null : comparison.read(condition.guestCount, facilityId, day)?.price ?? null
    );
    const entry = latest === null ? null : comparison.read(condition.guestCount, facility.id, latest);
    const blank: CellContent = { text: "" };
    if (entry === null) {
        return [{ text: MISSING_VALUE }, blank, ...(baseDay === null ? [] : [blank])];
    }
    const source = describeSource(entry, condition);
    const own = readPrice(OWN_FACILITY_ID, latest);
    const before = readPrice(facility.id, baseDay);
    const day = baseDay === null ? "" : formatMonthDay(baseDay.date);
    return [
        { text: formatAmount(entry.price), ...(source === "" ? {} : { tip: source }) },
        facility.id === OWN_FACILITY_ID || own === entry.price
            ? blank
            : own === null ? { text: MISSING_VALUE } : describeAmountChange(entry.price - own),
        ...(baseDay === null ? [] : [before === null
            ? { text: MISSING_VALUE, tip: `${day}の価格はありません` }
            : before === entry.price
                ? blank
                : { ...describeAmountChange(entry.price - before), tip: `${day}は${formatAmount(before)}円` }])
    ];
}

function createRow(
    documentHost: Document,
    facility: PriceFacility | null,
    cells: readonly CellContent[]
): HTMLTableRowElement {
    const row = documentHost.createElement("tr");
    const name = documentHost.createElement("span");
    name.setAttribute("data-part", "name");
    name.setAttribute(TEXT_TOOLTIP_DELAY_ATTRIBUTE, "");
    const text = documentHost.createElement("span");
    text.setAttribute("data-part", facility === null ? "placeholder" : "name-text");
    text.textContent = facility?.name ?? "";
    name.append(createPriceLineSample(documentHost), text);
    const nameCell = documentHost.createElement("th");
    nameCell.scope = "row";
    nameCell.append(name);
    row.append(nameCell, ...cells.map((content) => {
        const cell = documentHost.createElement("td");
        setCell(cell, content);
        return cell;
    }));
    if (facility !== null) {
        row.setAttribute(FACILITY_ATTRIBUTE, facility.id);
        row.toggleAttribute("data-own", facility.id === OWN_FACILITY_ID);
    }
    return row;
}

function createArrow(documentHost: Document): SVGSVGElement {
    const namespace = "http://www.w3.org/2000/svg";
    const svg = documentHost.createElementNS(namespace, "svg");
    for (const [name, value] of Object.entries({ "aria-hidden": "true", height: "6", viewBox: "0 0 10 6", width: "10" })) {
        svg.setAttribute(name, value);
    }
    const path = documentHost.createElementNS(namespace, "path");
    path.setAttribute("d", "M1 1l4 4 4-4");
    svg.append(path);
    return svg;
}

function setText(element: HTMLElement, text: string): void {
    if (element.textContent !== text) {
        element.textContent = text;
    }
}

function getRoomPriceStyles(root: string): string {
    const part = (name: string): string => `${root} [data-part="${name}"]`;
    return `
${root} { position: relative; height: 0; }
${root}, ${root} * { box-sizing: border-box; }
${root} [hidden] { display: none !important; }
${root} :is(p, strong) { margin: 0; font: inherit; }
${root} button {
    margin: 0; padding: 0; border: 0; background: transparent; color: inherit;
    font: inherit; letter-spacing: inherit; cursor: pointer;
}
${root} button:focus-visible { position: relative; z-index: 1; outline: 2px solid ${NEXT_UI.accent}; outline-offset: 1px; }
/* The line of the standard heading is as wide as the card and would take every press, so the block lies above it. */
${part("block")} {
    position: absolute; top: 0; z-index: 1; height: ${COMPETITORS_TOP + HEAD_HEIGHT + LINE_GAP + BODY_HEIGHT}px; color: ${NEXT_UI.ink};
    font-family: inherit; font-size: 14px; line-height: 20px; text-align: left; pointer-events: none;
}
${part("block")}:has([aria-expanded="true"]) { z-index: 2; }
/* The empty part lets the pointer through to the right end of the standard heading. */
${part("block")} > * { pointer-events: auto; }
${part("competitors")} { position: relative; margin-top: ${LINE_GAP}px; }
${part("head")} { display: flex; align-items: center; gap: 12px; height: ${HEAD_HEIGHT}px; margin-bottom: ${LINE_GAP}px; white-space: nowrap; }
${part("title")} { flex: none; font-weight: 600 !important; line-height: ${HEAD_HEIGHT}px; }
${part("condition")}:focus-visible { outline-offset: -2px; }
${part("condition-text")} { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
${part("condition")} {
    display: inline-flex; align-items: center; gap: 8px; min-width: 0; height: ${HEAD_HEIGHT}px; padding: 0 10px !important;
    border: 1px solid ${NEXT_UI.line} !important; border-radius: ${NEXT_UI.radius}px; background: #fff !important;
}
${part("condition")}[aria-expanded="true"] {
    border-color: ${NEXT_UI.accent} !important; background: ${NEXT_UI.selected} !important; color: ${NEXT_UI.accentText} !important;
}
${part("condition")} path { fill: none; stroke: currentColor; stroke-width: 1.5; }
${part("body")} { display: flex; gap: ${COLUMN_GAP}px; height: ${BODY_HEIGHT}px; }
${part("message")} { padding-top: 4px; color: ${NEXT_UI.sub}; }
${part("prices")} { flex: none; margin: 0; border-collapse: separate; border-spacing: 0; table-layout: fixed; }
${part("prices")} :is(th, td) {
    width: ${NUMBER_WIDTH}px; height: ${ROW_HEIGHT}px; padding: 0 8px 0 0; border: 0; border-bottom: 1px solid ${NEXT_UI.lineSoft};
    background: transparent; font-size: 14px; font-weight: 400; line-height: 20px; text-align: right;
    vertical-align: middle; white-space: nowrap; font-variant-numeric: tabular-nums;
}
${part("prices")} :is(th, td):not([data-tone]) { color: inherit; }
${part("prices")} thead th:not([data-tone]) { height: ${TABLE_HEAD_HEIGHT}px; border-bottom-color: ${NEXT_UI.line}; color: ${NEXT_UI.sub}; font-size: 12px; }
${part("prices")} tr > :first-child { width: auto; overflow: hidden; text-align: left; text-overflow: ellipsis; }
${part("prices")} td:nth-child(n + 3) { font-size: 12px; }
${part("prices")} tr[data-highlighted] > * { background: #F5F7F9; }
${part("name")} { display: flex; align-items: center; gap: 8px; min-width: 0; }
${part("name-text")} { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
${part("name")} > svg { flex: none; color: #8A97A4; stroke-width: 1.5; }
${root} tr[data-highlighted] [data-part="name"] > svg { color: #3D4853; stroke-width: 2.5; }
${root} tr[data-own] [data-part="name"] > svg { color: ${NEXT_UI.accent}; stroke-width: 3; }
${root} tr[data-own] :is([data-part="name-text"], td) { font-weight: 600; }
${part("panel")} {
    position: absolute; top: ${HEAD_HEIGHT + LINE_GAP}px; left: 0; z-index: 3; display: grid; gap: 8px; max-width: 100%; padding: 12px 16px;
    border: 1px solid ${NEXT_UI.line}; border-radius: ${NEXT_UI.radius}px; background: #fff; box-shadow: 0 4px 12px rgba(0, 0, 0, .12);
}
${part("line")} { display: flex; align-items: center; gap: 8px; min-width: 0; }
${root} :is([data-part="line-name"], [data-part="hint"]) { color: ${NEXT_UI.sub}; font-size: 12px; }
${part("line-name")} { flex: none; width: 60px; }
${getChoiceButtonStyles(root, 56)}
${part("panel")} [data-part="choices"] { flex: 0 1 auto; flex-wrap: wrap; row-gap: 4px; }
${part("panel")} [data-part="choice"] { width: auto; min-width: 56px; padding: 0 12px; white-space: nowrap; }
${getTableCellStyles(root)}
${getRoomChangesStyles(root)}
${getPriceChartStyles(root)}
${getTextTooltipStyles(root)}
`;
}
