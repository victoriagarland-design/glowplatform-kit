import { CLOCK_OVERRIDE_SETTING } from "pg-boss";
export function kitBossDb(db) {
    return {
        async executeSql(text, values) {
            const result = await db.query(text, values);
            return result;
        },
        async setSessionStatements(statements) {
            if (statements.length === 0)
                return;
            const { rows } = (await db.query(`select current_setting('${CLOCK_OVERRIDE_SETTING}', true) as v`));
            if (rows[0]?.v !== "on") {
                throw new Error(`a pg-boss TestClock needs ${CLOCK_OVERRIDE_SETTING} = 'on' on every connection: run ALTER DATABASE <db> SET ${CLOCK_OVERRIDE_SETTING} = 'on' before the App starts`);
            }
        },
    };
}
