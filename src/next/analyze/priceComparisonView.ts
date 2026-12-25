import { createChoiceButtons, getChoiceButtonStyles, type Choice, type ChoiceButtons } from "../ui/choiceButtons";
import { MISSING_VALUE, NEXT_UI } from "../ui/designTokens";
import { getTableCellStyles, type CellContent } from "../ui/tableCell";
import {
    attachTextTooltip,
    explainCutNames,
    getTextTooltipStyles,
    TEXT_TOOLTIP_DELAY_ATTRIBUTE,
    TEXT_TOOLTIP_TRIGGER_ATTRIBUTE
} from "../ui/textTooltip";
import { createValueTable } from "../ui/valueTable";
import { formatMonthDay } from "./bookingCurveTables";
import {
    findBaseDay,
    listBaseDays,
    OWN_FACILITY_ID,
    PRICE_GUEST_COUNTS,
    sortByLatestPrice,
    type PriceComparison,
    type PriceComparisonChoices,
    type PriceDay,
    type PriceEntry,
    type PriceFacility,
    type PriceGuestCount
} from "./priceComparison";
import {
    createPriceChart,
    createPriceLineSample,
    getPriceChartStyles,
    type PriceAxis,
    type PriceChart
} from "./priceComparisonChart";
import { describePriceChange, formatPrice } from "./priceFormat";

export const PRICE_BASE_ATTRIBUTE = "data-ra-next-price-base";
export const PRICE_FACILITY_ATTRIBUTE = "data-ra-next-price-facility";
export const PRICE_GUEST_ATTRIBUTE = "data-ra-next-price-guest";
export const PRICE_MEAL_ATTRIBUTE = "data-ra-next-price-meal";
export const PRICE_ROOM_ATTRIBUTE = "data-ra-next-price-room";
export const PRICE_VALUES_ATTRIBUTE = "data-ra-next-price-values";
const STYLE_ATTRIBUTE = "data-ra-next-price-comparison-style";

/** Below this width the list and the chart stand one above the other. */
const SIDE_WIDTH = 920;
/** The narrowest list that shows prices of five digits and their changes on one line, in the widest font of the page. */
const MINIMUM_LIST_WIDTH = 540;
const MAXIMUM_LIST_WIDTH = 664;
const COLUMN_GAP = 24;
/** Below this width the change stands under its price. */
const ONE_LINE_WIDTH = 520;
/** With less room for the names, only the chosen number of guests keeps its changes. */
const MINIMUM_NAME_WIDTH = 110;
const HEAD_HEIGHT = NEXT_UI.controlHeight + 8;
const SUBHEAD_HEIGHT = NEXT_UI.controlHeight + 4;
const TABLE_HEAD_HEIGHT = 29;
const ROW_HEIGHT = 33;
const TWO_LINE_ROW_HEIGHT = 45;
const NOTICE_HEIGHT = 20;
const TITLE_HEIGHT = 24;
const FOOT_HEIGHT = 28;
const SIDE_CHART_HEIGHT = 220;
const STACKED_CHART_HEIGHT = 200;
const CHART_HEIGHT_LIMITS = { maximum: 260, minimum: 140 };

export interface PriceComparisonRenderState {
    axis: PriceAxis;
    choices: Readonly<PriceComparisonChoices>;
    /** Null until something was read. */
    comparison: PriceComparison | null;
    /** Stands in for the list and the chart when there is nothing to show. */
    emptyText: string | null;
    /** Beside a standard part the block is as high as this part. */
    minimumHeight: number | null;
    notice: string | null;
    /** The prices of today are still on their way, so older ones must not look like them. */
    pending: boolean;
    showsValues: boolean;
    /** As in 2026-08-12. */
    today: string;
    width: number;
}

interface PriceLayout {
    bodyHeight: number;
    chartHeight: number;
    chartWidth: number;
    isNarrow: boolean;
    isSide: boolean;
    listWidth: number;
}

interface PriceRow {
    cells: HTMLElement[];
    element: HTMLTableRowElement;
    facilityId: string | null;
    name: HTMLButtonElement | null;
}

