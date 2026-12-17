import type { BulkRankCalendarCell, BulkRankCalendarMetric, BulkRankCalendarTone } from "./bulkRankCalendarModel";
import { BULK_RANK_CALENDAR_AVERAGE_WEEKS } from "./bulkRankCalendarModel";
import type { BulkRankCalendarDomSnapshot } from "./bulkRankCalendarDom";

export const BULK_RANK_CALENDAR_ATTRIBUTE = "data-ra-next-bulk-rank-calendar";
export const BULK_RANK_CALENDAR_BADGE_ATTRIBUTE = "data-ra-next-bulk-rank-calendar-badge";
export const BULK_RANK_CALENDAR_LEGEND_ATTRIBUTE = "data-ra-next-bulk-rank-calendar-legend";
const BULK_RANK_CALENDAR_PANE_ATTRIBUTE = "data-ra-next-bulk-rank-calendar-pane";
const BULK_RANK_CALENDAR_STYLE_ATTRIBUTE = "data-ra-next-bulk-rank-calendar-style";
const MISSING_VALUE = "−";

export interface BulkRankCalendarBadge {
    days: string;
    detail: string;
    growth: string;
    tone: BulkRankCalendarTone;
}

export type BulkRankCalendarMissingReason =
    | "curve-loading"
    | "no-event"
    | "outside-range"
    | "rank-error"
    | "rank-loading";

export function formatBulkRankCalendarBadge(
    cell: BulkRankCalendarCell,
    curvesReady: boolean
): BulkRankCalendarBadge {
    const reflectedDate = `${Number(cell.reflectedDate.slice(4, 6))}/${Number(cell.reflectedDate.slice(6, 8))}`;
    const transition = `${cell.beforeRankName ?? MISSING_VALUE}→${cell.afterRankName ?? MISSING_VALUE}`;
    const elapsed = cell.daysAgo === 0 ? "今日" : `${cell.daysAgo}日前`;
    const heading = `前回調整: ${elapsed}（${reflectedDate}、ランク ${transition}）`;
    const usesCompactDays = cell.daysAgo >= 100 || (cell.afterRankName?.length ?? 0) > 2;
    const days = cell.daysAgo > 0 && usesCompactDays ? `${cell.daysAgo}日` : elapsed;
    if (cell.daysAgo === 0) {
        return { days, detail: `${heading}\n今日の調整のため、伸びはまだ比較できません`, growth: MISSING_VALUE, tone: "neutral" };
    }
    if (!curvesReady) {
        return { days, detail: `${heading}\n${formatMissingReason("curve-loading")}`, growth: "…", tone: "neutral" };
    }
    return {
        days,
        detail: [
            heading,
            `個人の伸び: ${formatMetricDetail(cell.transient)}`,
            `団体込みの伸び: ${formatMetricDetail(cell.all)}`,
            `同曜日平均は直近${BULK_RANK_CALENDAR_AVERAGE_WEEKS}週の同じ残り日数の区間`
        ].join("\n"),
        growth: cell.transient.growth === null && cell.transient.average === null
            ? MISSING_VALUE
            : `${formatSignedRooms(cell.transient.growth, 0)}/${formatSignedRooms(cell.transient.average?.value ?? null, 0)}`,
        tone: cell.tone
    };
}

export function formatMissingBulkRankCalendarBadge(
    reason: BulkRankCalendarMissingReason
): BulkRankCalendarBadge {
    return {
        days: "",
        detail: formatMissingReason(reason),
        growth: reason === "rank-loading" ? "…" : MISSING_VALUE,
        tone: "neutral"
    };
}

export function renderBulkRankCalendar(
    dom: BulkRankCalendarDomSnapshot,
    badges: ReadonlyMap<string, BulkRankCalendarBadge>
): void {
    const documentHost = dom.calendar.ownerDocument;
    ensureStyles(documentHost);
    setAttribute(dom.calendar, BULK_RANK_CALENDAR_ATTRIBUTE, "");
    setAttribute(dom.pane, BULK_RANK_CALENDAR_PANE_ATTRIBUTE, "");
    ensureLegend(dom.pane);
    const activeAnchors = new Set<Element>();
    for (const cell of dom.cells) {
        const badge = badges.get(cell.stayDate);
        if (badge !== undefined) {
            activeAnchors.add(cell.anchor);
            renderBadge(cell.anchor, badge);
        }
    }
    for (const element of documentHost.querySelectorAll(`[${BULK_RANK_CALENDAR_BADGE_ATTRIBUTE}]`)) {
        if (element.parentElement === null || !activeAnchors.has(element.parentElement)) {
            element.remove();
        }
    }
}

export function removeBulkRankCalendarArtifacts(documentHost: Document): void {
    for (const element of documentHost.querySelectorAll([
        `[${BULK_RANK_CALENDAR_BADGE_ATTRIBUTE}]`,
        `[${BULK_RANK_CALENDAR_LEGEND_ATTRIBUTE}]`,
        `[${BULK_RANK_CALENDAR_STYLE_ATTRIBUTE}]`
    ].join(", "))) {
        element.remove();
    }
    for (const attribute of [BULK_RANK_CALENDAR_ATTRIBUTE, BULK_RANK_CALENDAR_PANE_ATTRIBUTE]) {
        documentHost.querySelector(`[${attribute}]`)?.removeAttribute(attribute);
    }
}

