import { shiftDate, type CurveSegment } from "../../curveCore";
import type { AdjustmentReviewDirection } from "../adjustmentReview/adjustmentReviewModel";
import { MISSING_VALUE, NEXT_UI } from "../ui/designTokens";
import {
    attachTextTooltip,
    getTextTooltipStyles,
    TEXT_TOOLTIP_TRIGGER_ATTRIBUTE
} from "../ui/textTooltip";
import type {
    BookingCurveReferenceViewModel,
    BookingCurveReferenceVisibility
} from "./bookingCurveReferenceModel";
import {
    BOOKING_CURVE_REFERENCE_VISIBILITY_ATTRIBUTE,
    createBookingCurveChart,
    createBookingCurveLineSample,
    createBookingCurveValueTable,
    getBookingCurveChartStyles
} from "./bookingCurveReferenceView";
import {
    resolveSalesSettingReferenceGap,
    type SalesSettingClassicRankSummary,
    type SalesSettingRoomRow
} from "./salesSettingClassicModel";

export const SALES_SETTING_CLASSIC_ROOT_ATTRIBUTE = "data-ra-next-sales-setting-classic-root";
export const SALES_SETTING_CLASSIC_STYLE_ATTRIBUTE = "data-ra-next-sales-setting-classic-style";
export const SALES_SETTING_JUMP_ATTRIBUTE = "data-ra-next-sales-setting-jump";
export const SALES_SETTING_ROOM_ATTRIBUTE = "data-ra-next-sales-setting-room";
export const SALES_SETTING_SEGMENT_ATTRIBUTE = "data-ra-next-sales-setting-segment";
export const SALES_SETTING_VALUES_ATTRIBUTE = "data-ra-next-sales-setting-values";
const OVERVIEW_ATTRIBUTE = "data-ra-next-sales-setting-overview";

/** The narrowest list that shows every column. A wide page gives the rest to the room names. */
const MINIMUM_LIST_WIDTH = 618;
const MAXIMUM_LIST_WIDTH = 700;
const LIST_SHARE = 0.45;
const COLUMN_GAP = 24;
const MINIMUM_CURVE_WIDTH = 340;
const COMPACT_CURVE_WIDTH = 560;
const CURVE_HEIGHT = 240;
const PACE_HELP = "調整の前の7日間と、後の7日間に増えた個人予約の室数です。";
const SEGMENTS: readonly { label: string; value: CurveSegment }[] = [
    { label: "全体", value: "all" },
    { label: "個人", value: "transient" },
    { label: "団体", value: "group" }
];
const REFERENCES = [
    { help: "直近90日の同じ曜日の平均です。新しい日ほど重く数えます。", id: "recent", label: "直近型" },
    { help: "前年と2年前の、同じ月の同じ曜日の平均です。", id: "seasonal", label: "季節型" }
] as const;

type ReferenceId = typeof REFERENCES[number]["id"];

export interface SalesSettingClassicNativeCard {
    cardElement: HTMLElement;
    roomLabel: string;
    scopeKey: string;
}

export interface SalesSettingLayout {
    compact: boolean;
    curveWidth: number;
    /** Null when the curve is placed below the list. */
    listWidth: number | null;
}

export interface SalesSettingClassicRenderState {
    canJump: boolean;
    /** False until the room types are known. The names then only reserve their rows. */
    canSelect: boolean;
    curve: BookingCurveReferenceViewModel | null;
    layout: SalesSettingLayout;
    notice: string | null;
    /** Scopes whose rooms are still being fetched. */
    pendingScopes: ReadonlySet<string>;
    rankPending: boolean;
    rankUnavailable: boolean;
    referencePending: boolean;
    rows: readonly SalesSettingRoomRow[];
    segment: CurveSegment;
    selectedScopeKey: string;
    showsValues: boolean;
    status: "loading" | "ready";
    visibility: BookingCurveReferenceVisibility;
}

interface CellContent {
    notable?: boolean;
    pending?: boolean;
    text: string;
    tip?: string;
    tone?: "decrease" | "increase";
}

