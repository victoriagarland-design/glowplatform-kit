import { FIELD_TYPES, isKnownFieldType } from "./field-types.js";
import { isSafeKey, lowerFirst, snake } from "./naming.js";
import { mapScalarType, modelOfType } from "./snapshot.js";
export const DEFAULT_SKIP = ["shopifySync"];
export const SHOP_MODEL = "shopifyShop";
const GADGET_ASSIGNED_ID = new Set(["GdprRequest", "Sync", "App"]);
const resourceOf = (storageKey) => /^DataModel-Shopify-(.+)$/.exec(storageKey)?.[1];
export const BUILTIN_FIELDS = {
    Shop: ["state", "grantedScopes", "installedViaApiKey", "shopSpecificRegistration"],
    GdprRequest: ["topic", "payload", "shop"],
};
const TOKEN_FIELDS = new Set(["accessToken", "refreshToken"]);
export class PortSchemaError extends Error {
}
export function convertModels(files, options = {}) {
    const skip = new Set(options.skipModels ?? DEFAULT_SKIP);
    const warnings = [];
    const kept = files.filter((f) => {
        if (skip.has(f.model)) {
            warnings.push({ model: f.model, code: "model-skipped", message: `${f.model} is not ported (skipModels).` });
            return false;
        }
        return true;
    });
    const names = new Set(kept.map((f) => f.model));
    const tables = new Map();
    for (const f of kept) {
        const t = snake(f.model);
        if (tables.has(t))
            throw new PortSchemaError(`models ${tables.get(t)} and ${f.model} both map to table ${t}`);
        tables.set(t, f.model);
    }
    const skipped = new Set(files.filter((f) => skip.has(f.model)).map((f) => f.model));
    const models = kept.map((f) => convertModel(f, names, skipped, options, warnings));
    resolveInverseRelations(models, warnings);
    assignScopes(models, warnings);
    for (const c of models.find((m) => m.name === SHOP_MODEL)?.columns ?? []) {
        if (c.references?.foreignKey && c.references.model !== SHOP_MODEL) {
            c.references.foreignKey = false;
            warnings.push({ model: SHOP_MODEL, field: c.field, code: "foreign-key-omitted", message: `${SHOP_MODEL}.${c.field} points back at ${c.references.model}, which points at the Shop; it has an index but no foreign key.` });
        }
    }
    applyOmittedForeignKeys(models, options.omitForeignKeys, skipped, warnings);
    if (options.foreignKeys === false) {
        for (const m of models)
            for (const c of m.columns)
                if (c.references)
                    c.references.foreignKey = false;
    }
    return { models, warnings };
}
function applyOmittedForeignKeys(models, omit, skipped, warnings) {
    if (omit === undefined)
        return;
    if (!omit || typeof omit !== "object" || Array.isArray(omit))
        throw new PortSchemaError(`omitForeignKeys must be an object of "<model>.<field>": "<reason>"`);
    for (const [relation, reason] of Object.entries(omit)) {
        const m = /^([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)$/.exec(relation);
        if (!m)
            throw new PortSchemaError(`omitForeignKeys: ${JSON.stringify(relation)} is not "<model>.<field>"`);
        if (typeof reason !== "string" || !reason.trim())
            throw new PortSchemaError(`omitForeignKeys: ${relation} needs a reason (why Gadget's missing key is relied on)`);
        const [, modelName, field] = m;
        if (skipped.has(modelName))
            throw new PortSchemaError(`omitForeignKeys: ${relation} names ${modelName}, which is not ported (skipModels); remove the entry`);
        const model = models.find((x) => x.name === modelName);
        if (!model)
            throw new PortSchemaError(`omitForeignKeys: ${relation} names ${modelName}, which is not a model of this App`);
        const column = model.columns.find((c) => c.field === field && c.gadgetType === "belongsTo" && c.references);
        if (!column?.references)
            throw new PortSchemaError(`omitForeignKeys: ${relation} is not a belongsTo field of ${modelName}`);
        column.references.omitted = reason.trim();
        if (!column.references.foreignKey)
            continue;
        column.references.foreignKey = false;
        warnings.push({ model: modelName, field, code: "foreign-key-omitted", message: `${relation} has an index but no foreign key (port-schema.json): ${reason.trim()}` });
    }
}
function convertModel(file, names, skipped, options, warnings) {
    const { model, schema } = file;
    const resource = resourceOf(schema.storageKey);
    const columns = [];
    const relations = [];
    const keys = new Set();
    const columnNames = new Set();
    const add = (c) => {
        if (!isSafeKey(c.key))
            throw new PortSchemaError(`${model}.${c.field}: "${c.key}" is not usable as a property name`);
        if (keys.has(c.key) || columnNames.has(c.column)) {
            throw new PortSchemaError(`${model}.${c.field}: column ${c.column} (key ${c.key}) collides with another column`);
        }
        keys.add(c.key);
        columnNames.add(c.column);
        columns.push(c);
    };
    const externalId = resource !== undefined && !GADGET_ASSIGNED_ID.has(resource);
    add({ field: "id", key: "id", column: "id", gadgetType: "id", pg: "gadgetId", notNull: true, origin: "gadget", flags: {} });
    add({ field: "createdAt", key: "createdAt", column: "created_at", gadgetType: "dateTime", pg: "timestamptz", notNull: true, origin: "gadget", flags: {}, default: "now" });
    add({ field: "updatedAt", key: "updatedAt", column: "updated_at", gadgetType: "dateTime", pg: "timestamptz", notNull: true, origin: "gadget", flags: {}, default: "now" });
    for (const [field, def] of Object.entries(schema.fields)) {
        const handled = convertField(model, field, def, names, schema.fields, options, warnings, "gadget");
        if (!handled)
            continue;
        if (handled.column)
            add(handled.column);
        if (handled.relation)
            relations.push(handled.relation);
    }
    const declared = Object.keys(schema.shopify?.fields ?? {});
    const builtin = BUILTIN_FIELDS[resource ?? (model === "session" ? "Session" : "")] ?? [];
    const wanted = [...declared, ...builtin.filter((f) => !declared.includes(f))];
    if (wanted.length) {
        const snap = options.types?.models[model];
        if (!snap) {
            throw new PortSchemaError(`${model} has Shopify-managed fields but there is no type snapshot for it: run \`glow-kit introspect-types\` and pass --types`);
        }
        for (const field of wanted) {
            if (field in schema.fields)
                throw new PortSchemaError(`${model}.${field} is declared both in fields and in shopify.fields`);
            if (TOKEN_FIELDS.has(field))
                throw new PortSchemaError(`${model}.${field} is a credential: tokens live in the auth module's own table, not in an App table`);
            const ft = snap[field];
            if (!ft)
                throw new PortSchemaError(`${model}.${field} is a Shopify-managed field but is missing from the type snapshot (introspected ${options.types.introspectedAt}); re-run introspect-types`);
            const mapped = mapScalarType(ft, `${model}.${field}`);
            if (mapped) {
                add({
                    field, key: field, column: snake(field), gadgetType: mapped.gadgetType, pg: mapped.pg, notNull: mapped.notNull === true, origin: "snapshot", flags: indexFlags(shopifyOptions(schema, field)),
                    ...(mapped.enumValues ? { enumValues: mapped.enumValues } : {}),
                });
                continue;
            }
            const target = modelOfType(ft.type);
            if (skipped.has(target))
                continue;
            const isConnection = /Connection$/.test(ft.type);
            const companion = snap[`${field}Id`];
            if (!isConnection && companion?.type === "GadgetID") {
                const exists = names.has(target);
                if (!exists)
                    warnings.push({ model, field, code: "relation-target-missing", message: `${model}.${field} points at ${target}, which is not ported; stored as a plain id with no foreign key.` });
                const key = `${field}Id`;
                add({
                    field, key, column: `${snake(field)}_id`, gadgetType: "belongsTo", pg: "gadgetId", notNull: false, origin: "snapshot", flags: indexFlags(shopifyOptions(schema, field)),
                    references: { model: target, table: snake(target), foreignKey: exists && target !== model },
                });
                relations.push({ kind: "belongsTo", field, column: key, model: target });
            }
            else if (!names.has(target)) {
                warnings.push({ model, field, code: "inverse-unresolved", message: `${model}.${field} points at ${target}, which is not ported; kept out of the manifest.` });
            }
            else {
                relations.push({ kind: isConnection ? "hasMany" : "hasOne", field, model: target });
            }
        }
    }
    return {
        name: model,
        table: snake(model),
        gadgetStorageKey: schema.storageKey,
        comment: schema.comment,
        shopify: resource ? { resource } : undefined,
        externalId,
        ...(schema.searchIndex === false ? { searchIndex: false } : {}),
        columns,
        relations,
        scope: { scope: "global", reason: "unclassified" },
    };
}
function indexFlags(options) {
    const o = options;
    const flags = {};
    if (o?.filterIndex === false)
        flags.filterIndex = false;
    if (o?.searchIndex === false)
        flags.searchIndex = false;
    return flags;
}
function shopifyOptions(schema, field) {
    const o = schema.shopify?.fields?.[field];
    return o && typeof o === "object" ? o : undefined;
}
function convertField(model, field, def, names, fields, options, warnings, origin) {
    const type = def.type;
    if (!isKnownFieldType(type))
        throw new PortSchemaError(`${model}.${field}: unknown Gadget field type "${type}"`);
    if (FIELD_TYPES[type].status === "unsupported") {
        const message = `${model}.${field} has unsupported type ${type}: ${FIELD_TYPES[type].note}`;
        if (!options.allowUnsupported)
            throw new PortSchemaError(message);
        warnings.push({ model, field, code: "unsupported-field-type", message });
        return undefined;
    }
    const required = def.validations?.required === true && options.requiredAsNotNull !== false;
    const base = { field, key: field, column: snake(field), gadgetType: type, notNull: required, origin, flags: indexFlags(def) };
    const validations = rest(def.validations ?? {}, ["required", "unique"]);
    if (Object.keys(validations).length)
        base.flags.validations = validations;
    const unique = def.validations?.unique;
    switch (type) {
        case "string":
        case "url":
        case "color":
        case "encryptedString":
        case "email":
        case "richText": {
            const column = { ...base, pg: "text", default: def.default };
            if (type === "encryptedString")
                column.flags.encrypted = true;
            if (type === "richText")
                column.flags.richText = true;
            if (type === "email")
                column.flags.email = true;
            if (unique)
                column.unique = unique === true ? {} : { scopeByKey: scopeKey(unique.scopeByField, fields, model, field) };
            return { column };
        }
        case "number": {
            const integer = def.decimals === 0;
            return { column: { ...base, pg: integer ? "bigint" : "doublePrecision", default: def.default, ...(unique ? { unique: unique === true ? {} : { scopeByKey: scopeKey(unique.scopeByField, fields, model, field) } } : {}) } };
        }
        case "boolean":
            return { column: { ...base, pg: "boolean", default: def.default } };
        case "dateTime":
            return { column: { ...base, pg: def.includeTime === false ? "date" : "timestamptz", default: def.default } };
        case "json":
            return { column: { ...base, pg: "jsonb", default: def.default } };
        case "file":
            return {
                column: {
                    ...base, notNull: false, ...(required ? { required: true } : {}),
                    pg: "jsonb", tsType: "StoredFile", flags: { ...base.flags, file: { allowPublicAccess: def.allowPublicAccess === true } },
                },
            };
        case "roleList":
            return { column: { ...base, pg: "textArray", default: def.default } };
        case "enum": {
            const multiple = def.acceptMultipleSelections === true;
            const defaultValue = def.default === undefined ? undefined : multiple ? [].concat(def.default) : def.default;
            return {
                column: {
                    ...base, pg: multiple ? "textArray" : "text", default: defaultValue,
                    enumOptions: def.options ?? [], enumCheck: def.acceptUnlistedOptions !== true,
                },
            };
        }
        case "belongsTo": {
            const target = def.parent?.model;
            if (!target)
                throw new PortSchemaError(`${model}.${field}: belongsTo without parent.model`);
            const exists = names.has(target);
            if (!exists)
                warnings.push({ model, field, code: "relation-target-missing", message: `${model}.${field} points at ${target}, which is not ported; stored as a plain id with no foreign key.` });
            const key = `${field}Id`;
            return {
                column: {
                    ...base, key, column: `${snake(field)}_id`, pg: "gadgetId",
                    references: { model: target, table: snake(target), foreignKey: exists && target !== model },
                    ...(unique ? { unique: unique === true ? {} : { scopeByKey: scopeKey(unique.scopeByField, fields, model, field) } } : {}),
                },
                relation: { kind: "belongsTo", field, column: key, model: target, required: required || undefined },
            };
        }
        case "hasMany":
        case "hasOne": {
            const child = def.children;
            if (!child)
                throw new PortSchemaError(`${model}.${field}: ${type} without children`);
            return { relation: { kind: type, field, model: child.model, inverseField: child.belongsToField } };
        }
        case "hasManyThrough": {
            if (!def.sibling || !def.join)
                throw new PortSchemaError(`${model}.${field}: hasManyThrough needs sibling and join`);
            return {
                relation: {
                    kind: "hasManyThrough", field, model: def.sibling.model, inverseField: def.sibling.relatedField,
                    through: { model: def.join.model, selfField: def.join.belongsToSelfField, siblingField: def.join.belongsToSiblingField },
                },
            };
        }
        default:
            throw new PortSchemaError(`${model}.${field}: no converter for ${type}`);
    }
}
function scopeKey(scopeByField, fields, model, field) {
    if (!scopeByField)
        throw new PortSchemaError(`${model}.${field}: unique.scopeByField is empty`);
    const target = fields[scopeByField];
    if (!target)
        throw new PortSchemaError(`${model}.${field}: unique.scopeByField names ${scopeByField}, which is not a field of ${model}`);
    return target.type === "belongsTo" ? `${scopeByField}Id` : scopeByField;
}
function rest(o, drop) {
    return Object.fromEntries(Object.entries(o).filter(([k]) => !drop.includes(k)));
}
function resolveInverseRelations(models, warnings) {
    for (const m of models) {
        m.relations = m.relations.map((rel) => {
            if ((rel.kind !== "hasMany" && rel.kind !== "hasOne") || rel.inverseField !== undefined)
                return rel;
            const child = models.find((x) => x.name === rel.model);
            const back = child.relations.filter((r) => r.kind === "belongsTo" && r.model === m.name);
            const preferred = back.find((r) => r.field === lowerFirst(m.name.replace(/^shopify/, ""))) ?? (back.length === 1 ? back[0] : undefined) ?? back[0];
            if (preferred)
                return { ...rel, inverseField: preferred.field };
            if (rel.kind === "hasMany") {
                const join = models.find((j) => j.relations.some((r) => r.kind === "belongsTo" && r.model === m.name) && j.relations.some((r) => r.kind === "belongsTo" && r.model === rel.model));
                if (join) {
                    const selfField = join.relations.find((r) => r.kind === "belongsTo" && r.model === m.name).field;
                    const siblingField = join.relations.find((r) => r.kind === "belongsTo" && r.model === rel.model).field;
                    return { kind: "hasManyThrough", field: rel.field, model: rel.model, through: { model: join.name, selfField, siblingField } };
                }
            }
            warnings.push({ model: m.name, field: rel.field, code: "inverse-unresolved", message: `${m.name}.${rel.field}: ${rel.model} has no belongsTo ${m.name}; the relation has no inverse field in the manifest.` });
            return rel;
        });
    }
}
function assignScopes(models, warnings) {
    const byName = new Map(models.map((m) => [m.name, m]));
    const direct = new Map();
    for (const m of models) {
        if (m.name === SHOP_MODEL)
            continue;
        const candidates = m.columns.filter((c) => c.gadgetType === "belongsTo" && c.references?.model === SHOP_MODEL);
        if (candidates.length === 0)
            continue;
        const pick = candidates.find((c) => c.field === "shop") ?? candidates[0];
        if (candidates.length > 1) {
            warnings.push({ model: m.name, code: "multiple-shop-links", message: `${m.name} links to ${SHOP_MODEL} through ${candidates.map((c) => c.field).join(", ")}; scoped by ${pick.field}.` });
        }
        direct.set(m.name, { field: pick.field, column: pick.key, nullable: !pick.notNull });
    }
    const resolve = (m, seen) => {
        if (m.name === SHOP_MODEL)
            return { scope: "root", column: "id" };
        const d = direct.get(m.name);
        if (d)
            return { scope: "shop", ...d };
        if (seen.has(m.name))
            return { scope: "global", reason: "belongsTo cycle without a Shop link" };
        seen.add(m.name);
        for (const c of m.columns) {
            if (c.gadgetType !== "belongsTo" || !c.references || c.references.model === m.name)
                continue;
            const parent = byName.get(c.references.model);
            if (!parent)
                continue;
            const rule = resolve(parent, seen);
            if (rule.scope === "shop") {
                return { scope: "via", path: [{ field: c.field, column: c.key, model: parent.name }], reason: `${m.name} has no Shop link of its own; reached through ${parent.name}.` };
            }
            if (rule.scope === "via") {
                return { scope: "via", path: [{ field: c.field, column: c.key, model: parent.name }, ...rule.path], reason: rule.reason };
            }
        }
        return { scope: "global", reason: "no belongsTo path to the Shop: not tenant data" };
    };
    for (const m of models)
        m.scope = resolve(m, new Set());
}