function renderBadge(anchor: HTMLElement, badge: BulkRankCalendarBadge): void {
    const existing = anchor.querySelector<HTMLElement>(`:scope > [${BULK_RANK_CALENDAR_BADGE_ATTRIBUTE}]`);
    if (
        existing !== null
        && existing.title === badge.detail
        && existing.getAttribute("data-tone") === badge.tone
        && existing.children[0]?.textContent === badge.days
        && existing.children[1]?.textContent === badge.growth
    ) {
        return;
    }
    const documentHost = anchor.ownerDocument;
    const element = documentHost.createElement("span");
    element.setAttribute(BULK_RANK_CALENDAR_BADGE_ATTRIBUTE, "");
    element.setAttribute("data-tone", badge.tone);
    element.setAttribute("role", "img");
    element.setAttribute("aria-label", badge.detail.replaceAll("\n", "、"));
    element.title = badge.detail;
    const days = documentHost.createElement("span");
    days.setAttribute("data-part", "days");
    days.textContent = badge.days;
    const growth = documentHost.createElement("span");
    growth.setAttribute("data-part", "growth");
    growth.textContent = badge.growth;
    element.append(days, growth);
    if (existing === null) {
        anchor.append(element);
    } else {
        existing.replaceWith(element);
    }
}

function ensureLegend(pane: HTMLElement): void {
    if (pane.querySelector(`:scope > [${BULK_RANK_CALENDAR_LEGEND_ATTRIBUTE}]`) !== null) {
        return;
    }
    const legend = pane.ownerDocument.createElement("span");
    legend.setAttribute(BULK_RANK_CALENDAR_LEGEND_ATTRIBUTE, "");
    legend.textContent = "白枠: 調整後の伸び/同曜日平均";
    legend.title = "前回調整からの個人予約の伸びと、同じ曜日・同じ残り日数の区間の平均です。青は平均より強い、橙は平均より弱い状態です。";
    pane.append(legend);
}

function ensureStyles(documentHost: Document): void {
    if (documentHost.querySelector(`[${BULK_RANK_CALENDAR_STYLE_ATTRIBUTE}]`) !== null) {
        return;
    }
    const style = documentHost.createElement("style");
    style.setAttribute(BULK_RANK_CALENDAR_STYLE_ATTRIBUTE, "");
    const calendar = `[${BULK_RANK_CALENDAR_ATTRIBUTE}]`;
    const badge = `[${BULK_RANK_CALENDAR_BADGE_ATTRIBUTE}]`;
    style.textContent = `
${calendar} { grid-auto-rows: 81px !important; padding-bottom: 0 !important; }
${calendar} > div:empty, ${calendar} > div:has(> a [data-testid="day"]) { height: 81px !important; }
${calendar} > div > a:has([data-testid="day"]) { position: relative; height: 80px !important; }
${calendar} > div > a:has(> ${badge}) > span:has(> [data-testid="line-clamp"]) { position: relative; top: -4px; }
${badge} { position: absolute; inset: 0; font-family: "Segoe UI", "Yu Gothic UI", Meiryo, sans-serif; white-space: nowrap; }
${badge} > [data-part="days"] { position: absolute; bottom: 15px; left: 3px; color: #333; font-size: 9px; line-height: 14px; }
${badge} > [data-part="growth"] { position: absolute; right: 2px; bottom: 1px; left: 2px; overflow: hidden; border-radius: 3px; background: #fff; color: #444; font-size: 10px; font-weight: 700; line-height: 12px; text-align: center; }
${badge}[data-tone="stronger"] > [data-part="growth"] { color: #0c447c; }
${badge}[data-tone="weaker"] > [data-part="growth"] { color: #8a3b12; }
[${BULK_RANK_CALENDAR_PANE_ATTRIBUTE}] { position: relative; }
[${BULK_RANK_CALENDAR_LEGEND_ATTRIBUTE}] { position: absolute; top: 8px; left: 32px; color: #555; font-size: 10px; line-height: 16px; white-space: nowrap; }
`;
    documentHost.head.append(style);
}

function formatMetricDetail(metric: BulkRankCalendarMetric): string {
    const growth = metric.growth === null ? "データ未取得" : `${formatSignedRooms(metric.growth, 0)}室`;
    const average = metric.average === null
        ? "件数不足"
        : `${formatSignedRooms(metric.average.value, 1)}室（${metric.average.sampleCount}件）`;
    return `${growth} / 同曜日平均 ${average}`;
}

function formatSignedRooms(value: number | null, fractionDigits: number): string {
    if (value === null) {
        return MISSING_VALUE;
    }
    const text = Math.abs(value).toFixed(fractionDigits);
    if (Number(text) === 0) {
        return text;
    }
    return `${value > 0 ? "+" : "-"}${text}`;
}

function formatMissingReason(reason: BulkRankCalendarMissingReason): string {
    switch (reason) {
        case "curve-loading": return "予約の伸びを読み込んでいます";
        case "no-event": return "取得できた範囲に調整履歴がありません";
        case "outside-range": return "トップ画面に表示中の期間外のため、調整履歴がありません";
        case "rank-error": return "調整履歴を取得できませんでした";
        case "rank-loading": return "調整履歴を読み込んでいます";
    }
}

function setAttribute(element: HTMLElement, name: string, value: string): void {
    if (element.getAttribute(name) !== value) {
        element.setAttribute(name, value);
    }
}