interface CurveInputs {
    compact: boolean;
    curve: BookingCurveReferenceViewModel | null;
    curveWidth: number;
    pending: boolean;
    recent: boolean;
    seasonal: boolean;
    segment: CurveSegment;
    showsValues: boolean;
}

interface OverviewFrame {
    curveBody: HTMLElement;
    curveInputs: CurveInputs | null;
    currentRooms: HTMLElement;
    currentSample: HTMLElement;
    heading: HTMLElement;
    jump: HTMLButtonElement;
    notice: HTMLElement;
    overview: HTMLElement;
    references: Record<ReferenceId, { button: HTMLButtonElement; label: HTMLElement }>;
    rowKeys: string;
    segmentHeader: HTMLElement;
    segments: readonly HTMLButtonElement[];
    tableBody: HTMLTableSectionElement;
    values: HTMLButtonElement;
}

const frames = new WeakMap<HTMLElement, OverviewFrame>();
const cellSignatures = new WeakMap<HTMLElement, string>();

export function resolveSalesSettingLayout(containerWidth: number): SalesSettingLayout {
    const listWidth = containerWidth < MINIMUM_LIST_WIDTH + COLUMN_GAP + MINIMUM_CURVE_WIDTH
        ? null
        : Math.min(MAXIMUM_LIST_WIDTH, Math.max(MINIMUM_LIST_WIDTH, Math.round(containerWidth * LIST_SHARE)));
    const curveWidth = Math.max(
        280,
        Math.floor(listWidth === null ? containerWidth : containerWidth - listWidth - COLUMN_GAP)
    );
    return { compact: curveWidth < COMPACT_CURVE_WIDTH, curveWidth, listWidth };
}

export function createSalesSettingClassicRoot(documentHost: Document): HTMLElement {
    const root = documentHost.createElement("div");
    root.setAttribute(SALES_SETTING_CLASSIC_ROOT_ATTRIBUTE, "");
    return root;
}

export function ensureSalesSettingClassicStyles(documentHost: Document): void {
    if (documentHost.querySelector(`[${SALES_SETTING_CLASSIC_STYLE_ATTRIBUTE}]`) !== null) {
        return;
    }
    const style = documentHost.createElement("style");
    style.setAttribute(SALES_SETTING_CLASSIC_STYLE_ATTRIBUTE, "");
    style.textContent = getSalesSettingClassicStyles();
    documentHost.head.append(style);
}

export function removeSalesSettingClassicArtifacts(documentHost: Document): void {
    for (const element of documentHost.querySelectorAll([
        `[${SALES_SETTING_CLASSIC_ROOT_ATTRIBUTE}]`,
        `[${SALES_SETTING_CLASSIC_STYLE_ATTRIBUTE}]`
    ].join(", "))) {
        element.remove();
    }
}

/** Updates the existing elements in place, so focus, scroll position and the standard cards below stay put. */
export function renderSalesSettingClassic(
    root: HTMLElement,
    state: SalesSettingClassicRenderState
): void {
    const frame = frames.get(root) ?? createFrame(root);
    setAttribute(root, "data-ra-next-sales-setting-classic-state", state.status);
    const { listWidth } = state.layout;
    setAttribute(frame.overview, "data-layout", listWidth === null ? "stacked" : "side");
    frame.overview.style.gridTemplateColumns = listWidth === null ? "" : `${listWidth}px minmax(0, 1fr)`;
    setAttribute(frame.overview, "aria-busy", String(state.status === "loading"));
    setText(frame.notice, state.notice ?? "");
    for (const button of frame.segments) {
        setAttribute(
            button,
            "aria-pressed",
            String(button.getAttribute(SALES_SETTING_SEGMENT_ATTRIBUTE) === state.segment)
        );
    }
    // For all bookings the count is already in the total column, so this column stays empty.
    setText(frame.segmentHeader, state.segment === "all"
        ? ""
        : SEGMENTS.find((item) => item.value === state.segment)?.label ?? "");
    renderRows(frame, state);
    renderCurve(frame, state);
}

