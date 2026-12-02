import { mapScalarType, modelOfType } from "./snapshot.js";
const show = (t) => `${t.list ? "[" : ""}${t.type}${t.list ? "]" : ""}${t.nonNull ? "!" : ""}`;
export function checkTypes(models, snapshot) {
    const mismatches = [];
    let checked = 0;
    const undeclared = [];
    for (const m of models) {
        const snap = snapshot.models[m.name];
        if (!snap) {
            mismatches.push({ model: m.name, field: "*", emitted: m.table, gadget: "(model not in snapshot)" });
            continue;
        }
        const seen = new Set(["_all"]);
        for (const c of m.columns) {
            checked++;
            seen.add(c.field);
            if (c.gadgetType === "belongsTo") {
                seen.add(`${c.field}Id`);
                const rel = snap[c.field];
                const id = snap[`${c.field}Id`];
                const ok = rel?.kind === "OBJECT" && !/Connection$/.test(rel.type) && id?.type === "GadgetID" && modelOfType(rel.type) === c.references?.model;
                if (!ok)
                    mismatches.push({ model: m.name, field: c.field, emitted: `belongsTo ${c.references?.model}`, gadget: rel ? show(rel) : "(missing)" });
                continue;
            }
            const ft = snap[c.field];
            if (!ft) {
                mismatches.push({ model: m.name, field: c.field, emitted: c.pg, gadget: "(missing)" });
                continue;
            }
            const mapped = mapScalarType(ft, `${m.name}.${c.field}`);
            const accepted = mapped?.pg === c.pg || (c.origin === "gadget" && ft.type === "Float" && c.pg === "bigint");
            if (!accepted)
                mismatches.push({ model: m.name, field: c.field, emitted: c.pg, gadget: show(ft) });
        }
        for (const [f, t] of Object.entries(snap)) {
            if (seen.has(f) || m.relations.some((r) => r.field === f))
                continue;
            if (t.kind === "OBJECT" || /Id$/.test(f) && t.type === "GadgetID")
                continue;
            undeclared.push(`${m.name}.${f}`);
        }
    }
    return { checked, mismatches, undeclared };
}
export function diffSnapshots(committed, live) {
    const out = { added: [], removed: [], changed: [] };
    for (const [model, fields] of Object.entries(committed.models)) {
        const now = live.models[model] ?? {};
        for (const [f, t] of Object.entries(fields)) {
            if (!now[f])
                out.removed.push(`${model}.${f}`);
            else if (show(now[f]) !== show(t))
                out.changed.push({ field: `${model}.${f}`, was: show(t), now: show(now[f]) });
        }
        for (const f of Object.keys(now))
            if (!fields[f])
                out.added.push(`${model}.${f}`);
    }
    return out;
}