interface Frame {
    base: ChoiceButtons;
    body: HTMLElement;
    caption: HTMLElement;
    chart: PriceChart | null;
    drawn: string;
    drawnComparison: PriceComparison | null;
    empty: HTMLElement;
    filters: HTMLElement;
    guest: HTMLElement;
    guestButtons: HTMLButtonElement[];
    headMain: HTMLElement;
    heading: HTMLElement;
    headSide: HTMLElement;
    hoveredId: string | null;
    isSide: boolean | null;
    list: HTMLElement;
    mealSelect: HTMLSelectElement;
    notice: HTMLElement;
    order: HTMLElement;
    pickedId: string | null;
    plot: HTMLElement;
    roomSelect: HTMLSelectElement;
    rowKeys: string;
    rows: Map<string, PriceRow>;
    tableBody: HTMLTableSectionElement;
    trend: HTMLElement;
    values: HTMLButtonElement;
}

const frames = new WeakMap<HTMLElement, Frame>();
const cellSignatures = new WeakMap<HTMLElement, string>();

export function createPriceComparisonRoot(documentHost: Document, rootAttribute: string): HTMLElement {
    const root = documentHost.createElement("section");
    root.setAttribute(rootAttribute, "");
    return root;
}

export function ensurePriceComparisonStyles(documentHost: Document, rootAttribute: string): void {
    if (documentHost.querySelector(`[${STYLE_ATTRIBUTE}="${rootAttribute}"]`) !== null) {
        return;
    }
    const style = documentHost.createElement("style");
    style.setAttribute(STYLE_ATTRIBUTE, rootAttribute);
    style.textContent = getPriceComparisonStyles(`[${rootAttribute}]`);
    documentHost.head.append(style);
}

export function removePriceComparisonArtifacts(documentHost: Document, rootAttribute: string): void {
    for (const element of documentHost.querySelectorAll(`[${rootAttribute}], [${STYLE_ATTRIBUTE}="${rootAttribute}"]`)) {
        element.remove();
    }
}

/** Updates the existing elements in place. The height depends on the number of hotels and the width only. */
export function renderPriceComparison(root: HTMLElement, state: PriceComparisonRenderState): void {
    const frame = frames.get(root) ?? createFrame(root);
    const { choices, comparison, emptyText } = state;
    const facilities = comparison === null ? null : sortByLatestPrice(comparison, choices.guestCount);
    const layout = resolvePriceLayout(state, facilities?.length ?? choices.rowCount);
    arrange(root, frame, layout);
    root.setAttribute("aria-busy", String(state.pending));

    const isEmpty = emptyText !== null;
    setText(frame.empty, emptyText ?? "");
    frame.empty.hidden = !isEmpty;
    frame.list.hidden = isEmpty;
    frame.trend.hidden = isEmpty;
    // Hidden controls keep their space, so the filters stay where they are.
    frame.guest.style.visibility = isEmpty ? "hidden" : "";
    frame.base.element.style.visibility = isEmpty || comparison === null ? "hidden" : "";
    // Writing the same sentence again would make a screen reader repeat it.
    setText(frame.notice, state.notice ?? "");

    fillSelect(frame.roomSelect, "すべての部屋タイプ", comparison?.roomTypes ?? [], choices.roomType);
    fillSelect(frame.mealSelect, "すべての食事", comparison?.mealTypes ?? [], choices.mealType);
    const latest = comparison?.days.at(-1) ?? null;
    const isFromToday = state.pending || latest === null || latest.date === state.today;
    setText(frame.order, isFromToday ? "安い順" : `${formatMonthDay(latest.date)}の価格が安い順`);
    const bases = listBases(comparison, choices, state.axis);
    frame.base.show(bases.choices, bases.selected);
    for (const button of frame.guestButtons) {
        const isChosen = button.getAttribute(PRICE_GUEST_ATTRIBUTE) === String(choices.guestCount);
        button.setAttribute("aria-pressed", String(isChosen));
        button.parentElement?.toggleAttribute("data-chosen", isChosen);
    }
    setText(frame.guest, `${choices.guestCount}名`);

    if (!isEmpty) {
        renderRows(frame, state, facilities);
        root.removeAttribute("data-tight");
        root.toggleAttribute("data-tight", frame.order.clientWidth < MINIMUM_NAME_WIDTH);
        renderTrend(frame, state, layout, facilities ?? []);
    }
    frame.pickedId = choices.facilityId;
    showHighlight(frame);
}

