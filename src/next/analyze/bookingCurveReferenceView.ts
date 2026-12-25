import type { CurveSegment } from "../../curveCore";
import { LEAD_TIME_BUCKET_TICKS } from "../../leadTimeBuckets";
import { pickSpaced, type ChartArea } from "../charts/chartParts";
import { MISSING_VALUE, NEXT_UI } from "../ui/designTokens";
import { createSegmentButtons, getSegmentButtonStyles, type SegmentButtons } from "../ui/segmentButtons";
import { describeChange, formatRooms, getTableCellStyles, setCell, type CellContent } from "../ui/tableCell";
import { attachTextTooltip, getTextTooltipStyles, TEXT_TOOLTIP_TRIGGER_ATTRIBUTE } from "../ui/textTooltip";
import {
    BOOKING_CURVE_REFERENCE_VISIBILITY_ATTRIBUTE,
    BOOKING_CURVE_REFERENCES,
    createBookingCurveChart,
    createBookingCurveLineSample,
    createBookingCurvePlaceholder,
    createBookingCurveScale,
    getBookingCurveChartStyles
} from "./bookingCurveChart";
import {
    resolveBookingCurveComparison,
    type BookingCurveComparison,
    type BookingCurveReferenceId
} from "./bookingCurveComparison";
import type {
    BookingCurveReferencePanel,
    BookingCurveReferenceSeries,
    BookingCurveReferenceViewModel,
    BookingCurveReferenceVisibility
} from "./bookingCurveReferenceModel";
import { createBookingCurveTables } from "./bookingCurveTables";

export const BOOKING_CURVE_REFERENCE_ROOT_ATTRIBUTE = "data-ra-next-booking-curve-reference-root";
export const BOOKING_CURVE_REFERENCE_STYLE_ATTRIBUTE = "data-ra-next-booking-curve-reference-style";
export const BOOKING_CURVE_REFERENCE_SCOPE_ATTRIBUTE = "data-ra-next-booking-curve-reference-scope";
export const BOOKING_CURVE_REFERENCE_SEGMENT_ATTRIBUTE = "data-ra-next-booking-curve-reference-segment";
export const BOOKING_CURVE_REFERENCE_VALUES_ATTRIBUTE = "data-ra-next-booking-curve-reference-values";

const CHART_HEIGHT = 250;
const PLOT_TOP = 12;
const ROW_HEIGHT = 29;
const BODY_HEIGHT = CHART_HEIGHT + 3 * ROW_HEIGHT;
const MINIMUM_WIDTH = 280;
/** The names of the rows stand left of the axis, the names of the lines right of it. */
const WIDE_WIDTH = 640;
const TODAY_WIDTH = 60;
/** Days with numbers under the chart, the most useful one first. The two earliest only matter far ahead. */
const NUMBER_DAYS = [30, 60, 90, 14, 7, 45, 180, 120, 3, 21, 270, 360] as const;
const AHEAD_GAP = 14;
const LONG_AHEAD_WIDTH = 186;
const SHORT_AHEAD_WIDTH = 116;
const REMAINING_WIDTH = 72;

export interface BookingCurveReferenceRenderState {
    curve: BookingCurveReferenceViewModel | null;
    /** Stands in for the chart when there is nothing to draw. */
    emptyText: string;
    leadDays: number;
    notice: string | null;
    /** The rooms of this stay date are still being read. */
    pending: boolean;
    /** The usual lines are still being read, so a gap would not be final. */
    referencePending: boolean;
    /** Offered only when the standard room buttons cannot be followed. */
    roomChoices: readonly { key: string; label: string }[];
    scopeKey: string;
    segment: CurveSegment;
    showsValues: boolean;
    visibility: BookingCurveReferenceVisibility;
    width: number;
}

type RowId = "current" | BookingCurveReferenceId;

interface NumberRow {
    element: HTMLElement;
    name: HTMLElement;
}