function createFrame(root: HTMLElement): OverviewFrame {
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
    const button = (name: string, label: string): HTMLButtonElement => {
        const element = part("button", name, label);
        element.type = "button";
        return element;
    };

    const segments = SEGMENTS.map(({ label, value }) => {
        const element = button("segment", label);
        element.setAttribute(SALES_SETTING_SEGMENT_ATTRIBUTE, value);
        return element;
    });
    const segmentGroup = part("div", "segments", ...segments);
    segmentGroup.setAttribute("role", "group");
    segmentGroup.setAttribute("aria-label", "予約の区分");
    const notice = part("p", "notice");
    notice.setAttribute("role", "status");

    const segmentHeader = documentHost.createElement("span");
    const headerRow = documentHost.createElement("tr");
    for (const [name, content, help] of [
        ["room", "部屋タイプ", null],
        ["total", "販売室数", null],
        ["count", segmentHeader, null],
        ["day", "1日", null],
        ["week", "7日", null],
        ["month", "30日", null],
        ["elapsed", "前回調整", null],
        ["rank", "ランク", null],
        ["pace", "前後7日の予約", PACE_HELP]
    ] as const) {
        const cell = part("th", name);
        cell.scope = "col";
        if (help === null) {
            cell.append(content);
        } else {
            const term = part("span", "term", content);
            term.tabIndex = 0;
            term.setAttribute(TEXT_TOOLTIP_TRIGGER_ATTRIBUTE, help);
            term.setAttribute("aria-label", `${String(content)}。${help}`);
            cell.append(term);
        }
        headerRow.append(cell);
    }
    const tableHead = documentHost.createElement("thead");
    tableHead.append(headerRow);
    const tableBody = documentHost.createElement("tbody");
    tableBody.addEventListener("pointerover", explainCutName);
    tableBody.addEventListener("focusin", explainCutName);
    const table = part("table", "rooms", tableHead, tableBody);
    table.setAttribute("aria-label", "部屋タイプ別の予約と調整");

    const heading = part("h3", "heading");
    const jump = button("jump", "設定へ移動");
    jump.setAttribute(SALES_SETTING_JUMP_ATTRIBUTE, "");
    const currentSample = part("span", "sample");
    const currentRooms = documentHost.createElement("span");
    const references = Object.fromEntries(REFERENCES.map(({ help, id }) => {
        const label = documentHost.createElement("span");
        const element = button("reference", "");
        element.append(createBookingCurveLineSample(documentHost, id, "all"), label);
        element.setAttribute(BOOKING_CURVE_REFERENCE_VISIBILITY_ATTRIBUTE, id);
        element.setAttribute(TEXT_TOOLTIP_TRIGGER_ATTRIBUTE, help);
        return [id, { button: element, label }];
    })) as OverviewFrame["references"];
    const curveBody = part("div", "body");
    const values = button("values", "表で見る");
    values.setAttribute(SALES_SETTING_VALUES_ATTRIBUTE, "");

    const overview = part(
        "section",
        "overview",
        part(
            "div",
            "list",
            part("div", "list-head", segmentGroup, notice),
            part("div", "table-wrap", table)
        ),
        part(
            "div",
            "curve",
            part(
                "div",
                "curve-head",
                part("div", "title", heading, jump),
                part("div", "current", currentSample, currentRooms),
                part("div", "references", references.recent.button, references.seasonal.button)
            ),
            curveBody,
            part("div", "curve-foot", values)
        )
    );
    overview.setAttribute(OVERVIEW_ATTRIBUTE, "");
    overview.setAttribute("aria-label", "部屋タイプ別の予約");
    attachTextTooltip(overview);
    root.replaceChildren(overview);
    const frame: OverviewFrame = {
        curveBody,
        curveInputs: null,
        currentRooms,
        currentSample,
        heading,
        jump,
        notice,
        overview,
        references,
        rowKeys: "",
        segmentHeader,
        segments,
        tableBody,
        values
    };
    frames.set(root, frame);
    return frame;
}

