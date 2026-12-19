// A failed background load is retried after 1, 2, 4, 8, 16 and 30 s, then every 30 s.
export const retryWait = (attempt) => Math.min(1000 * 2 ** attempt, 30000);