interface Frame {
    chart: HTMLElement;
    days: HTMLElement;
    drawn: string;
    drawnCurve: BookingCurveReferenceViewModel | null;
    empty: HTMLElement;
    figure: HTMLElement;
    notice: HTMLElement;
    room: HTMLElement;
    roomKeys: string;
    roomSelect: HTMLSelectElement;
    rows: Record<RowId, NumberRow>;
    segments: SegmentButtons;
    tables: HTMLElement;
    toggles: Record<BookingCurveReferenceId, HTMLButtonElement>;
    today: HTMLElement;
    values: HTMLButtonElement;
}

interface NumberLayout {
    area: ChartArea;
    columns: readonly number[];
    todayX: number;
    xOf(day: number): number;
}

const frames = new WeakMap<HTMLElement, Frame>();

export function createBookingCurveReferenceRoot(documentHost: Document): HTMLElement {
    const root = documentHost.createElement("section");
    root.setAttribute(BOOKING_CURVE_REFERENCE_ROOT_ATTRIBUTE, "");
    return root;
}

export function ensureBookingCurveReferenceStyles(documentHost: Document): void {
    if (documentHost.querySelector(`[${BOOKING_CURVE_REFERENCE_STYLE_ATTRIBUTE}]`) !== null) {
        return;
    }
    const style = documentHost.createElement("style");
    style.setAttribute(BOOKING_CURVE_REFERENCE_STYLE_ATTRIBUTE, "");
    style.textContent = getBookingCurveReferenceStyles();
    documentHost.head.append(style);
}

export function removeBookingCurveReferenceArtifacts(documentHost: Document): void {
    for (const element of documentHost.querySelectorAll(
        `[${BOOKING_CURVE_REFERENCE_ROOT_ATTRIBUTE}], [${BOOKING_CURVE_REFERENCE_STYLE_ATTRIBUTE}]`
    )) {
        element.remove();
    }
}

/** Updates the existing elements in place. The height is the same in every state, so nothing below moves. */
export function renderBookingCurveReference(root: HTMLElement, state: BookingCurveReferenceRenderState): void {
    const frame = frames.get(root) ?? createFrame(root);
    const width = Math.max(MINIMUM_WIDTH, state.width);
    root.toggleAttribute("data-narrow", width < WIDE_WIDTH);
    root.setAttribute("aria-busy", String(state.pending || state.referencePending));
    // Writing the same sentence again would make a screen reader repeat it.
    if (frame.notice.textContent !== (state.notice ?? "")) {
        frame.notice.textContent = state.notice;
    }
    frame.segments.select(state.segment);
    renderRoomChoices(frame, state);

    const isEmpty = state.curve === null && !state.pending;
    const showsValues = state.showsValues && state.curve !== null;
    frame.empty.hidden = !isEmpty;
    frame.empty.textContent = isEmpty ? state.emptyText : "";
    frame.figure.hidden = isEmpty || showsValues;
    frame.tables.hidden = !showsValues;
    // The hidden button keeps its space.
    frame.values.disabled = state.curve === null;
    frame.values.style.visibility = state.curve === null ? "hidden" : "";
    frame.values.textContent = showsValues ? "グラフで見る" : "表で見る";
    for (const { help, id, label } of BOOKING_CURVE_REFERENCES) {
        frame.toggles[id].setAttribute("aria-pressed", String(state.visibility[id]));
        frame.toggles[id].setAttribute("aria-label", `${label}の線。${help}`);
    }

    const layout = resolveNumberLayout(width, state);
    const inputs = JSON.stringify([width, state.segment, state.visibility, state.scopeKey, state.leadDays, showsValues]);
    const isRedrawn = frame.drawn !== inputs || frame.drawnCurve !== state.curve;
    frame.drawn = inputs;
    frame.drawnCurve = state.curve;
    if (isRedrawn) {
        drawBody(frame, state, layout, showsValues);
    }
    renderNumbers(frame, state, layout);
}