function renderRows(frame: OverviewFrame, state: SalesSettingClassicRenderState): void {
    const documentHost = frame.overview.ownerDocument;
    const rowKeys = JSON.stringify(state.rows.map((row) => [row.scopeKey, row.label]));
    if (rowKeys !== frame.rowKeys) {
        frame.rowKeys = rowKeys;
        frame.tableBody.replaceChildren(...state.rows.map((row) => createRow(documentHost, row)));
    }
    for (const [index, row] of state.rows.entries()) {
        const element = frame.tableBody.rows[index];
        if (element === undefined) {
            continue;
        }
        const selected = row.scopeKey === state.selectedScopeKey;
        setAttribute(element, "data-selected", String(selected));
        const [nameCell, ...cells] = Array.from(element.cells);
        const nameButton = nameCell?.querySelector("button") ?? null;
        if (nameButton !== null) {
            setAttribute(nameButton, "aria-pressed", String(selected));
            nameButton.disabled = !state.canSelect;
        }
        const contents = describeRow(row, state);
        for (const [position, cell] of cells.entries()) {
            const content = contents[position];
            if (content !== undefined) {
                setCell(cell, content);
            }
        }
    }
}

/** Only a name that is cut needs its full text. This depends on the page width, so it is decided on demand. */
function explainCutName(event: Event): void {
    const name = event.target instanceof Element ? event.target.closest("button") : null;
    if (name === null) {
        return;
    }
    if (name.scrollWidth > name.clientWidth) {
        name.setAttribute(TEXT_TOOLTIP_TRIGGER_ATTRIBUTE, name.textContent);
    } else {
        name.removeAttribute(TEXT_TOOLTIP_TRIGGER_ATTRIBUTE);
    }
}

function createRow(documentHost: Document, row: SalesSettingRoomRow): HTMLTableRowElement {
    const element = documentHost.createElement("tr");
    element.setAttribute(SALES_SETTING_ROOM_ATTRIBUTE, row.scopeKey);
    const nameCell = documentHost.createElement("th");
    nameCell.scope = "row";
    const name = documentHost.createElement("button");
    name.type = "button";
    name.textContent = row.label;
    nameCell.append(name);
    element.append(nameCell);
    for (const part of ["total", "count", "day", "week", "month", "elapsed", "rank", "pace"]) {
        const cell = documentHost.createElement("td");
        cell.setAttribute("data-part", part);
        element.append(cell);
    }
    return element;
}

function describeRow(row: SalesSettingRoomRow, state: SalesSettingClassicRenderState): CellContent[] {
    const pending = state.pendingScopes.has(row.scopeKey);
    const value = (text: string | null): CellContent => (
        text === null ? { pending, text: pending ? "" : MISSING_VALUE } : { text }
    );
    return [
        value(row.totalRooms === null || row.capacityRooms === null
            ? null
            : `${formatNumber(row.totalRooms)}/${formatNumber(row.capacityRooms)}`),
        state.segment === "all"
            ? { text: "" }
            : value(row.segmentRooms === null ? null : formatNumber(row.segmentRooms)),
        ...row.changes.map((change) => change === null ? value(null) : describeChange(change)),
        ...describeAdjustment(row, state, pending)
    ];
}

function describeChange(change: number): CellContent {
    const text = formatSigned(change);
    return change === 0 ? { text } : { text, tone: change > 0 ? "increase" : "decrease" };
}

function describeAdjustment(
    row: SalesSettingRoomRow,
    state: SalesSettingClassicRenderState,
    pending: boolean
): CellContent[] {
    if (row.scopeKey === "hotel") {
        return [{ text: "" }, { text: "" }, { text: "" }];
    }
    if (row.rank === null) {
        if (state.rankPending) {
            return [{ pending: true, text: "" }, { pending: true, text: "" }, { pending: true, text: "" }];
        }
        const text = state.rankUnavailable ? MISSING_VALUE : "";
        return [{ text }, { text }, { text }];
    }
    return [
        { text: formatElapsed(row.rank.daysAgo) },
        { text: formatRankChange(row.rank) },
        row.rank.observation === null && pending
            ? { pending: true, text: "" }
            : describePace(row.rank)
    ];
}