function resolvePriceLayout(
    { minimumHeight, width }: Pick<PriceComparisonRenderState, "minimumHeight" | "width">,
    rowCount: number
): PriceLayout {
    const isSide = width >= SIDE_WIDTH;
    const isNarrow = width < ONE_LINE_WIDTH;
    const listHeight = TABLE_HEAD_HEIGHT + rowCount * (isNarrow ? TWO_LINE_ROW_HEIGHT : ROW_HEIGHT);
    if (isSide) {
        const listWidth = Math.min(
            MAXIMUM_LIST_WIDTH,
            Math.round(MINIMUM_LIST_WIDTH + (width - SIDE_WIDTH) * 0.4)
        );
        const bodyHeight = Math.max(SIDE_CHART_HEIGHT + FOOT_HEIGHT, listHeight + NOTICE_HEIGHT);
        return {
            bodyHeight,
            chartHeight: bodyHeight - FOOT_HEIGHT,
            chartWidth: width - listWidth - COLUMN_GAP,
            isNarrow,
            isSide,
            listWidth
        };
    }
    const besidesChart = listHeight + NOTICE_HEIGHT * (isNarrow ? 2 : 1) + TITLE_HEIGHT + FOOT_HEIGHT;
    const chartHeight = minimumHeight === null
        ? STACKED_CHART_HEIGHT
        : Math.min(CHART_HEIGHT_LIMITS.maximum, Math.max(
            CHART_HEIGHT_LIMITS.minimum,
            Math.floor(minimumHeight - HEAD_HEIGHT - SUBHEAD_HEIGHT - besidesChart)
        ));
    return { bodyHeight: besidesChart + chartHeight, chartHeight, chartWidth: width, isNarrow, isSide, listWidth: width };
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
    const select = (attribute: string, name: string): HTMLSelectElement => {
        const element = documentHost.createElement("select");
        element.setAttribute(attribute, "");
        element.setAttribute("aria-label", name);
        return element;
    };

    const title = part("h3", "title", "最安値の比較");
    const heading = part("div", "heading", title, part("span", "unit", "円、税込"));
    const base = createChoiceButtons(documentHost, PRICE_BASE_ATTRIBUTE, "差の基準");
    const roomSelect = select(PRICE_ROOM_ATTRIBUTE, "部屋タイプ");
    const mealSelect = select(PRICE_MEAL_ATTRIBUTE, "食事");
    const filters = part("div", "filters", roomSelect, mealSelect);
    const guest = part("strong", "guest");
    const headMain = part("div", "head-main");
    const headSide = part("div", "head-side");

    const order = part("th", "order");
    order.scope = "col";
    const guestButtons = PRICE_GUEST_COUNTS.map((guestCount) => {
        const button = part("button", "guest-button", `${guestCount}名`);
        button.type = "button";
        button.setAttribute(PRICE_GUEST_ATTRIBUTE, String(guestCount));
        return button;
    });
    const headRow = documentHost.createElement("tr");
    headRow.append(order, ...guestButtons.map((button) => {
        const cell = documentHost.createElement("th");
        cell.scope = "col";
        cell.append(button);
        return cell;
    }));
    const tableHead = documentHost.createElement("thead");
    tableHead.append(headRow);
    const tableBody = documentHost.createElement("tbody");
    const table = part("table", "prices", tableHead, tableBody);
    table.setAttribute("aria-label", "施設別の最安値");
    const notice = part("p", "notice");
    notice.setAttribute("role", "status");
    const list = part("div", "list", table, notice);

    const plot = part("div", "plot");
    const caption = part("span", "caption");
    const values = part("button", "values");
    values.type = "button";
    values.setAttribute(PRICE_VALUES_ATTRIBUTE, "");
    const trend = part("div", "trend", plot, part("div", "foot", caption, values));
    const empty = part("p", "empty");
    const body = part("div", "body", list, trend, empty);
    root.replaceChildren(part("div", "head", headMain, headSide), body);
    root.setAttribute("aria-label", title.textContent);
    explainCutNames(tableBody, "[data-part=\"name\"]", "[data-part=\"name-text\"]");
    explainCutNames(plot, "th");
    attachTextTooltip(root);

    const frame: Frame = {
        base,
        body,
        caption,
        chart: null,
        drawn: "",
        drawnComparison: null,
        empty,
        filters,
        guest,
        guestButtons,
        headMain,
        heading,
        headSide,
        hoveredId: null,
        isSide: null,
        list,
        mealSelect,
        notice,
        order,
        pickedId: null,
        plot,
        roomSelect,
        rowKeys: "",
        rows: new Map(),
        tableBody,
        trend,
        values
    };
    const point = (event: Event): void => {
        frame.hoveredId = event.target instanceof Element
            ? event.target.closest(`[${PRICE_FACILITY_ATTRIBUTE}]`)?.getAttribute(PRICE_FACILITY_ATTRIBUTE) ?? null
            : null;
        showHighlight(frame);
    };
    const leave = (): void => {
        frame.hoveredId = null;
        showHighlight(frame);
    };
    tableBody.addEventListener("pointerover", point);
    tableBody.addEventListener("focusin", point);
    tableBody.addEventListener("pointerleave", leave);
    tableBody.addEventListener("focusout", leave);
    frames.set(root, frame);
    return frame;
}

