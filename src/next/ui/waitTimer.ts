/** Longer than a normal load, so a value still missing after this is shown as unavailable. */
export const WAIT_LIMIT_MS = 15_000;

export interface WaitTimer {
    clear(): void;
    readonly expired: boolean;
    start(): void;
}

/** The timer may end while nothing is mounted. The next mount then shows the same result. */
export function createWaitTimer(windowHost: Window, onExpire: () => void): WaitTimer {
    let expired = false;
    let timer: number | null = null;
    const clear = (): void => {
        if (timer !== null) {
            windowHost.clearTimeout(timer);
            timer = null;
        }
    };
    return {
        clear,
        get expired() {
            return expired;
        },
        start() {
            clear();
            expired = false;
            timer = windowHost.setTimeout(() => {
                timer = null;
                expired = true;
                onExpire();
            }, WAIT_LIMIT_MS);
        }
    };
}

export const UNREAD_ROOMS_NOTICE = "取得できない室数があります。時間をおいて再読み込みしてください。";
export const UNREAD_RANKS_NOTICE = "調整履歴を取得できません。時間をおいて再読み込みしてください。";
