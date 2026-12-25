import { shiftDate } from "../../curveCore";
import type { PriceConditionFilters } from "./priceConditionFilter";

export const PRICE_GUEST_COUNTS = [1, 2, 3, 4] as const;
export type PriceGuestCount = typeof PRICE_GUEST_COUNTS[number];

/** Both tabs use the same id for the own hotel, whatever its number is. */
export const OWN_FACILITY_ID = "own";

export interface PriceFacility {
    id: string;
    name: string;
}

/** A day on which prices were recorded. */
export interface PriceDay {
    /** As in 2026-08-12. */
    date: string;
    daysBeforeStay: number;
}

export interface PriceEntry {
    /** Null when the source does not tell the meal or the room type of the lowest price. */
    meal: string | null;
    price: number;
    room: string | null;
}

export interface PriceComparison {
    /** From the first day with a price to the last. A day in between can be without any. */
    days: readonly PriceDay[];
    /** The own hotel comes first. */
    facilities: readonly PriceFacility[];
    hasPrices: boolean;
    mealTypes: readonly string[];
    /** The day on which the oldest of the shown records was fetched. */
    readOn: string | null;
    roomTypes: readonly string[];
    read(guestCount: PriceGuestCount, facilityId: string, day: PriceDay): PriceEntry | null;
}

export interface ObservedPrice {
    daysBeforeStay: number;
    entry: PriceEntry;
    facilityId: string;
    guestCount: PriceGuestCount;
}

/** Keeps the lowest price for every day, hotel and number of guests. */
export function createPriceComparison(options: {
    competitors: readonly PriceFacility[];
    /** Every day that was looked up, also one without any price. */
    daysBeforeStay: Iterable<number>;
    mealTypes: readonly string[];
    prices: Iterable<ObservedPrice>;
    readOn: string | null;
    roomTypes: readonly string[];
    stayDate: string;
}): PriceComparison {
    const lowest = new Map<string, PriceEntry>();
    const pricedDays = new Set<number>();
    const keyOf = (guestCount: PriceGuestCount, facilityId: string, daysBeforeStay: number): string => (
        `${guestCount}|${daysBeforeStay}|${facilityId}`
    );
    for (const { daysBeforeStay, entry, facilityId, guestCount } of options.prices) {
        pricedDays.add(daysBeforeStay);
        const key = keyOf(guestCount, facilityId, daysBeforeStay);
        const current = lowest.get(key);
        if (current === undefined || entry.price < current.price) {
            lowest.set(key, entry);
        }
    }
    // A source may already list today before it has any price for it.
    const earliest = Math.max(...pricedDays);
    const latest = Math.max(0, Math.min(...pricedDays));
    const days = Array.from(new Set(options.daysBeforeStay))
        .filter((daysBeforeStay) => daysBeforeStay <= earliest && daysBeforeStay >= latest)
        .sort((left, right) => right - left)
        .flatMap((daysBeforeStay): PriceDay[] => {
            const date = shiftDate(options.stayDate, -daysBeforeStay);
            return date === null ? [] : [{ date, daysBeforeStay }];
        });
    return {
        days,
        facilities: [{ id: OWN_FACILITY_ID, name: "自社" }, ...options.competitors],
        hasPrices: lowest.size > 0,
        mealTypes: options.mealTypes,
        readOn: options.readOn,
        roomTypes: options.roomTypes,
        read(guestCount, facilityId, day) {
            return lowest.get(keyOf(guestCount, facilityId, day.daysBeforeStay)) ?? null;
        }
    };
}

export type PriceBase = "own" | 1 | 7 | 30;

/** What the user chose. Both tabs and every stay date of the page share it. */
export interface PriceComparisonChoices extends PriceConditionFilters {
    /** What the small number beside a price is measured from. */
    base: PriceBase;
    /** The hotel whose line stands out. */
    facilityId: string | null;
    guestCount: PriceGuestCount;
    /** Rows of the last list. The next one gets the same room before its hotels are known. */
    rowCount: number;
}

export function createPriceComparisonChoices(): PriceComparisonChoices {
    return { base: 7, facilityId: null, guestCount: 2, mealType: null, roomType: null, rowCount: 6 };
}

export function parsePriceBase(value: string | null): PriceBase | null {
    return value === "own" ? "own" : ([1, 7, 30] as const).find((days) => String(days) === value) ?? null;
}

/** The newest day that lies far enough back, or the oldest one. Null when there is nothing to compare with. */
export function findBaseDay(days: readonly PriceDay[], base: PriceBase): PriceDay | null {
    const latest = days.at(-1);
    const earlier = days.slice(0, -1);
    if (base === "own" || latest === undefined) {
        return null;
    }
    return [...earlier].reverse().find((day) => day.daysBeforeStay - latest.daysBeforeStay >= base) ?? earlier[0] ?? null;
}

/** Bases that lead to the same day are offered once. */
export function listBaseDays(days: readonly PriceDay[]): { base: PriceBase; day: PriceDay }[] {
    const offered: { base: PriceBase; day: PriceDay }[] = [];
    for (const base of [1, 7, 30] as const) {
        const day = findBaseDay(days, base);
        if (day !== null && !offered.some((other) => other.day === day)) {
            offered.push({ base, day });
        }
    }
    return offered;
}

/** Hotels without a price for this number of guests come last. */
export function sortByLatestPrice(comparison: PriceComparison, guestCount: PriceGuestCount): PriceFacility[] {
    const day = comparison.days.at(-1);
    return day === undefined
        ? [...comparison.facilities]
        : sortByPrice(comparison, guestCount, day);
}

export function sortByPrice(comparison: PriceComparison, guestCount: PriceGuestCount, day: PriceDay): PriceFacility[] {
    const priceOf = (facility: PriceFacility): number => (
        comparison.read(guestCount, facility.id, day)?.price ?? Number.POSITIVE_INFINITY
    );
    return comparison.facilities
        .map((facility) => ({ facility, price: priceOf(facility) }))
        // Two missing prices are equal, which a subtraction of infinities would not tell.
        .sort((left, right) => left.price === right.price ? 0 : left.price - right.price)
        .map(({ facility }) => facility);
}
