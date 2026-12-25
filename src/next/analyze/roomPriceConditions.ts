import { PRICE_GUEST_COUNTS, type PriceGuestCount } from "./priceComparison";
import {
    findPriceConditionRoomType,
    formatPriceConditionMealType,
    type PriceConditionFilters
} from "./priceConditionFilter";

const STORAGE_PREFIX = "revenue-assistant:next:room-prices:v1:";

/** Which prices belong to a room type of the hotel. Null stands for every room type or every meal. */
export interface RoomPriceCondition extends PriceConditionFilters {
    guestCount: PriceGuestCount;
}

/** Remembers the condition of each room type in this browser. */
export interface RoomPriceConditions {
    /** Null when the name of the room does not tell what to compare it with and nobody has chosen it. */
    read(facilityId: string, roomLabel: string): RoomPriceCondition | null;
    write(facilityId: string, roomLabel: string, condition: RoomPriceCondition): void;
}

const USUAL_GUESTS: Readonly<Record<string, PriceGuestCount>> = {
    シングル: 1,
    セミダブル: 1,
    ダブル: 2,
    ツイン: 2,
    トリプル: 3,
    フォース: 4,
    スイート: 2,
    和室: 2,
    和洋室: 2
};

export function getUsualGuestCount(roomType: string | null): PriceGuestCount {
    return USUAL_GUESTS[roomType ?? ""] ?? 2;
}

export function getDefaultRoomPriceCondition(roomLabel: string): RoomPriceCondition | null {
    const roomType = findPriceConditionRoomType(roomLabel);
    return roomType === null
        ? null
        : { guestCount: getUsualGuestCount(roomType), mealType: formatPriceConditionMealType("NONE"), roomType };
}

export function createRoomPriceConditions(
    storage: Pick<Storage, "getItem" | "removeItem" | "setItem">
): RoomPriceConditions {
    const cache = new Map<string, Map<string, RoomPriceCondition>>();
    const load = (facilityId: string): Map<string, RoomPriceCondition> => {
        const stored = cache.get(facilityId) ?? parseConditions(readItem(storage, keyOf(facilityId)));
        cache.set(facilityId, stored);
        return stored;
    };
    return {
        read: (facilityId, roomLabel) => load(facilityId).get(roomLabel) ?? getDefaultRoomPriceCondition(roomLabel),
        write(facilityId, roomLabel, condition) {
            const stored = load(facilityId);
            // The default needs no place in the browser.
            if (isSameCondition(condition, getDefaultRoomPriceCondition(roomLabel))) {
                stored.delete(roomLabel);
            } else {
                stored.set(roomLabel, condition);
            }
            try {
                if (stored.size === 0) {
                    storage.removeItem(keyOf(facilityId));
                } else {
                    storage.setItem(keyOf(facilityId), JSON.stringify(Object.fromEntries(stored)));
                }
            } catch {
                // Without any storage the choice lasts until the page is loaded again.
            }
        }
    };
}

function keyOf(facilityId: string): string {
    return `${STORAGE_PREFIX}${encodeURIComponent(facilityId)}`;
}

function readItem(storage: Pick<Storage, "getItem">, key: string): string | null {
    try {
        return storage.getItem(key);
    } catch {
        return null;
    }
}

function parseConditions(value: string | null): Map<string, RoomPriceCondition> {
    let parsed: unknown;
    try {
        parsed = JSON.parse(value ?? "{}");
    } catch {
        return new Map();
    }
    return new Map(isRecord(parsed)
        ? Object.entries(parsed).flatMap(([roomLabel, item]): [string, RoomPriceCondition][] => {
            const condition = parseCondition(item);
            return condition === null ? [] : [[roomLabel, condition]];
        })
        : []);
}

function parseCondition(value: unknown): RoomPriceCondition | null {
    if (!isRecord(value)) {
        return null;
    }
    const guestCount = PRICE_GUEST_COUNTS.find((count) => count === value.guestCount);
    const { mealType, roomType } = value;
    return guestCount !== undefined && isNameOrNull(mealType) && isNameOrNull(roomType)
        ? { guestCount, mealType, roomType }
        : null;
}

function isNameOrNull(value: unknown): value is string | null {
    return value === null || (typeof value === "string" && value !== "");
}

function isSameCondition(left: RoomPriceCondition, right: RoomPriceCondition | null): boolean {
    return right !== null
        && left.guestCount === right.guestCount
        && left.mealType === right.mealType
        && left.roomType === right.roomType;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
