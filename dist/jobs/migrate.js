import { PgBoss } from "pg-boss";
import { kitBossDb } from "./boss-db.js";
export const JOBS_SCHEMA = "pgboss";
export function kitTablesSql(schema = JOBS_SCHEMA) {
    return `
    create table if not exists ${schema}.kit_schedule (
      name text primary key,
      cron text not null,
      tz text not null,
      last_slot timestamptz not null,
      last_fired_at timestamptz,
      updated_at timestamptz not null default now()
    );
    create table if not exists ${schema}.kit_queue (
      name text primary key,
      max_concurrency int check (max_concurrency is null or max_concurrency > 0),
      updated_at timestamptz not null default now()
    );`;
}
export class MigrateJobsRoleError extends Error {
}
export async function migrateJobs(db, opts = {}) {
    const schema = opts.schema ?? JOBS_SCHEMA;
    const { rows } = await db.query(`select current_user as role, (select pg_get_userbyid(nspowner) from pg_namespace where nspname = $1) as owner`, [schema]);
    const { role, owner } = rows[0];
    let createdSchema = false;
    if (owner === null) {
        await db.query(`create schema ${schema}`);
        createdSchema = true;
    }
    else if (owner !== role) {
        throw new MigrateJobsRoleError(`migrate-jobs must run as the owner of schema ${schema} (${owner}), not ${role}: set DB_ROLE=${owner} ` +
            `(the migration login needs GRANT ${owner} TO <its group> WITH INHERIT FALSE, SET TRUE)`);
    }
    const boss = new PgBoss({
        db: kitBossDb(db),
        schema,
        migrate: true,
        createSchema: false,
        supervise: false,
        schedule: false,
        registerInstance: false,
        useListenNotify: false,
    });
    boss.on("error", () => { });
    await boss.start();
    await boss.stop({ graceful: false, close: false });
    await db.query(kitTablesSql(schema));
    const version = await db
        .query(`select version from ${schema}.version`)
        .then((r) => r.rows[0]?.version ?? null)
        .catch(() => null);
    return { schema, role, createdSchema, version };
}