function createFrame(root: HTMLElement): Frame {
    const documentHost = root.ownerDocument;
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
    const heading = part("h3", "heading", "いつもとの比較");
    const segments = createSegmentButtons(documentHost, BOOKING_CURVE_REFERENCE_SEGMENT_ATTRIBUTE);
    const roomSelect = documentHost.createElement("select");
    roomSelect.setAttribute(BOOKING_CURVE_REFERENCE_SCOPE_ATTRIBUTE, "");
    const room = part("label", "room", "部屋タイプ", roomSelect);
    room.hidden = true;
    const notice = part("p", "notice");
    notice.setAttribute("role", "status");

    const toggles = Object.fromEntries(BOOKING_CURVE_REFERENCES.map(({ help, id, label }) => {
        const toggle = part("button", "toggle", createBookingCurveLineSample(documentHost, id), `${label}より`);
        toggle.type = "button";
        toggle.setAttribute(BOOKING_CURVE_REFERENCE_VISIBILITY_ATTRIBUTE, id);
        toggle.setAttribute(TEXT_TOOLTIP_TRIGGER_ATTRIBUTE, help);
        return [id, toggle];
    })) as Frame["toggles"];
    const createRow = (...name: (Node | string)[]): NumberRow => {
        const nameCell = part("div", "name", ...name);
        nameCell.setAttribute("role", "rowheader");
        const element = part("div", "row", nameCell);
        element.setAttribute("role", "row");
        return { element, name: nameCell };
    };
    const rows = {
        current: createRow(createBookingCurveLineSample(documentHost, "current"), "現在"),
        recent: createRow(toggles.recent),
        seasonal: createRow(toggles.seasonal)
    };
    const days = part("div", "days");
    days.setAttribute("role", "row");
    const numbers = part("div", "numbers", days, rows.current.element, rows.recent.element, rows.seasonal.element);
    numbers.setAttribute("role", "table");
    numbers.setAttribute("aria-label", "いつもとの差");

    const today = part("div", "today");
    const chart = part("div", "chart");
    const figure = part("div", "figure", today, chart, numbers);
    const tables = part("div", "tables");
    tables.hidden = true;
    const empty = part("p", "empty");
    empty.hidden = true;
    const values = part("button", "values");
    values.type = "button";
    values.setAttribute(BOOKING_CURVE_REFERENCE_VALUES_ATTRIBUTE, "");

    root.replaceChildren(
        part("div", "head", heading, segments.element, room, notice),
        part("div", "body", figure, tables, empty),
        part("div", "foot", values)
    );
    root.setAttribute("aria-label", heading.textContent);
    attachTextTooltip(root);
    const frame: Frame = {
        chart,
        days,
        drawn: "",
        drawnCurve: null,
        empty,
        figure,
        notice,
        room,
        roomKeys: "",
        roomSelect,
        rows,
        segments,
        tables,
        today,
        toggles,
        values
    };
    frames.set(root, frame);
    return frame;
}

function renderRoomChoices(frame: Frame, state: BookingCurveReferenceRenderState): void {
    const roomKeys = JSON.stringify(state.roomChoices);
    if (roomKeys !== frame.roomKeys) {
        frame.roomKeys = roomKeys;
        frame.roomSelect.replaceChildren(...state.roomChoices.map(({ key, label }) => {
            const option = frame.roomSelect.ownerDocument.createElement("option");
            option.value = key;
            option.textContent = label;
            return option;
        }));
    }
    frame.room.hidden = state.roomChoices.length === 0;
    frame.roomSelect.value = state.scopeKey;
}

