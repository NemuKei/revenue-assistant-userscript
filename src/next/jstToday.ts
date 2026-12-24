const JST_TODAY_FORMATTER = new Intl.DateTimeFormat("en-CA", {
    day: "2-digit",
    month: "2-digit",
    timeZone: "Asia/Tokyo",
    year: "numeric"
});

/** Rank changes and stay dates are JST, so "today" must be JST in every browser time zone. */
export function getJstTodayDate(): string {
    const parts = JST_TODAY_FORMATTER.formatToParts(new Date());
    const readPart = (type: Intl.DateTimeFormatPartTypes): string => (
        parts.find((part) => part.type === type)?.value ?? ""
    );
    return `${readPart("year")}${readPart("month")}${readPart("day")}`;
}
