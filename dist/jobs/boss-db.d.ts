import type { Db } from "pg-boss";
export interface SqlRunner {
    query(text: string, params?: unknown[]): Promise<{
        rows: any[];
    } | Array<{
        rows: any[];
    }>>;
}
/**
 * The Kit `Database` (or a transaction from it) as a pg-boss `db`.
 *
 * A TestClock asks every session for `SET pgboss.test_clock = 'on'`. A pool
 * cannot run that on each new connection from outside, so the test harness
 * sets it on the test database (`ALTER DATABASE ... SET pgboss.test_clock =
 * 'on'`) before the App starts, and this only checks that it took.
 */
export declare function kitBossDb(db: SqlRunner): Db;