/** The columns depend on the page width and the day only, so numbers appear where their placeholders were. */
function resolveNumberLayout(width: number, state: BookingCurveReferenceRenderState): NumberLayout {
    const area = width < WIDE_WIDTH ? { left: 84, right: 12, width } : { left: 112, right: 96, width };
    const xOf = createBookingCurveScale(LEAD_TIME_BUCKET_TICKS.map((tick) => ({ tick })), area);
    const todayX = Math.max(xOf(state.leadDays), area.left + TODAY_WIDTH / 2 - 4);
    // The hotel has two-digit gaps, a room type hardly ever.
    const cellWidth = state.scopeKey === "hotel" ? 48 : 42;
    const columns = pickSpaced<number>({
        items: NUMBER_DAYS.filter((day) => day > state.leadDays && (day <= 180 || state.leadDays > 90)),
        taken: [
            { from: 0, to: area.left },
            { from: todayX - TODAY_WIDTH / 2, to: width }
        ],
        widthOf: () => cellWidth,
        xOf
    });
    return { area, columns: columns.sort((left, right) => right - left), todayX, xOf };
}

function drawBody(
    frame: Frame,
    state: BookingCurveReferenceRenderState,
    layout: NumberLayout,
    showsValues: boolean
): void {
    const { curve, segment, visibility } = state;
    const documentHost = frame.chart.ownerDocument;
    const scrollTop = showsValues ? frame.tables.scrollTop : 0;
    frame.tables.replaceChildren(...(curve === null || !showsValues
        ? []
        : createBookingCurveTables(documentHost, curve, segment, visibility)));
    frame.tables.scrollTop = scrollTop;
    const hadFocus = frame.chart.contains(documentHost.activeElement);
    const { area, columns } = layout;
    frame.chart.replaceChildren(curve === null
        ? createBookingCurvePlaceholder(documentHost, { area, columns, height: CHART_HEIGHT, leadDays: state.leadDays })
        : createBookingCurveChart(documentHost, {
            area,
            columns,
            curve,
            height: CHART_HEIGHT,
            labelled: area.width >= WIDE_WIDTH,
            segment,
            visibility,
            width: area.width
        }));
    if (hadFocus) {
        frame.chart.querySelector<HTMLElement>("[tabindex]")?.focus({ preventScroll: true });
    }
}

function renderNumbers(frame: Frame, state: BookingCurveReferenceRenderState, layout: NumberLayout): void {
    const { curve, pending, segment } = state;
    const { area, columns, todayX, xOf } = layout;
    const share = (x: number): string => `${((x / area.width) * 100).toFixed(3)}%`;
    frame.today.style.left = share(todayX);

    const panel = curve?.panels.find((item) => item.segment === segment) ?? null;
    const comparison = curve === null ? null : resolveBookingCurveComparison(curve, segment);
    const isPending: Record<RowId, boolean> = {
        current: pending,
        recent: pending || state.referencePending,
        seasonal: pending || state.referencePending
    };
    const hasPassed = state.leadDays < 0;
    renderCells(frame.days, null, [
        { content: { text: "宿泊の何日前" }, left: null },
        ...columns.map((day) => ({ content: { text: `宿泊${day}日前` }, left: null })),
        { content: { text: hasPassed ? "着地" : "今日" }, left: null },
        { content: { text: "着地まで" }, left: null }
    ], "columnheader");
    const spaceAhead = area.width - todayX - TODAY_WIDTH / 2 - AHEAD_GAP;
    for (const id of ["current", "recent", "seasonal"] as const) {
        const read = (value: number | null): CellContent => {
            if (value === null) {
                return isPending[id] ? { pending: true, text: "" } : { text: MISSING_VALUE };
            }
            // A gap to a half-read line would change again, so it waits for the whole line.
            return isPending[id] && id !== "current"
                ? { pending: true, text: "" }
                : id === "current" ? { text: formatRooms(value) } : describeChange(value, 1);
        };
        const ahead = isPending[id] ? null : describeAhead(id, comparison, spaceAhead);
        renderCells(frame.rows[id].element, frame.rows[id].name, [
            ...columns.map((day) => ({ content: read(readNumber(panel, id, day)), left: share(xOf(day)) })),
            {
                content: read(id === "current" ? comparison?.current ?? null : comparison?.[id].gap ?? null),
                isToday: true,
                left: share(todayX)
            },
            ...(ahead === null
                ? []
                : [{ content: { text: ahead }, isAhead: true, left: share(todayX + TODAY_WIDTH / 2 + AHEAD_GAP) }])
        ], "cell");
    }
}

