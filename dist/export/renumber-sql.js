function ident(name) {
    return /^[a-z_][a-z0-9_]*$/.test(name) ? name : `"${name.replace(/"/g, '""')}"`;
}
export function renumberChildren(manifest, model) {
    const out = [];
    for (const [name, m] of Object.entries(manifest.models)) {
        for (const col of Object.values(m.columns)) {
            if (col.gadgetType === "belongsTo" && col.references === model)
                out.push({ model: name, table: m.table, column: col.column, self: name === model });
        }
    }
    return [...out.filter((c) => !c.self), ...out.filter((c) => c.self)];
}
function groupByTable(children) {
    const out = [];
    for (const c of children) {
        const g = out.find((x) => x.table === c.table && x.model === c.model);
        if (g)
            g.columns.push(c.column);
        else
            out.push({ model: c.model, table: c.table, self: c.self, columns: [c.column] });
    }
    return out;
}
export function renumberSql(manifest, model) {
    const m = manifest.models[model];
    if (!m)
        throw new Error(`${model} is not in the manifest`);
    if (!("id" in m.columns))
        throw new Error(`${model} has no id column`);
    const table = ident(m.table);
    const children = renumberChildren(manifest, model);
    const lit = (s) => `'${s.replace(/'/g, "''")}'`;
    const ctes = [
        `collided as (
  select 1 from kit.export_conflict x
   where x.app = :'app' and x.model = ${lit(model)} and x.record_id = :old_id::text
     and x.reason = 'id_collision'
     and not exists (select 1 from kit.export_row l
                      where l.app = :'app' and l.model = ${lit(model)}
                        and l.record_id = :old_id::text and l.digest is not null)
)`,
        `fresh as (select nextval(pg_get_serial_sequence(${lit(`"${m.table}"`)}, 'id')) as id from collided)`,
        ...groupByTable(children).map((g) => {
            const cols = g.columns.map(ident);
            const set = cols.length === 1
                ? `${cols[0]} = fresh.id`
                : cols.map((c) => `${c} = case when c.${c} = :old_id then fresh.id else c.${c} end`).join(",\n                         ");
            const match = cols.length === 1 ? `c.${cols[0]} = :old_id` : `(${cols.map((c) => `c.${c} = :old_id`).join(" or ")})`;
            return `${ident(`${g.table}_${g.columns.map((c) => c.replace(/_id$/, "")).join("_")}`)} as (
  update ${ident(g.table)} c set ${set} from fresh
   where ${match}${g.self ? " and c.id <> :old_id" : ""}
     and not exists (select 1 from kit.export_row l
                      where l.app = :'app' and l.model = ${lit(g.model)}
                        and l.record_id = c.id::text and l.digest is not null)
  returning c.id
)`;
        }),
    ];
    const selfCols = children.filter((c) => c.self);
    const last = selfCols.length
        ? `update ${table}
   set id = fresh.id,
${selfCols.map((c) => `       ${ident(c.column)} = case when ${ident(c.column)} = :old_id then fresh.id else ${ident(c.column)} end`).join(",\n")}
  from fresh where ${table}.id = :old_id;`
        : `update ${table} set id = fresh.id from fresh where ${table}.id = :old_id;`;
    return `with ${ctes.join(",\n")}\n${last}\n`;
}
