import type {
    RankRecommendationCurrentSettingByDate,
    RankRecommendationCurrentSettingRoomGroup,
    RankRecommendationCurrentSettingsResponse
} from "../../rankRecommendation";

export function parseLiveAsOfDate(documentHost: Document): string | null {
    const text = documentHost.body?.innerText ?? "";
    const match = /最終データ更新[:：]\s*(\d{4})年(\d{1,2})月(\d{1,2})日/u.exec(text);
    if (match === null) {
        return null;
    }
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (
        date.getUTCFullYear() !== year
        || date.getUTCMonth() !== month - 1
        || date.getUTCDate() !== day
    ) {
        return null;
    }
    return `${String(year).padStart(4, "0")}${String(month).padStart(2, "0")}${String(day).padStart(2, "0")}`;
}

export function parseLiveCurrentSettings(
    payload: unknown
): RankRecommendationCurrentSettingsResponse | null {
    if (!isRecord(payload) || !Array.isArray(payload.suggest_output_current_settings)) {
        return null;
    }
    if (!payload.suggest_output_current_settings.every(isCurrentSettingByDate)) {
        return null;
    }
    return payload as RankRecommendationCurrentSettingsResponse;
}

function isCurrentSettingByDate(value: unknown): value is RankRecommendationCurrentSettingByDate {
    if (!isRecord(value) || !isOptionalString(value.stay_date)) {
        return false;
    }
    return value.rm_room_groups === undefined
        || (Array.isArray(value.rm_room_groups) && value.rm_room_groups.every(isCurrentSettingRoomGroup));
}

function isCurrentSettingRoomGroup(value: unknown): value is RankRecommendationCurrentSettingRoomGroup {
    if (!isRecord(value)) {
        return false;
    }
    if (
        !isOptionalString(value.rm_room_group_id)
        || !isOptionalString(value.rm_room_group_name)
        || !isOptionalNumber(value.remaining_num_room)
        || !isOptionalNumber(value.max_num_room)
    ) {
        return false;
    }
    const latestCurrent = value.latest_current;
    return latestCurrent === undefined
        || latestCurrent === null
        || (
            isRecord(latestCurrent)
            && isOptionalNullableString(latestCurrent.price_rank_code)
            && isOptionalNullableString(latestCurrent.price_rank_name)
        );
}

function isOptionalString(value: unknown): value is string | undefined {
    return value === undefined || typeof value === "string";
}

function isOptionalNumber(value: unknown): value is number | undefined {
    return value === undefined || typeof value === "number";
}

function isOptionalNullableString(value: unknown): value is string | null | undefined {
    return value === undefined || value === null || typeof value === "string";
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
