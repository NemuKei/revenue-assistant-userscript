import type { CellContent } from "./tableCell";

const AMOUNT = new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 0 });

/** As in 12,300. */
export function formatAmount(amount: number): string {
    return AMOUNT.format(amount);
}

/** Green when it went up or is higher and red when it went down or is lower, like every other change on these screens. */
export function describeAmountChange(change: number): CellContent {
    const text = AMOUNT.format(Math.abs(change));
    return text === "0"
        ? { text }
        : { text: `${change > 0 ? "+" : "-"}${text}`, tone: change > 0 ? "increase" : "decrease" };
}