interface PlacedCell {
    content: CellContent;
    isAhead?: boolean;
    isToday?: boolean;
    left: string | null;
}

/** Keeps the name of the row and every cell that is still needed, so focus and tooltips stay. */
function renderCells(
    row: HTMLElement,
    name: HTMLElement | null,
    cells: readonly PlacedCell[],
    role: "cell" | "columnheader"
): void {
    const existing = Array.from(row.children).filter((child): child is HTMLElement => child !== name);
    for (const surplus of existing.slice(cells.length)) {
        surplus.remove();
    }
    for (const [index, { content, isAhead, isToday, left }] of cells.entries()) {
        let cell = existing[index];
        if (cell === undefined) {
            cell = row.ownerDocument.createElement("span");
            cell.setAttribute("role", role);
            row.append(cell);
        }
        cell.setAttribute("data-part", isAhead === true ? "ahead" : "cell");
        cell.toggleAttribute("data-today", isToday === true);
        cell.style.left = left ?? "";
        setCell(cell, content);
    }
}

function readNumber(panel: BookingCurveReferencePanel | null, id: RowId, day: number): number | null {
    if (panel === null) {
        return null;
    }
    const read = (series: BookingCurveReferenceSeries): number | null => (
        series.points.find((point) => point.tick === day)?.value ?? null
    );
    const current = read(panel.current);
    if (id === "current") {
        return current;
    }
    const usual = read(panel[id]);
    return current === null || usual === null ? null : current - usual;
}

/** What is left to sell, next to what usually still comes. Shortened or left out close to the stay date. */
function describeAhead(id: RowId, comparison: BookingCurveComparison | null, space: number): string | null {
    if (comparison === null || comparison.leadDays === null || comparison.leadDays <= 0) {
        return null;
    }
    if (id === "current") {
        const { remainingRooms } = comparison;
        if (remainingRooms === null || space < REMAINING_WIDTH) {
            return null;
        }
        return remainingRooms < 0
            ? `${formatRooms(-remainingRooms)}室超過`
            : `残り ${formatRooms(remainingRooms)}室`;
    }
    const { toCome } = comparison[id];
    if (toCome === null || space < SHORT_AHEAD_WIDTH) {
        return null;
    }
    return `${space < LONG_AHEAD_WIDTH ? "" : "着地まで、"}いつもは ${describeChange(toCome, 1).text}室`;
}

