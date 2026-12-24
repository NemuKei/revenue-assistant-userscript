const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
const DEFAULT_SIZE = 7;

/** A line needs two neighbouring values, so a value without a neighbour stays invisible unless it is marked. */
export function isIsolatedChartValue(
    values: readonly (number | null | undefined)[],
    index: number
): boolean {
    return (values[index] ?? null) !== null
        && (values[index - 1] ?? null) === null
        && (values[index + 1] ?? null) === null;
}

export function createChartSquareMarker(
    documentHost: Document,
    options: { color: string; size?: number; x: number; y: number }
): SVGRectElement {
    const size = options.size ?? DEFAULT_SIZE;
    const marker = documentHost.createElementNS(SVG_NAMESPACE, "rect");
    marker.setAttribute("x", (options.x - size / 2).toFixed(2));
    marker.setAttribute("y", (options.y - size / 2).toFixed(2));
    marker.setAttribute("width", String(size));
    marker.setAttribute("height", String(size));
    marker.setAttribute("fill", options.color);
    marker.setAttribute("pointer-events", "none");
    return marker;
}
