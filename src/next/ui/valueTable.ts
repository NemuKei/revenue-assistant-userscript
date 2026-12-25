import { setCell, type CellContent } from "./tableCell";

/** Plain values. The first cell of each row names it. */
export function createValueTable(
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