function getBookingCurveReferenceStyles(): string {
    const root = `[${BOOKING_CURVE_REFERENCE_ROOT_ATTRIBUTE}]`;
    const part = (name: string): string => `${root} [data-part="${name}"]`;
    return `
${root}, ${root} * { box-sizing: border-box; }
${root} {
    display: block; margin: 24px 0; padding: 0; color: ${NEXT_UI.ink}; font-family: inherit; font-size: 14px; line-height: 20px;
}
${root} [hidden] { display: none !important; }
${root} :is(h3, p) { margin: 0; font: inherit; }
${root} button {
    margin: 0; padding: 0; border: 0; background: transparent; color: inherit;
    font: inherit; letter-spacing: inherit; cursor: pointer;
}
${root} :is(button, select):focus-visible { outline: 2px solid ${NEXT_UI.accent}; outline-offset: 1px; }
${part("head")} { display: flex; align-items: center; gap: 16px; height: ${NEXT_UI.controlHeight}px; margin-bottom: 8px; }
${part("heading")} { flex: none; }
${part("room")} { display: flex; flex: 0 1 auto; align-items: center; gap: 8px; min-width: 0; white-space: nowrap; }
${root} select {
    min-width: 0; height: ${NEXT_UI.controlHeight}px; padding: 0 8px; border: 1px solid ${NEXT_UI.line};
    border-radius: ${NEXT_UI.radius}px; background: #fff; color: inherit; font: inherit;
}
${part("notice")} {
    flex: 1 1 0; min-width: 0; color: ${NEXT_UI.notableText}; font-size: 12px; line-height: 16px; text-align: right; text-wrap: balance;
}
${part("body")} { height: ${BODY_HEIGHT}px; }
${part("figure")} { position: relative; height: 100%; }
${part("today")} {
    position: absolute; top: ${PLOT_TOP}px; bottom: 0; width: ${TODAY_WIDTH}px; margin-left: -${TODAY_WIDTH / 2}px;
    border-radius: ${NEXT_UI.radius}px; background: ${NEXT_UI.selected};
}
${part("chart")} { position: relative; height: ${CHART_HEIGHT}px; }
${part("numbers")} { position: relative; font-variant-numeric: tabular-nums; }
${part("days")} { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
${part("row")} {
    position: relative; height: ${ROW_HEIGHT}px; border-top: 1px solid ${NEXT_UI.lineSoft}; line-height: ${ROW_HEIGHT - 1}px;
}
${part("name")}, ${part("toggle")} { display: flex; align-items: center; gap: 8px; width: max-content; height: ${ROW_HEIGHT - 1}px; white-space: nowrap; }
${root} :is([data-part="name"], [data-part="toggle"]) > svg { flex: none; }
${part("toggle")}[aria-pressed="false"] { color: #6F6F6F; }
${part("toggle")}[aria-pressed="false"] > svg { opacity: .25; }
${part("cell")} {
    position: absolute; top: 0; width: ${TODAY_WIDTH}px; margin-left: -${TODAY_WIDTH / 2}px; text-align: center; white-space: nowrap;
}
${part("cell")} > [data-part="placeholder"] { width: 24px; }
${part("cell")}[data-today] { font-size: 16px; font-weight: 600; }
${part("ahead")} { position: absolute; top: 0; white-space: nowrap; }
${root}[data-narrow] :is([data-part="name"], [data-part="toggle"]) { gap: 6px; font-size: 12px; }
${root}[data-narrow] :is([data-part="name"], [data-part="toggle"]) > svg { width: 14px; }
${part("tables")} { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 16px 32px; height: 100%; overflow: auto; overscroll-behavior: contain; }
${root} table { flex: 1 1 320px; max-width: 560px; margin: 0; border-collapse: collapse; border-spacing: 0; table-layout: fixed; font-variant-numeric: tabular-nums; }
${root} :is(th, td) {
    height: 32px; padding: 0 5px; border: 0; border-bottom: 1px solid ${NEXT_UI.lineSoft}; background: transparent;
    font-size: 14px; font-weight: 400; text-align: right; vertical-align: middle; white-space: nowrap;
}
${root} :is(th, td):first-child { text-align: left; }
${root} thead th { position: sticky; top: 0; height: 28px; border-bottom-color: ${NEXT_UI.line}; background: #fff; color: ${NEXT_UI.sub}; font-size: 12px; }
${part("empty")} { display: grid; place-items: center; height: 100%; border-radius: ${NEXT_UI.radius}px; background: #F5F7F9; }
${part("foot")} { display: flex; align-items: center; justify-content: flex-end; height: 29px; border-top: 1px solid ${NEXT_UI.lineSoft}; }
${part("values")} { color: ${NEXT_UI.accentText}; white-space: nowrap; }
${part("values")}:hover { text-decoration: underline; }
${getSegmentButtonStyles(root)}
${getTableCellStyles(root)}
${getBookingCurveChartStyles(root)}
${getTextTooltipStyles(root)}
`;
}