/** Each control stands next to what it changes, which depends on how the list and the chart are placed. */
function arrange(root: HTMLElement, frame: Frame, layout: PriceLayout): void {
    root.setAttribute("data-layout", layout.isSide ? "side" : "stacked");
    root.toggleAttribute("data-narrow", layout.isNarrow);
    root.style.setProperty("--ra-next-price-list", `${layout.listWidth}px`);
    frame.body.style.height = `${layout.bodyHeight}px`;
    frame.plot.style.height = `${layout.chartHeight}px`;
    if (frame.isSide === layout.isSide) {
        return;
    }
    frame.isSide = layout.isSide;
    if (layout.isSide) {
        frame.headMain.replaceChildren(frame.heading, frame.base.element);
        frame.headSide.replaceChildren(frame.guest, frame.filters);
    } else {
        frame.headMain.replaceChildren(frame.heading, frame.filters);
        frame.headSide.replaceChildren(frame.base.element);
        frame.trend.prepend(frame.guest);
    }
}

function listBases(
    comparison: PriceComparison | null,
    choices: Readonly<PriceComparisonChoices>,
    axis: PriceAxis
): { choices: Choice[]; selected: string } {
    const own: Choice = { label: "自社との差", value: "own" };
    if (comparison === null) {
        return { choices: [own], selected: own.value };
    }
    const offered = listBaseDays(comparison.days);
    const chosen = findBaseDay(comparison.days, choices.base);
    return {
        choices: [
            ...offered.map(({ base, day }) => ({
                label: `${nameBaseDay(day, comparison.days, axis)}から`,
                value: String(base)
            })),
            own
        ],
        selected: String(offered.find(({ day }) => day === chosen)?.base ?? own.value)
    };
}

function nameBaseDay(day: PriceDay, days: readonly PriceDay[], axis: PriceAxis): string {
    return axis === "date"
        ? formatMonthDay(day.date)
        : `${day.daysBeforeStay - (days.at(-1)?.daysBeforeStay ?? 0)}日前`;
}

function renderRows(
    frame: Frame,
    state: PriceComparisonRenderState,
    facilities: readonly PriceFacility[] | null
): void {
    const { choices, comparison, pending } = state;
    const documentHost = frame.tableBody.ownerDocument;
    const entries: { facility: PriceFacility | null; key: string }[] = facilities === null
        ? Array.from({ length: choices.rowCount }, (_, index) => ({ facility: null, key: `waiting-${index}` }))
        // A hotel with a new name gets a new row.
        : facilities.map((facility) => ({ facility, key: `${facility.id} ${facility.name}` }));
    const rowKeys = JSON.stringify(entries.map(({ key }) => key));
    if (rowKeys !== frame.rowKeys) {
        frame.rowKeys = rowKeys;
        const focused = documentHost.activeElement;
        const kept = new Map(entries.map(({ facility, key }) => [
            key,
            frame.rows.get(key) ?? createRow(documentHost, facility)
        ]));
        frame.rows = kept;
        frame.tableBody.replaceChildren(...Array.from(kept.values(), (row) => row.element));
        // A row that moves would lose the keyboard focus.
        if (focused instanceof HTMLElement && frame.tableBody.contains(focused)) {
            focused.focus({ preventScroll: true });
        }
    }
    const latest = comparison?.days.at(-1) ?? null;
    for (const { facility, key } of entries) {
        const row = frame.rows.get(key);
        if (row === undefined) {
            continue;
        }
        row.element.toggleAttribute("data-picked", facility !== null && facility.id === choices.facilityId);
        row.name?.setAttribute("aria-pressed", String(facility?.id === choices.facilityId));
        for (const [index, guestCount] of PRICE_GUEST_COUNTS.entries()) {
            const cell = row.cells[index];
            if (cell === undefined) {
                continue;
            }
            cell.toggleAttribute("data-chosen", guestCount === choices.guestCount);
            setPriceCell(cell, comparison === null || facility === null || latest === null || pending
                ? null
                : describeCell({ ...state, comparison }, facility, guestCount, latest));
        }
    }
}

