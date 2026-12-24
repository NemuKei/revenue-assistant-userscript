/** Measured on the standard Revenue Assistant screens (2026-12-24), so added parts look like the page around them. */
export const NEXT_UI = {
    accent: "#2D7DC3",
    accentText: "#2068B0",
    controlHeight: 32,
    /** Green for an increase and red for a decrease are the user's choice, not a colour of the standard screens. */
    decrease: "#B34040",
    increase: "#24734B",
    ink: "#555555",
    line: "#CCCCCC",
    lineSoft: "#E8EBEE",
    notableBackground: "#FDEBD8",
    notableText: "#8A3B00",
    placeholder: "#E9ECEF",
    radius: 4,
    selected: "#EAF3FB",
    sub: "#666666"
} as const;

/** A minus sign, not the hyphen of a negative number, so an unknown value never looks like one. */
export const MISSING_VALUE = "−";
