const JST_DATE_FORMATTER = new Intl.DateTimeFormat("en-CA", {
    day: "2-digit",
    month: "2-digit",
    timeZone: "Asia/Tokyo",
    year: "numeric"
});

const JST_TIME_FORMATTER = new Intl.DateTimeFormat("ja-JP", {
    hour: "numeric",
    hourCycle: "h23",
    minute: "2-digit",
    timeZone: "Asia/Tokyo"
});

/** Rank changes and stay dates are JST, so "today" must be JST in every browser time zone. */
export function getJstTodayDate(): string {
    return formatJstDate(new Date()).replaceAll("-", "");
}

/** As in 2026-08-12. Null when the text is not a time. */
export function toJstDate(timestamp: string): string | null {
    const date = new Date(timestamp);
    return Number.isNaN(date.getTime()) ? null : formatJstDate(date);
}

/** As in 9:05. Null when the text is not a time. */
export function toJstTime(timestamp: string): string | null {
    const date = new Date(timestamp);
    return Number.isNaN(date.getTime()) ? null : JST_TIME_FORMATTER.format(date);
}

function formatJstDate(date: Date): string {
    const parts = JST_DATE_FORMATTER.formatToParts(date);
    const readPart = (type: Intl.DateTimeFormatPartTypes): string => (
        parts.find((part) => part.type === type)?.value ?? ""
    );
    return `${readPart("year")}-${readPart("month")}-${readPart("day")}`;
}