function createRow(documentHost: Document, facility: PriceFacility | null): PriceRow {
    const element = documentHost.createElement("tr");
    const nameCell = documentHost.createElement("th");
    nameCell.scope = "row";
    const isOwn = facility?.id === OWN_FACILITY_ID;
    const name = documentHost.createElement(facility === null || isOwn ? "span" : "button");
    name.setAttribute("data-part", "name");
    name.setAttribute(TEXT_TOOLTIP_DELAY_ATTRIBUTE, "");
    if (name instanceof HTMLButtonElement) {
        name.type = "button";
    }
    const text = documentHost.createElement("span");
    text.setAttribute("data-part", facility === null ? "placeholder" : "name-text");
    text.textContent = facility?.name ?? "";
    name.append(createPriceLineSample(documentHost), text);
    nameCell.append(name);
    element.toggleAttribute("data-own", isOwn);
    if (facility !== null && !isOwn) {
        element.setAttribute(PRICE_FACILITY_ATTRIBUTE, facility.id);
    }
    const cells = PRICE_GUEST_COUNTS.map(() => documentHost.createElement("td"));
    element.append(nameCell, ...cells);
    return {
        cells,
        element,
        facilityId: facility?.id ?? null,
        name: name instanceof HTMLButtonElement ? name : null
    };
}

interface PriceCell {
    change: CellContent | null;
    price: string;
    spoken: string;
    tip: string;
}

function describeCell(
    state: PriceComparisonRenderState & { comparison: PriceComparison },
    facility: PriceFacility,
    guestCount: PriceGuestCount,
    latest: PriceDay
): PriceCell {
    const { axis, choices, comparison } = state;
    const entry = comparison.read(guestCount, facility.id, latest);
    if (entry === null) {
        return { change: null, price: MISSING_VALUE, spoken: "価格なし", tip: "" };
    }
    const price = formatPrice(entry.price);
    const source = describeSource(entry, choices);
    const baseDay = findBaseDay(comparison.days, choices.base);
    if (baseDay === null && facility.id === OWN_FACILITY_ID) {
        return { change: null, price, spoken: joinSentences(`${price}円`, source), tip: source };
    }
    const baseEntry = baseDay === null
        ? comparison.read(guestCount, OWN_FACILITY_ID, latest)
        : comparison.read(guestCount, facility.id, baseDay);
    const baseName = baseDay === null ? "自社" : nameBaseDay(baseDay, comparison.days, axis);
    const basePrice = baseEntry === null ? `${baseName}の価格はありません` : `${baseName}は${formatPrice(baseEntry.price)}円`;
    const difference = baseEntry === null ? null : entry.price - baseEntry.price;
    const change = difference === null ? { text: MISSING_VALUE } : describePriceChange(difference);
    const tip = joinSentences(source, basePrice);
    const spokenChange = difference === null
        ? ""
        : baseDay === null
            ? difference === 0 ? "、自社と同じ" : `、自社との差は${change.text}円`
            : difference === 0 ? `、${baseName}から変化なし` : `、${baseName}から${change.text}円`;
    return {
        change: difference === 0 ? null : change,
        price,
        spoken: joinSentences(`${price}円${spokenChange}`, tip),
        tip
    };
}

/** What a filter already tells is not repeated. */
function describeSource(entry: PriceEntry, choices: Readonly<PriceComparisonChoices>): string {
    return [
        choices.roomType === null ? entry.room : null,
        choices.mealType === null ? entry.meal : null
    ].filter((name) => name !== null).join("、");
}

function joinSentences(...sentences: readonly string[]): string {
    return sentences.filter((sentence) => sentence !== "").join("。");
}

/** Null stands for a price that is still on its way. */
function setPriceCell(cell: HTMLElement, content: PriceCell | null): void {
    const signature = JSON.stringify(content);
    if (cellSignatures.get(cell) === signature) {
        return;
    }
    cellSignatures.set(cell, signature);
    const documentHost = cell.ownerDocument;
    const span = (name: string, text: string): HTMLSpanElement => {
        const element = documentHost.createElement("span");
        element.setAttribute("data-part", name);
        element.textContent = text;
        return element;
    };
    const price = span("price", content?.price ?? "");
    const change = span("change", content?.change?.text ?? "");
    const amount = span("amount", "");
    amount.append(price, change);
    if (content === null) {
        price.append(span("placeholder", ""));
    } else {
        amount.setAttribute("role", "img");
        amount.setAttribute("aria-label", content.spoken);
        if (content.tip !== "") {
            amount.setAttribute(TEXT_TOOLTIP_TRIGGER_ATTRIBUTE, content.tip);
            amount.setAttribute(TEXT_TOOLTIP_DELAY_ATTRIBUTE, "");
        }
        if (content.change?.tone !== undefined) {
            change.setAttribute("data-tone", content.change.tone);
        }
    }
    cell.replaceChildren(amount);
}

