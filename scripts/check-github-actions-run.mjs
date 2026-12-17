import assert from "node:assert/strict";
import { fetchGitHubActionsRun } from "./github-actions-run.mjs";

const run = { id: 123, conclusion: "success" };
const ok = () => new Response(JSON.stringify(run), { status: 200 });
const refused = () => new Response("{}", { status: 403, headers: { "x-ratelimit-remaining": "0" } });
const unavailable = () => new Response("{}", { status: 503 });
const offline = () => {
    throw new TypeError("fetch failed");
};

const authenticated = await read([ok], "test-token");
assert.deepEqual(authenticated.value, run);
assert.equal(authenticated.requests.length, 1);
assert.equal(
    authenticated.requests[0].url,
    "https://api.github.com/repos/NemuKei/revenue-assistant-userscript/actions/runs/123"
);
assert.equal(authenticated.requests[0].headers.authorization, "Bearer test-token");

const anonymous = await read([ok], "");
assert.deepEqual(anonymous.value, run);
assert.equal("authorization" in anonymous.requests[0].headers, false, "no token must stay an anonymous read");

const recovered = await read([unavailable, offline, ok], "test-token");
assert.deepEqual(recovered.value, run, "transient failures must be retried");
assert.deepEqual(recovered.waits, [2000, 5000]);

const limited = await read([refused, ok], "");
assert.match(limited.error.message, /HTTP 403, rate limit remaining 0, anonymous/u);
assert.equal(limited.requests.length, 1, "a rate-limited read must not be repeated");

const exhausted = await read([unavailable, unavailable, unavailable, ok], "test-token");
assert.match(exhausted.error.message, /HTTP 503/u);
assert.equal(exhausted.requests.length, 3);
assert.doesNotMatch(exhausted.error.message, /test-token/u, "the token must never reach the log");

console.log("GitHub Actions run lookup checks passed");

async function read(responses, token) {
    const requests = [];
    const waits = [];
    const queue = [...responses];
    try {
        const value = await fetchGitHubActionsRun(123, "run", {
            token,
            fetch: async (url, init) => {
                requests.push({ url, headers: init.headers });
                return queue.shift()();
            },
            wait: async (delayMs) => {
                waits.push(delayMs);
            }
        });
        return { value, requests, waits };
    } catch (error) {
        return { error, requests, waits };
    }
}
