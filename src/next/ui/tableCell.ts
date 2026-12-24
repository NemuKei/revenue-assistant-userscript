import { MISSING_VALUE, NEXT_UI } from "./designTokens";
import { TEXT_TOOLTIP_TRIGGER_ATTRIBUTE } from "./textTooltip";

export interface CellContent {
    /** A result the user should not overlook. */
    notable?: boolean;
    pending?: boolean;
    text: string;
    tip?: string;
    tone?: "decrease" | "increase";
}

const signatures = new WeakMap<HTMLElement, string>();

/** Redraws a cell only when its content changed, so an update leaves the other cells and their tooltips alone. */
export function setCell(cell: HTMLElement, content: CellContent): void {
    const signature = JSON.stringify(content);
    if (signatures.get(cell) === signature) {
        return;
    }
    signatures.set(cell, signature);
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

export function describeChange(change: number, decimals = 0): CellContent {
    const text = formatSigned(change, decimals);
    return text === "0" ? { text } : { text, tone: change > 0 ? "increase" : "decrease" };
}

export function formatSigned(value: number, decimals = 0): string {
    const size = Math.abs(value).toFixed(decimals);
    return Number(size) === 0 ? "0" : `${value > 0 ? "+" : "-"}${size}`;
}

export function formatRooms(value: number): string {
    return String(Number(value.toFixed(1)));
}

export function getTableCellStyles(hostSelector: string): string {
    return `
${hostSelector} [data-tone="increase"] { color: ${NEXT_UI.increase}; }
${hostSelector} [data-tone="decrease"] { color: ${NEXT_UI.decrease}; }
${hostSelector} [data-part="notable"] {
    display: inline-block; margin-right: -4px; padding: 0 4px; border-radius: ${NEXT_UI.radius}px;
    background: ${NEXT_UI.notableBackground}; color: ${NEXT_UI.notableText}; line-height: 22px;
}
${hostSelector} [data-part="placeholder"] {
    display: inline-block; width: 60%; height: 8px; border-radius: 2px; background: ${NEXT_UI.placeholder}; vertical-align: middle;
}
`;
}
