/** Longer than a normal load, so a value still missing after this is shown as unavailable. */
export const WAIT_LIMIT_MS = 15_000;

export interface WaitTimer {
    clear(): void;
    /** Nothing more will come, so the wait is over. */
    end(): void;
    readonly expired: boolean;
    /** Something arrived, so a wait that is still running starts again. */
    extend(): void;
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
    const end = (): void => {
        clear();
        expired = true;
        onExpire();
    };
    const start = (): void => {
        clear();
        expired = false;
        timer = windowHost.setTimeout(end, WAIT_LIMIT_MS);
    };
    return {
        clear,
        end,
        get expired() {
            return expired;
        },
        extend() {
            if (timer !== null) {
                start();
            }
        },
        start
    };
}

export const UNREAD_ROOMS_NOTICE = "取得できない室数があります。時間をおいて再読み込みしてください。";
export const UNREAD_RANKS_NOTICE = "調整履歴を取得できません。時間をおいて再読み込みしてください。";
