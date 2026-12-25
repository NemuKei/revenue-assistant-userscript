import type { CellContent } from "../ui/tableCell";

const YEN = new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 0 });

export function formatPrice(price: number): string {
    return YEN.format(price);
}

/** A higher price is green and a lower one red, like every other change on these screens. */
export function describePriceChange(change: number): CellContent {
    return change === 0
        ? { text: "0" }
        : { text: `${change > 0 ? "+" : "-"}${YEN.format(Math.abs(change))}`, tone: change > 0 ? "increase" : "decrease" };
}