function renderTrend(
    frame: Frame,
    state: PriceComparisonRenderState,
    layout: PriceLayout,
    facilities: readonly PriceFacility[]
): void {
    const { axis, choices, comparison, today } = state;
    const documentHost = frame.plot.ownerDocument;
    const message = describeMissingTrend(state);
    const isDrawable = comparison !== null && message === null;
    const showsValues = isDrawable && state.showsValues;
    setText(frame.caption, isDrawable && !showsValues
        ? `横軸は${axis === "date" ? "価格を記録した日" : "宿泊の何日前"}`
        : "");
    frame.values.disabled = !isDrawable;
    frame.values.style.visibility = isDrawable ? "" : "hidden";
    setText(frame.values, showsValues ? "グラフで見る" : "表で見る");

    const inputs = JSON.stringify([
        layout.chartWidth, layout.chartHeight, choices.guestCount, choices.mealType, choices.roomType, message, showsValues, today
    ]);
    if (frame.drawn === inputs && frame.drawnComparison === comparison) {
        return;
    }
    const keepsScroll = frame.plot.querySelector("table") !== null && showsValues;
    const { scrollLeft, scrollTop } = frame.plot;
    frame.drawn = inputs;
    frame.drawnComparison = comparison;
    frame.chart = null;
    frame.plot.setAttribute("data-view", showsValues ? "values" : isDrawable ? "chart" : "message");
    if (comparison === null || message !== null) {
        frame.plot.textContent = message;
        return;
    }
    if (showsValues) {
        frame.plot.replaceChildren(createPriceTable(documentHost, comparison, facilities, state));
        if (keepsScroll) {
            frame.plot.scrollTo(scrollLeft, scrollTop);
        }
        return;
    }
    const hadFocus = frame.plot.contains(documentHost.activeElement);
    frame.chart = createPriceChart(documentHost, {
        axis,
        comparison,
        guestCount: choices.guestCount,
        height: layout.chartHeight,
        today,
        width: layout.chartWidth
    });
    frame.plot.replaceChildren(frame.chart.element);
    if (hadFocus) {
        frame.plot.querySelector<HTMLElement>("[tabindex]")?.focus({ preventScroll: true });
    }
}

/** Null when there is something to draw, empty while it is still on its way. */
function describeMissingTrend({ choices, comparison, pending }: PriceComparisonRenderState): string | null {
    const days = comparison?.days ?? [];
    if (comparison !== null && days.length >= 2) {
        const hasPrices = days.some((day) => comparison.facilities.some((facility) => (
            comparison.read(choices.guestCount, facility.id, day) !== null
        )));
        return hasPrices ? null : pending ? "" : `${choices.guestCount}名の価格はありません。`;
    }
    return pending ? "" : "2日分の価格がそろうと、推移を表示します。";
}

/** The own hotel stays next to the days, and the others follow in the order of the list. */
function createPriceTable(
    documentHost: Document,
    comparison: PriceComparison,
    facilities: readonly PriceFacility[],
    { axis, choices, today }: PriceComparisonRenderState
): HTMLTableElement {
    const columns = [
        ...facilities.filter((facility) => facility.id === OWN_FACILITY_ID),
        ...facilities.filter((facility) => facility.id !== OWN_FACILITY_ID)
    ];
    const nameDay = (day: PriceDay): string => {
        const date = day.date === today ? "今日" : formatMonthDay(day.date);
        return axis === "date" ? date : `${day.daysBeforeStay === 0 ? "当日" : `${day.daysBeforeStay}日前`}（${date}）`;
    };
    return createValueTable(
        documentHost,
        [axis === "date" ? "記録した日" : "宿泊の何日前", ...columns.map((facility) => facility.name)],
        [...comparison.days].reverse().map((day): readonly CellContent[] => [
            { text: nameDay(day) },
            ...columns.map((facility): CellContent => {
                const entry = comparison.read(choices.guestCount, facility.id, day);
                const tip = entry === null ? "" : describeSource(entry, choices);
                return {
                    text: entry === null ? MISSING_VALUE : formatPrice(entry.price),
                    ...(tip === "" ? {} : { tip })
                };
            })
        ])
    );
}

