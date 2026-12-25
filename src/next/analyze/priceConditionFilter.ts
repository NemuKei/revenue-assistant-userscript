export const PRICE_CONDITION_MEAL_TYPES = [
    "NONE",
    "BREAKFAST",
    "DINNER",
    "BREAKFAST_DINNER"
] as const;

export const PRICE_CONDITION_PRIMARY_ROOM_TYPES = [
    "SINGLE",
    "DOUBLE",
    "TWIN",
    "TRIPLE",
    "FOUR_BEDS"
] as const;

export const PRICE_CONDITION_ROOM_TYPES = [
    ...PRICE_CONDITION_PRIMARY_ROOM_TYPES,
    "WASHITSU",
    "WAYOUSHITSU"
] as const;

/** Holds the names shown to the user, because the two price sources use different codes. */
export interface PriceConditionFilters {
    mealType: string | null;
    roomType: string | null;
}

const ROOM_TYPE_NAMES = [
    "シングル",
    "セミダブル",
    "ダブル",
    "ツイン",
    "トリプル",
    "フォース",
    "スイート",
    "和室",
    "和洋室"
] as const;
const FILTER_LABEL_ORDER = [
    "素泊まり",
    "朝食",
    "夕食",
    "朝夕食",
    ...ROOM_TYPE_NAMES
] as const;

export function formatPriceConditionRoomType(value: string): string {
    const normalized = value.trim().toLowerCase();
    if (/four_beds|4_beds|quad|フォース|[4４]\s*ベッド/u.test(normalized)) {
        return "フォース";
    }
    if (/single|シングル/u.test(normalized)) {
        return "シングル";
    }
    if (/semi_double|semidouble|セミダブル/u.test(normalized)) {
        return "セミダブル";
    }
    if (/double|ダブル/u.test(normalized)) {
        return "ダブル";
    }
    if (/twin|ツイン/u.test(normalized)) {
        return "ツイン";
    }
    if (/triple|トリプル/u.test(normalized)) {
        return "トリプル";
    }
    if (/suite|スイート/u.test(normalized)) {
        return "スイート";
    }
    if (/和室|washitsu|japanese/u.test(normalized)) {
        return "和室";
    }
    if (/wayoushitsu|wayo|和洋/u.test(normalized)) {
        return "和洋室";
    }
    return value.trim();
}

/** The room type a room of the hotel is named after, or null when its name does not tell. */
export function findPriceConditionRoomType(roomLabel: string): string | null {
    const name = formatPriceConditionRoomType(roomLabel);
    return ROOM_TYPE_NAMES.find((known) => known === name) ?? null;
}

export function formatPriceConditionMealType(value: string): string {
    const labels: Record<string, string> = {
        BREAKFAST: "朝食",
        BREAKFAST_DINNER: "朝夕食",
        DINNER: "夕食",
        NONE: "素泊まり"
    };
    const normalized = value.trim();
    return labels[normalized] ?? normalized;
}

/** Each name once, in the usual order. Unknown names follow in the order of the language. */
export function sortPriceConditionNames(names: Iterable<string>): string[] {
    const positionOf = (name: string): number => {
        const position = FILTER_LABEL_ORDER.indexOf(name as typeof FILTER_LABEL_ORDER[number]);
        return position === -1 ? FILTER_LABEL_ORDER.length : position;
    };
    return Array.from(new Set(names)).sort((left, right) => (
        positionOf(left) - positionOf(right) || left.localeCompare(right, "ja")
    ));
}
