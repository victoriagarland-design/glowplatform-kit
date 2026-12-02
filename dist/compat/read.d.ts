import { type Principal, type ScopeTarget } from "../tenancy/index.js";
import type { PageInfo } from "./client/wire.js";
import { type ColumnMeta, type FieldRef, type ModelMeta, type Schema } from "./schema.js";
import { Sql } from "./sql.js";
import type { Runner } from "./tx.js";
import { type ValueHooks } from "./values.js";
export declare const DEFAULT_PAGE_SIZE = 50;
export declare const MAX_PAGE_SIZE = 250;
/** Relations nested inside relations in one `select`. */
export declare const MAX_SELECT_DEPTH = 5;
/** Rows one read may return, counting every nested row: the product of the page sizes along each path, summed. */
export declare const MAX_SELECT_NODES = 25000;
/** AND / OR / NOT (and relationship filters, and lists of filters) nested in one filter. */
export declare const MAX_FILTER_DEPTH = 32;
/** Values in one `in` / `notIn` list. */
export declare const MAX_IN_LIST = 10000;
/** Words in one `search`. */
export declare const MAX_SEARCH_WORDS = 64;
/** Bound parameters in one statement (Postgres allows 65535). */
export declare const MAX_SQL_PARAMS = 30000;
export interface ReadContext {
    schema: Schema;
    runner: Runner;
    principal: Principal;
    hooks: ValueHooks;
    /**
     * The read grants of the caller's role, set for a Shop session's calls
     * (Engine.ctx). A related model the role may not read is refused wherever a
     * read reaches it: a nested selection, or a filter on a parent's fields.
     * The model the call names is the caller's to check (Engine #checkGrant).
     */
    canRead?: (model: string) => boolean;
}
export interface FindArgs {
    select?: unknown;
    filter?: unknown;
    sort?: unknown;
    search?: unknown;
    first?: unknown;
    last?: unknown;
    after?: unknown;
    before?: unknown;
}
export type Row = Record<string, unknown>;
export interface Page {
    records: Row[];
    pageInfo: PageInfo;
}
interface ScalarOut {
    out: string;
    column: ColumnMeta;
    sub: unknown;
}
interface RelationOut {
    out: string;
    ref: Extract<FieldRef, {
        relation: unknown;
    }>;
    plan: SelectPlan;
    /** hasMany / hasManyThrough only */
    connection?: {
        args: FindArgs;
        edges: {
            node: boolean;
            cursor: boolean;
        } | null;
        pageInfo: Record<string, boolean> | null;
    };
}
export interface SelectPlan {
    model: ModelMeta;
    scalars: ScalarOut[];
    relations: RelationOut[];
    typename: boolean;
}
export declare function planSelect(schema: Schema, model: ModelMeta, select: unknown, root: boolean, depth?: number): SelectPlan;
/**
 * Refuses `select` on `model` before anything runs, exactly as the read of it
 * would: an unknown field, or a related model the caller may not read. An
 * action checks its response's selection with this first, so a refused
 * selection never follows a write that already happened.
 */
export declare function checkSelect(ctx: ReadContext, model: ModelMeta, select: unknown): void;
/** Rows a read of `rows` parent rows may return through `plan`, counting nested rows; refused above MAX_SELECT_NODES. */
export declare function checkSelectCost(plan: SelectPlan, rows: number): void;
export interface Compiler {
    sql: Sql;
    ctx: ReadContext;
    /** The whole filter variable, for error messages. */
    rootFilter: unknown;
    /** Refuse incomplete conditions before a destructive bulk delete. */
    strictDeleteFilter?: boolean;
}
export declare function scopeTargetResolver(ctx: ReadContext): (name: string) => ScopeTarget | undefined;
export declare function asScopeTarget(m: ModelMeta): ScopeTarget;
/** The tenancy condition on `alias`, or "true". */
export declare function scopeSql(c: Compiler, model: ModelMeta, alias: string): string;
export declare function compileFilter(c: Compiler, model: ModelMeta, filter: unknown, alias: string, depth?: number): string;
/** Lower-case, split on whitespace and hyphens ("." and "_" stay inside a word). */
export declare function searchWords(search: string): string[];
export interface SearchSql {
    where: string;
    rank: string;
}
export declare function compileSearch(c: Compiler, model: ModelMeta, search: unknown, alias: string): SearchSql | null;
export declare function findMany(ctx: ReadContext, model: ModelMeta, args?: FindArgs): Promise<Page>;
export declare function findOne(ctx: ReadContext, model: ModelMeta, id: unknown, args?: FindArgs): Promise<Row | null>;
export declare function findFirst(ctx: ReadContext, model: ModelMeta, args?: FindArgs): Promise<Row | null>;
export {};
