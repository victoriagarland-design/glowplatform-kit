import { AsyncLocalStorage } from "node:async_hooks";
import { isQueryTimeout, PoolAcquisitionError } from "../db/database.js";
import { errors } from "./errors.js";
import { SlotLease } from "./shop-slots.js";
export const MAX_TRANSACTION_MS = 8_000;
const SERVER_BACKSTOP_MS = 2_000;
const CONNECTION_CHECK_MS = 1_000;
const CLOSED = "this action's transaction has already ended (it timed out or failed); its queries cannot run";
export const HOOK_AFTER_END = "this transaction (or savepoint) has already ended; an onRollback or afterCommit hook registered now would never run";
function abortReason(signal) {
    return signal.reason instanceof Error ? signal.reason : new Error("the transaction was aborted");
}
const CHECKOUT_WARN_MS = 60_000;
const CHECKOUT_WARN_SHOPS = 1_000;
export class Runner {
    db;
    maxTransactionMs;
    onAfterCommitError;
    shopSlots;
    logger;
    now;
    #checkoutWarnings = new Map();
    #checkoutOverflow;
    #als = new AsyncLocalStorage();
    #shop = new AsyncLocalStorage();
    constructor(db, maxTransactionMs = MAX_TRANSACTION_MS, onAfterCommitError = () => { }, shopSlots, logger, now = Date.now) {
        this.db = db;
        this.maxTransactionMs = maxTransactionMs;
        this.onAfterCommitError = onAfterCommitError;
        this.shopSlots = shopSlots;
        this.logger = logger;
        this.now = now;
    }
    forShop(shopId, fn) {
        return this.#shop.run(shopId, fn);
    }
    #lease = new AsyncLocalStorage();
    async #acquire() {
        const shopId = this.shopSlots && this.#shop.getStore();
        if (!shopId)
            return { release: () => { }, creator: false, occupying: 1 };
        const held = this.#lease.getStore();
        if (held && held.lease.live && held.lease.shopId === shopId && held.occupying < 2) {
            const release = await held.lease.turn(held.occupying === 1);
            if (release)
                return { release, lease: held.lease, creator: false, occupying: held.occupying === 1 ? 2 : 1 };
        }
        const lease = new SlotLease(shopId, await this.shopSlots.take(shopId));
        return { release: () => lease.end(), lease, creator: true, occupying: 1 };
    }
    #inLease(lease, arm, fn) {
        if (!lease)
            return fn();
        if (arm)
            lease.armExpiry(this.maxTransactionMs);
        return this.#lease.run({ lease, occupying: 0 }, fn);
    }
    async query(text, params) {
        const frame = this.#als.getStore()?.frame;
        if (frame)
            return frame.tx.query(text, params);
        const { release } = await this.#acquire();
        const bound = Math.max(1, Math.floor(this.maxTransactionMs)) + SERVER_BACKSTOP_MS;
        const started = performance.now();
        try {
            return await this.db.query(text, params, { timeoutMs: bound });
        }
        catch (error) {
            if (isQueryTimeout(error))
                throw errors.statementTooLong(Math.round(performance.now() - started), bound);
            throw this.#checkoutError(error);
        }
        finally {
            release();
        }
    }
    write(fn) {
        if (this.#als.getStore())
            return fn();
        return this.#outermost(fn, errors.writeTooLong);
    }
    #checkoutError(error) {
        const shopId = this.#shop.getStore();
        if (!shopId || !(error instanceof PoolAcquisitionError))
            return error;
        this.#warnCheckout(shopId, error);
        return errors.shopBusy("a database connection could not be acquired. Try again shortly.");
    }
    #warnCheckout(shopId, error) {
        if (!this.logger)
            return;
        const now = this.now();
        const previous = this.#checkoutWarnings.get(shopId);
        if (previous && now - previous.at < CHECKOUT_WARN_MS) {
            previous.suppressed++;
            return;
        }
        const cause = error.cause;
        const diagnostic = { message: error.message, ...(typeof cause?.code === "string" ? { code: cause.code } : {}) };
        if (!previous && this.#checkoutWarnings.size >= CHECKOUT_WARN_SHOPS) {
            const expired = [...this.#checkoutWarnings].find(([, entry]) => now - entry.at >= CHECKOUT_WARN_MS);
            if (expired)
                this.#checkoutWarnings.delete(expired[0]);
            else {
                const overflow = this.#checkoutOverflow;
                if (overflow && now - overflow.at < CHECKOUT_WARN_MS) {
                    overflow.suppressed++;
                    if (!overflow.shops.has(shopId)) {
                        if (overflow.shops.size < CHECKOUT_WARN_SHOPS)
                            overflow.shops.add(shopId);
                        else
                            overflow.capped = true;
                    }
                    return;
                }
                this.logger.warn({ scope: "overflow", suppressed: overflow?.suppressed ?? 0,
                    distinctShops: overflow?.shops.size ?? 1, distinctShopsCapped: overflow?.capped ?? false,
                    cause: diagnostic }, "Shop database connection acquisition failed");
                this.#checkoutOverflow = { at: now, suppressed: 0, shops: new Set([shopId]), capped: false };
                return;
            }
        }
        this.logger.warn({ shopId, suppressed: previous?.suppressed ?? 0, cause: diagnostic }, "Shop database connection acquisition failed");
        this.#checkoutWarnings.set(shopId, { at: now, suppressed: 0 });
    }
    read(fn) {
        if (this.#als.getStore())
            return fn();
        return this.#outermost(fn, errors.readTooLong);
    }
    get inTransaction() {
        return this.#als.getStore() !== undefined;
    }
    async transaction(fn, options = {}) {
        const parent = this.#als.getStore();
        if (parent)
            return this.#savepoint(parent, fn);
        return this.#outermost(fn, errors.transactionTooLong, options.signal);
    }
    async #outermost(fn, overLimit, signal) {
        if (signal?.aborted)
            throw abortReason(signal);
        const acquired = await this.#acquire();
        const { lease, creator } = acquired;
        const afterCommit = [];
        const rollback = [];
        let frame;
        let level;
        let committing = false;
        let out;
        try {
            try {
                const limit = Math.max(1, Math.floor(this.maxTransactionMs));
                const setup = `set local statement_timeout = '${limit}ms'; set local idle_in_transaction_session_timeout = '${limit + SERVER_BACKSTOP_MS}ms'; set local client_connection_check_interval = '${CONNECTION_CHECK_MS}ms'`;
                out = await this.db.transaction(async (conn) => {
                    const f = (frame = {
                        tx: { query: (text, params) => (f.closed ? Promise.reject(new Error(CLOSED)) : conn.query(text, params)) },
                        startedAt: performance.now(),
                        savepoints: 0,
                        closed: false,
                    });
                    const tooLong = (ms) => overLimit(ms, limit);
                    if (!conn.setupApplied)
                        await conn.query(setup);
                    if (signal?.aborted)
                        throw abortReason(signal);
                    let timer;
                    let onAbort;
                    const expired = new Promise((_, reject) => {
                        const end = (error) => {
                            if (f.closed)
                                return;
                            f.closed = true;
                            if (conn.abandon) {
                                conn.abandon(error);
                                conn.cancel?.();
                            }
                            reject(error);
                        };
                        timer = setTimeout(() => end(tooLong(Math.round(performance.now() - f.startedAt))), limit);
                        if (signal) {
                            onAbort = () => end(abortReason(signal));
                            signal.addEventListener("abort", onAbort, { once: true });
                        }
                    });
                    try {
                        level = { frame: f, tail: Promise.resolve(), rollback, afterCommit, ended: false };
                        const body = () => this.#als.run(level, fn);
                        const result = await Promise.race([lease ? this.#lease.run({ lease, occupying: acquired.occupying }, body) : body(), expired]);
                        const elapsed = performance.now() - f.startedAt;
                        if (elapsed > limit)
                            throw tooLong(Math.round(elapsed));
                        committing = true;
                        return result;
                    }
                    catch (error) {
                        if (error?.code === "57014") {
                            const elapsed = performance.now() - f.startedAt;
                            if (elapsed >= limit)
                                throw tooLong(Math.round(elapsed));
                        }
                        throw error;
                    }
                    finally {
                        clearTimeout(timer);
                        if (onAbort)
                            signal.removeEventListener("abort", onAbort);
                        f.closed = true;
                        if (level)
                            level.ended = true;
                    }
                }, { setup });
            }
            catch (error) {
                if (!creator)
                    acquired.release();
                await this.#inLease(lease, creator && rollback.length > 0, () => this.#undo(rollback, { commitUnknown: committing }));
                throw frame ? error : this.#checkoutError(error);
            }
            if (!creator)
                acquired.release();
            await this.#inLease(lease, creator && afterCommit.length > 0, () => this.#drain(afterCommit));
        }
        finally {
            if (frame)
                frame.closed = true;
            if (level)
                level.ended = true;
            acquired.release();
        }
        return out;
    }
    async #savepoint(parent, fn) {
        const { frame } = parent;
        const before = parent.tail;
        let release;
        parent.tail = new Promise((resolve) => (release = resolve));
        await before;
        try {
            if (frame.closed)
                throw new Error(CLOSED);
            const name = `kit_sp_${++frame.savepoints}`;
            await frame.tx.query(`savepoint ${name}`);
            const level = { frame, tail: Promise.resolve(), rollback: [], afterCommit: [], ended: false };
            try {
                const out = await this.#als.run(level, fn);
                await frame.tx.query(`release savepoint ${name}`);
                level.ended = true;
                parent.rollback.push(...level.rollback);
                parent.afterCommit.push(...level.afterCommit);
                return out;
            }
            catch (error) {
                level.ended = true;
                try {
                    if (!frame.closed)
                        await frame.tx.query(`rollback to savepoint ${name}`);
                }
                finally {
                    await this.#undo(level.rollback, { commitUnknown: false });
                }
                throw error;
            }
        }
        finally {
            release();
        }
    }
    outside(fn) {
        return this.#als.exit(fn);
    }
    async afterCommit(hook) {
        const level = this.#als.getStore();
        if (!level)
            return void (await this.outside(async () => hook()));
        if (level.ended || level.frame.closed)
            throw new Error(HOOK_AFTER_END);
        level.afterCommit.push(hook);
    }
    onRollback(hook) {
        const level = this.#als.getStore();
        if (!level)
            return false;
        if (level.ended || level.frame.closed)
            throw new Error(HOOK_AFTER_END);
        level.rollback.push(hook);
        return true;
    }
    async #undo(hooks, outcome) {
        for (const hook of hooks.splice(0).reverse()) {
            try {
                await this.outside(async () => hook(outcome));
            }
            catch (error) {
                this.onAfterCommitError(error);
            }
        }
    }
    async #drain(hooks) {
        let first;
        for (const hook of hooks) {
            try {
                await this.outside(async () => hook());
            }
            catch (error) {
                this.onAfterCommitError(error);
                first ??= error;
            }
        }
        if (first !== undefined)
            throw first;
    }
}