function showHighlight(frame: Frame): void {
    const highlightedId = frame.hoveredId ?? frame.pickedId;
    for (const { element, facilityId } of frame.rows.values()) {
        element.toggleAttribute("data-highlighted", facilityId !== null && facilityId === highlightedId);
    }
    frame.chart?.highlight(highlightedId);
}

/** The chosen name stays in the list even when this stay date has no such price. */
function fillSelect(select: HTMLSelectElement, all: string, names: readonly string[], selected: string | null): void {
    const options = [
        { text: all, value: "" },
        ...[...names, ...(selected === null || names.includes(selected) ? [] : [selected])].map((name) => ({ text: name, value: name }))
    ];
    if (options.length !== select.options.length || options.some(({ value }, index) => select.options[index]?.value !== value)) {
        select.replaceChildren(...options.map(({ text, value }) => {
            const option = select.ownerDocument.createElement("option");
            option.value = value;
            option.textContent = text;
            return option;
        }));
    }
    select.value = selected ?? "";
}

function setText(element: HTMLElement, text: string): void {
    if (element.textContent !== text) {
        element.textContent = text;
    }
}

function getPriceComparisonStyles(root: string): string {
    const part = (name: string): string => `${root} [data-part="${name}"]`;
    return `
${root}, ${root} * { box-sizing: border-box; }
/* In a standard grid a wide table would otherwise widen the whole block. */
${root} {
    display: block; min-width: 0; max-width: 100%; margin: 0; padding: 0; color: ${NEXT_UI.ink}; font-family: inherit; font-size: 14px; line-height: 20px;
}
${root} [hidden] { display: none !important; }
${root} :is(h3, p, strong) { margin: 0; font: inherit; }
${root} button {
    margin: 0; padding: 0; border: 0; background: transparent; color: inherit;
    font: inherit; letter-spacing: inherit; cursor: pointer;
}
${root} :is(button, select):focus-visible { outline: 2px solid ${NEXT_UI.accent}; outline-offset: 1px; }
${root} :is([data-part="head-main"], [data-part="head-side"]) {
    display: flex; align-items: center; justify-content: space-between; gap: 8px 16px; min-width: 0;
    height: ${NEXT_UI.controlHeight}px; margin-bottom: 8px;
}
${root}[data-layout="side"] :is([data-part="head"], [data-part="body"]) {
    display: grid; grid-template-columns: var(--ra-next-price-list) minmax(0, 1fr); column-gap: ${COLUMN_GAP}px;
}
${root}[data-layout="stacked"] [data-part="head-side"] { justify-content: flex-end; margin-bottom: 4px; }
${root}[data-narrow] [data-part="head-main"] { flex-wrap: wrap; height: ${NEXT_UI.controlHeight * 2 + 8}px; }
${part("heading")} { display: flex; flex: none; align-items: baseline; gap: 8px; white-space: nowrap; }
${root} :is([data-part="title"], [data-part="guest"]) { font-size: 16px; font-weight: 600; }
${root} :is([data-part="unit"], [data-part="caption"]) { color: ${NEXT_UI.sub}; font-size: 12px; }
${part("filters")} { display: flex; flex: none; gap: 8px; }
${root} select {
    width: 128px; height: ${NEXT_UI.controlHeight}px; padding: 0 8px; border: 1px solid ${NEXT_UI.line};
    border-radius: ${NEXT_UI.radius}px; background: #fff; color: inherit; font: inherit; appearance: auto;
}
${root} select[${PRICE_ROOM_ATTRIBUTE}] { width: 168px; }
${root} :is([data-part="list"], [data-part="trend"]) { min-width: 0; }
${part("prices")} { width: 100%; margin: 0; border-collapse: separate; border-spacing: 0; }
${part("prices")} :is(th, td) {
    height: ${ROW_HEIGHT}px; padding: 0; border: 0; border-bottom: 1px solid ${NEXT_UI.lineSoft}; background: transparent;
    font-size: 14px; font-weight: 400; text-align: right; vertical-align: middle; white-space: nowrap;
}
${part("prices")} thead th { height: ${TABLE_HEAD_HEIGHT}px; border-bottom-color: ${NEXT_UI.line}; }
/* The numbers take what they need, and the names share the rest. */
${part("prices")} :is(th[scope="row"], [data-part="order"]) { width: 100%; max-width: 0; overflow: hidden; text-align: left; }
${part("order")} { color: ${NEXT_UI.sub}; font-size: 12px !important; text-overflow: ellipsis; }
${part("guest-button")} { width: 100%; height: ${TABLE_HEAD_HEIGHT - 1}px; padding: 0 8px; color: ${NEXT_UI.accentText}; text-align: right; }
${part("prices")} tbody tr[${PRICE_FACILITY_ATTRIBUTE}] { cursor: pointer; }
${part("prices")} tbody tr:is([data-picked], [data-highlighted]) > * { background: #F5F7F9; }
${part("prices")} tr > [data-chosen] { background: ${NEXT_UI.selected} !important; }
${part("name")} {
    display: flex; align-items: center; gap: 8px; width: 100%; height: ${ROW_HEIGHT - 1}px; padding-right: 12px; text-align: left;
}
${root} button[data-part="name"] { color: ${NEXT_UI.accentText}; }
${root} button[data-part="name"]:focus-visible { outline-offset: -2px; }
${part("name")} > svg { flex: none; color: #8A97A4; stroke-width: 1.5; }
${root} tr[data-highlighted] [data-part="name"] > svg { color: #3D4853; stroke-width: 2.5; }
${root} tr[data-own] [data-part="name"] > svg { color: ${NEXT_UI.accent}; stroke-width: 3; }
${root} tr[data-own] :is([data-part="name-text"], [data-part="price"]) { font-weight: 600; }
${part("name-text")} { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
${part("amount")} {
    display: flex; align-items: baseline; justify-content: flex-end; gap: 4px; padding: 0 8px 0 4px; font-variant-numeric: tabular-nums;
}
${part("price")} { min-width: 48px; }
${part("change")} { min-width: 40px; font-size: 12px; }
${root}[data-tight] td:not([data-chosen]) [data-part="change"] { display: none; }
${root}[data-narrow] [data-part="prices"] tbody :is(th, td) { height: ${TWO_LINE_ROW_HEIGHT}px; }
${root}[data-narrow] [data-part="name"] { height: ${TWO_LINE_ROW_HEIGHT - 1}px; padding-right: 4px; }
${root}[data-narrow] [data-part="amount"] { flex-direction: column; align-items: flex-end; gap: 0; line-height: 18px; }
${root}[data-narrow] [data-part="change"] { min-width: 0; line-height: 16px; }
${root}[data-narrow] [data-part="change"]:empty { display: none; }
${part("notice")} {
    height: ${NOTICE_HEIGHT}px; overflow: hidden; color: ${NEXT_UI.notableText}; font-size: 12px; line-height: ${NOTICE_HEIGHT}px;
}
${root}[data-narrow] [data-part="notice"] { height: ${NOTICE_HEIGHT * 2}px; }
${root}[data-layout="stacked"] [data-part="guest"] { display: block; height: ${TITLE_HEIGHT}px; line-height: ${TITLE_HEIGHT}px; }
${part("plot")}[data-view="message"] {
    display: grid; place-items: center; padding: 0 16px; border-radius: ${NEXT_UI.radius}px; background: #F5F7F9; text-align: center;
}
${part("plot")}[data-view="values"] { overflow: auto; overscroll-behavior: contain; }
${part("plot")} table { min-width: 100%; margin: 0; border-collapse: separate; border-spacing: 0; font-variant-numeric: tabular-nums; }
${part("plot")} :is(th, td) {
    max-width: 128px; height: 32px; padding: 0 8px; overflow: hidden; border: 0; border-bottom: 1px solid ${NEXT_UI.lineSoft};
    background: #fff; font-size: 14px; font-weight: 400; text-align: right; text-overflow: ellipsis; vertical-align: middle; white-space: nowrap;
}
${part("plot")} thead th { position: sticky; top: 0; z-index: 1; height: 28px; border-bottom-color: ${NEXT_UI.line}; color: ${NEXT_UI.sub}; font-size: 12px; }
${part("plot")} :is(th, td):first-child { max-width: none; padding-left: 0; text-align: left; }
${part("foot")} { display: flex; align-items: center; justify-content: space-between; height: ${FOOT_HEIGHT}px; }
${part("values")} { color: ${NEXT_UI.accentText}; white-space: nowrap; }
${part("values")}:hover { text-decoration: underline; }
${part("empty")} {
    display: grid; grid-column: 1 / -1; place-items: center; height: 100%; padding: 0 16px;
    border-radius: ${NEXT_UI.radius}px; background: #F5F7F9; text-align: center;
}
${getChoiceButtonStyles(root, 88)}
${getTableCellStyles(root)}
${getPriceChartStyles(root)}
${getTextTooltipStyles(root)}
`;
}