/** States the two counts. Only a result against the direction of the change is marked. */
export function describePace(
    rank: Pick<SalesSettingClassicRankSummary, "direction" | "intentAssessment" | "observation" | "settledDate">
): CellContent {
    const { observation } = rank;
    if (observation === null) {
        return { text: MISSING_VALUE, tip: "予約の室数を取得できていません。" };
    }
    switch (observation.state) {
        case "ready": {
            const text = `${formatSigned(observation.beforePace)} → ${formatSigned(observation.afterPace)}`;
            if (rank.intentAssessment.state !== "opposed") {
                return { text };
            }
            return {
                notable: true,
                text,
                tip: rank.direction === "raise"
                    ? "ランクを上げた後のほうが、個人予約が多く増えています。"
                    : "ランクを下げた後のほうが、個人予約の増え方が小さくなっています。"
            };
        }
        case "pending":
            return {
                text: MISSING_VALUE,
                tip: `調整から7日たつ${rank.settledDate === null ? "と" : `${formatMonthDay(rank.settledDate)}に`}出ます。`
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

function renderCurve(frame: OverviewFrame, state: SalesSettingClassicRenderState): void {
    const documentHost = frame.overview.ownerDocument;
    const { curve, segment } = state;
    const pending = state.pendingScopes.has(state.selectedScopeKey);
    setText(frame.heading, state.rows.find((row) => row.scopeKey === state.selectedScopeKey)?.label ?? "");
    // Hidden buttons keep their space, so nothing moves when they come back.
    setAvailable(frame.jump, state.canJump);
    setAvailable(frame.values, curve !== null);

    const currentRooms = curve?.currentSummary[segment].currentValue ?? null;
    setText(frame.currentRooms, currentRooms === null
        ? `現在 ${pending ? "" : MISSING_VALUE}`
        : `現在 ${formatNumber(currentRooms)}室`);
    if (frame.currentSample.getAttribute("data-segment") !== segment) {
        frame.currentSample.setAttribute("data-segment", segment);
        frame.currentSample.replaceChildren(createBookingCurveLineSample(documentHost, "current", segment));
    }
    for (const { help, id, label } of REFERENCES) {
        const { button, label: element } = frame.references[id];
        const text = formatReferenceGap(
            label,
            curve === null ? null : resolveSalesSettingReferenceGap(curve, segment, id),
            state.referencePending || pending
        );
        setText(element, text);
        setAttribute(button, "aria-pressed", String(state.visibility[id]));
        setAttribute(button, "aria-label", `${text}。${help}`);
    }
    setText(frame.values, state.showsValues ? "グラフで見る" : "表で見る");

    const inputs: CurveInputs = {
        compact: state.layout.compact,
        curve,
        curveWidth: state.layout.curveWidth,
        pending,
        recent: state.visibility.recent,
        seasonal: state.visibility.seasonal,
        segment,
        showsValues: state.showsValues
    };
    if (frame.curveInputs !== null && hasSameInputs(frame.curveInputs, inputs)) {
        return;
    }
    const keepsScroll = frame.curveInputs?.showsValues === true && inputs.showsValues;
    const scrollTop = keepsScroll ? frame.curveBody.scrollTop : 0;
    frame.curveInputs = inputs;
    setAttribute(frame.curveBody, "data-view", inputs.showsValues ? "values" : "chart");
    frame.curveBody.replaceChildren(...createCurveBody(documentHost, inputs));
    frame.curveBody.scrollTop = scrollTop;
}

function hasSameInputs(previous: CurveInputs, next: CurveInputs): boolean {
    return (Object.keys(next) as (keyof CurveInputs)[]).every((key) => previous[key] === next[key]);
}

function createCurveBody(documentHost: Document, inputs: CurveInputs): Node[] {
    const { curve, segment } = inputs;
    const panel = curve?.panels.find((item) => item.segment === segment);
    if (curve === null || panel === undefined) {
        const message = documentHost.createElement("p");
        message.setAttribute("data-part", "empty");
        message.textContent = inputs.pending ? "" : "予約の室数を取得できていません。";
        return [message];
    }
    if (!inputs.showsValues) {
        return [createBookingCurveChart(documentHost, {
            compact: inputs.compact,
            height: CURVE_HEIGHT,
            panel,
            viewModel: {
                capacityRooms: curve.capacityRooms,
                scope: curve.scope,
                visibility: { recent: inputs.recent, seasonal: inputs.seasonal }
            },
            width: inputs.curveWidth
        })];
    }
    const adjustments = createAdjustmentTable(documentHost, curve);
    return [
        ...(adjustments === null ? [] : [adjustments]),
        createBookingCurveValueTable(documentHost, panel, inputs, "宿泊日まで")
    ];
}

function createAdjustmentTable(
    documentHost: Document,
    curve: BookingCurveReferenceViewModel
): HTMLTableElement | null {
    if (curve.adjustmentReviewEvents.length === 0) {
        return null;
    }
    const table = documentHost.createElement("table");
    const head = documentHost.createElement("thead");
    const headRow = documentHost.createElement("tr");
    for (const label of ["調整日", "宿泊日まで", "ランク", "前後7日の予約"]) {
        const cell = documentHost.createElement("th");
        cell.scope = "col";
        cell.textContent = label;
        headRow.append(cell);
    }
    head.append(headRow);
    const body = documentHost.createElement("tbody");
    for (const event of curve.adjustmentReviewEvents) {
        const row = documentHost.createElement("tr");
        for (const content of [
            { text: formatMonthDay(event.reflectedDate) },
            { text: `${event.daysBeforeStay}日` },
            { text: formatRankChange(event) },
            describePace({
                direction: event.direction,
                intentAssessment: event.intentAssessments[7],
                observation: event.observations[7],
                settledDate: shiftDate(event.reflectedDate, 7)
            })
        ]) {
            const cell = documentHost.createElement("td");
            setCell(cell, content);
            row.append(cell);
        }
        body.append(row);
    }
    table.append(head, body);
    return table;
}

function setCell(cell: HTMLElement, content: CellContent): void {
    const signature = JSON.stringify(content);
    if (cellSignatures.get(cell) === signature) {
        return;
    }
    cellSignatures.set(cell, signature);
    if (content.tone === undefined) {
        cell.removeAttribute("data-tone");
    } else {
        cell.setAttribute("data-tone", content.tone);
    }
    const documentHost = cell.ownerDocument;
    if (content.pending === true) {
        const placeholder = documentHost.createElement("i");
        placeholder.setAttribute("data-part", "placeholder");
        cell.replaceChildren(placeholder);
        return;
    }
    if (content.tip === undefined) {
        cell.textContent = content.text;
        return;
    }
    const value = documentHost.createElement("span");
    value.setAttribute("data-part", content.notable === true ? "notable" : "value");
    value.setAttribute(TEXT_TOOLTIP_TRIGGER_ATTRIBUTE, content.tip);
    // A generic element cannot carry a name, so the pair is exposed as one labelled image of text.
    value.setAttribute("role", "img");
    value.setAttribute("aria-label", content.text === MISSING_VALUE ? content.tip : `${content.text}。${content.tip}`);
    value.textContent = content.text;
    cell.replaceChildren(value);
}

function setText(element: HTMLElement, text: string): void {
    if (element.textContent !== text) {
        element.textContent = text;
    }
}

function setAvailable(button: HTMLButtonElement, available: boolean): void {
    button.disabled = !available;
    button.style.visibility = available ? "" : "hidden";
}

function setAttribute(element: HTMLElement, name: string, value: string): void {
    if (element.getAttribute(name) !== value) {
        element.setAttribute(name, value);
    }
}

function formatNumber(value: number): string {
    return value.toLocaleString("ja-JP", { maximumFractionDigits: 1 });
}

function formatSigned(value: number): string {
    return `${value > 0 ? "+" : ""}${formatNumber(value)}`;
}

function formatElapsed(daysAgo: number | null): string {
    return daysAgo === null ? MISSING_VALUE : daysAgo === 0 ? "今日" : `${daysAgo}日前`;
}

function formatRankChange(rank: {
    afterRankName: string | null;
    beforeRankName: string | null;
    direction: AdjustmentReviewDirection;
}): string {
    const names = rank.beforeRankName !== null && rank.afterRankName !== null
        ? `${rank.beforeRankName}→${rank.afterRankName}`
        : rank.afterRankName ?? rank.beforeRankName ?? MISSING_VALUE;
    return rank.direction === "unknown" ? names : `${names} ${rank.direction === "raise" ? "上げ" : "下げ"}`;
}

function formatReferenceGap(label: string, gap: number | null, pending: boolean): string {
    if (pending) {
        return label;
    }
    if (gap === null) {
        return `${label} ${MISSING_VALUE}`;
    }
    const size = Math.abs(gap).toFixed(1);
    return size === "0.0" ? `${label}と同じ` : `${label}より ${gap > 0 ? "+" : "-"}${size}`;
}

function formatMonthDay(value: string): string {
    const compact = value.replaceAll("-", "");
    return /^\d{8}$/u.test(compact)
        ? `${Number(compact.slice(4, 6))}/${Number(compact.slice(6, 8))}`
        : value;
}

function getSalesSettingClassicStyles(): string {
    const root = `[${OVERVIEW_ATTRIBUTE}]`;
    const part = (name: string): string => `${root} [data-part="${name}"]`;
    return `
[${SALES_SETTING_CLASSIC_ROOT_ATTRIBUTE}] { display: contents; }
${root}, ${root} * { box-sizing: border-box; }
${root} {
    display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px ${COLUMN_GAP}px; align-items: start;
    margin: 0; padding: 16px 0 0; color: ${NEXT_UI.ink}; font-family: inherit; font-size: 14px; line-height: 20px;
}
${root} :is(h3, p) { margin: 0; font: inherit; }
${root} button {
    margin: 0; padding: 0; border: 0; background: transparent; color: inherit;
    font: inherit; letter-spacing: inherit; cursor: pointer;
}
${root} :is(button, [tabindex]):focus-visible { outline: 2px solid ${NEXT_UI.accent}; outline-offset: 1px; }
${part("list")}, ${part("curve")} { min-width: 0; }
${part("list-head")} {
    display: flex; align-items: center; justify-content: space-between; gap: 12px;
    height: ${NEXT_UI.controlHeight}px; margin-bottom: 8px;
}
${part("segments")} { display: flex; flex: none; }
${part("segment")} {
    width: 64px; height: ${NEXT_UI.controlHeight}px; margin-left: -1px; border: 1px solid ${NEXT_UI.line}; background: #fff;
}
${part("segment")}:first-child { margin-left: 0; border-radius: ${NEXT_UI.radius}px 0 0 ${NEXT_UI.radius}px; }
${part("segment")}:last-child { border-radius: 0 ${NEXT_UI.radius}px ${NEXT_UI.radius}px 0; }
${part("segment")}[aria-pressed="true"] {
    position: relative; border-color: ${NEXT_UI.accent}; background: ${NEXT_UI.selected}; color: ${NEXT_UI.accentText};
}
${part("notice")} { min-width: 0; color: ${NEXT_UI.notableText}; font-size: 12px; line-height: 16px; text-align: right; text-wrap: balance; }
${part("table-wrap")} { overflow-x: auto; overflow-y: hidden; }
${root} table { width: 100%; margin: 0; border-collapse: collapse; border-spacing: 0; table-layout: fixed; }
${root} :is(th, td) {
    height: 32px; padding: 0 5px; overflow: hidden; border: 0; border-bottom: 1px solid ${NEXT_UI.lineSoft};
    background: transparent; font-size: 14px; font-weight: 400; font-variant-numeric: tabular-nums;
    text-align: right; text-overflow: ellipsis; vertical-align: middle; white-space: nowrap;
}
${root} thead th { height: 28px; border-bottom-color: ${NEXT_UI.line}; color: ${NEXT_UI.sub}; font-size: 12px; }
${part("rooms")} { min-width: ${MINIMUM_LIST_WIDTH}px; }
${part("rooms")} tbody tr:not(:has(button:disabled)) { cursor: pointer; }
${part("rooms")} tbody tr:first-child > * { border-bottom-color: ${NEXT_UI.line}; }
${part("rooms")} tbody tr:not(:has(button:disabled), [data-selected="true"]):hover > * { background: #F5F7F9; }
${part("rooms")} tbody tr[data-selected="true"] > * { background: ${NEXT_UI.selected}; }
${root} :is(th[data-part="room"], tbody th[scope="row"], th[data-part="rank"], td[data-part="rank"]) { text-align: left; }
${root} tbody th[scope="row"] > button {
    display: block; width: 100%; height: 31px; overflow: hidden; color: ${NEXT_UI.accentText};
    text-align: left; text-overflow: ellipsis; white-space: nowrap;
}
${root} tbody th[scope="row"] > button:focus-visible { outline-offset: -2px; }
${root} tbody th[scope="row"] > button:disabled { color: inherit; cursor: default; }
${root}[data-layout="stacked"] th[data-part="room"] { width: 24%; }
/* Wide enough for "120/142", "+105", "163日前", "12→11 上げ" and "+13 → +15" in Meiryo, the widest font of the page. */
${root} th[data-part="total"] { width: 70px; }
${root} th[data-part="count"] { width: 38px; }
${root} :is(th[data-part="day"], th[data-part="week"]) { width: 40px; }
${root} th[data-part="month"] { width: 48px; }
${root} th[data-part="elapsed"] { width: 66px; }
${root} th[data-part="rank"] { width: 94px; }
${root} th[data-part="pace"] { width: 92px; }
${root} td[data-tone="increase"] { color: ${NEXT_UI.increase}; }
${root} td[data-tone="decrease"] { color: ${NEXT_UI.decrease}; }
${part("term")} { text-decoration: underline dotted; text-underline-offset: 3px; cursor: help; }
${part("notable")} {
    display: inline-block; margin-right: -4px; padding: 0 4px; border-radius: ${NEXT_UI.radius}px;
    background: ${NEXT_UI.notableBackground}; color: ${NEXT_UI.notableText}; line-height: 22px;
}
${part("placeholder")} {
    display: inline-block; width: 60%; height: 8px; border-radius: 2px; background: ${NEXT_UI.placeholder}; vertical-align: middle;
}
${part("curve-head")} {
    display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 12px; margin-bottom: 8px;
}
${part("title")} { display: flex; flex: 1 1 200px; align-items: center; gap: 12px; min-width: 0; height: ${NEXT_UI.controlHeight}px; }
${part("heading")} { min-width: 0; overflow: hidden; font-size: 16px; font-weight: 600; text-overflow: ellipsis; white-space: nowrap; }
${root} :is([data-part="jump"], [data-part="values"]) { flex: none; color: ${NEXT_UI.accentText}; white-space: nowrap; }
${root} :is([data-part="jump"], [data-part="values"]):hover { text-decoration: underline; }
${part("current")} { display: flex; flex: none; align-items: center; gap: 8px; min-width: 112px; font-weight: 600; white-space: nowrap; }
${part("sample")} { display: flex; flex: none; }
${part("references")} { display: flex; flex: none; gap: 8px; }
${part("reference")} {
    display: flex; align-items: center; gap: 8px; width: 164px; height: ${NEXT_UI.controlHeight}px; padding: 0 8px;
    border: 1px solid ${NEXT_UI.line}; border-radius: ${NEXT_UI.radius}px; background: #fff; white-space: nowrap;
}
${part("reference")} > svg { flex: none; }
${part("reference")}[aria-pressed="false"] { background: #F5F7F9; color: #6F6F6F; }
${part("reference")}[aria-pressed="false"] > svg { opacity: .25; }
${part("body")} { height: ${CURVE_HEIGHT}px; min-width: 0; }
${part("body")}[data-view="values"] { overflow: auto; overscroll-behavior: contain; }
${part("body")}[data-view="values"] table + table { margin-top: 16px; }
${part("body")} :is(th, td):first-child { text-align: left; }
${part("empty")} { display: grid; place-items: center; height: 100%; border-radius: ${NEXT_UI.radius}px; background: #F5F7F9; }
${part("curve-foot")} { display: flex; align-items: center; justify-content: flex-end; height: 28px; }
${getBookingCurveChartStyles(root)}
${getTextTooltipStyles(root)}
`;
}
