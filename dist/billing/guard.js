import { Kind, parse, valueFromASTUntyped } from "graphql";
import { amountOf } from "./plans.js";
export const CHARGE_MUTATIONS = Object.freeze(["appSubscriptionCreate", "appPurchaseOneTimeCreate", "appUsageRecordCreate", "appSubscriptionLineItemUpdate"]);
export const BILLING_MUTATION = /^app(Subscription|Purchase|Usage|Credit|\w*Charge)/;
export const ALLOWED_BILLING_MUTATIONS = Object.freeze({
    appSubscriptionCancel: "ends a subscription (with prorate, Shopify credits the merchant); it cannot create or raise a charge",
});
const BULK = "bulkOperationRunMutation";
const MENTION = new RegExp(`\\b(${CHARGE_MUTATIONS.join("|")})\\b`);
const TRIGGER = /app\w*?(Subscription|Purchase|Usage|Credit|Charge)|bulkOperationRunMutation/i;
export class BillingRefusedError extends Error {
    mutation;
    reason;
    code = "billing_refused";
    constructor(mutation, reason) {
        super(`billing: refused ${mutation}: ${reason}. Declare the charge in defineApp({ billing }) exactly as it is sent (see the README, "Billing guard").`);
        this.mutation = mutation;
        this.reason = reason;
        this.name = "BillingRefusedError";
    }
}
export function checkAdminRequest(query, variables, ctx) {
    if (typeof query !== "string") {
        if (query !== undefined && query !== null)
            throw new BillingRefusedError("(unknown)", "the GraphQL query is not a string");
        return;
    }
    if (!TRIGGER.test(query))
        return;
    let doc;
    try {
        doc = parse(query);
    }
    catch (error) {
        throw new BillingRefusedError("(unparsed)", `the request looks like a billing write but does not parse (${error.message})`);
    }
    if (variables !== undefined && variables !== null && !isPlainObject(variables)) {
        throw new BillingRefusedError("(unread)", `the request looks like a billing write and its variables are not an object (got ${Array.isArray(variables) ? "an array" : typeof variables}), so its arguments cannot be read`);
    }
    const provided = (variables ?? {});
    const fragments = new Map();
    for (const def of doc.definitions)
        if (def.kind === Kind.FRAGMENT_DEFINITION)
            fragments.set(def.name.value, def);
    let checked = 0;
    const spread = new Set();
    const visit = (selectionSet, vars, mutation) => {
        for (const { field, root } of fieldsUnder(selectionSet, fragments, spread)) {
            const name = field.name.value;
            if (name === BULK)
                checkBulk(field, vars);
            else if (CHARGE_MUTATIONS.includes(name)) {
                const args = Object.fromEntries((field.arguments ?? []).map((a) => [a.name.value, valueFromASTUntyped(a.value, vars)]));
                checkCharge(name, args, ctx);
                checked++;
            }
            else if (root && mutation && BILLING_MUTATION.test(name) && !Object.hasOwn(ALLOWED_BILLING_MUTATIONS, name)) {
                throw new BillingRefusedError(name, "a billing mutation the guard does not check; only the declared charges can be sent");
            }
        }
    };
    for (const def of doc.definitions) {
        if (def.kind !== Kind.OPERATION_DEFINITION)
            continue;
        visit(def.selectionSet, { ...defaultsOf(def), ...provided }, def.operation === "mutation");
    }
    for (const [name, frag] of fragments)
        if (!spread.has(name))
            visit(frag.selectionSet, provided, false);
    if (!checked && MENTION.test(query)) {
        throw new BillingRefusedError(MENTION.exec(query)[1], "the request names a charge mutation but the guard found none to check");
    }
}
export function isPlainObject(v) {
    if (typeof v !== "object" || v === null || Array.isArray(v))
        return false;
    const proto = Object.getPrototypeOf(v);
    return proto === Object.prototype || proto === null;
}
function defaultsOf(op) {
    const out = {};
    for (const v of op.variableDefinitions ?? [])
        if (v.defaultValue)
            out[v.variable.name.value] = valueFromASTUntyped(v.defaultValue);
    return out;
}
function fieldsUnder(selectionSet, fragments, spread = new Set()) {
    const out = [];
    const walk = (set, root, seen) => {
        for (const sel of set?.selections ?? []) {
            if (sel.kind === Kind.FIELD) {
                out.push({ field: sel, root });
                walk(sel.selectionSet, false, seen);
            }
            else if (sel.kind === Kind.INLINE_FRAGMENT) {
                walk(sel.selectionSet, root, seen);
            }
            else if (sel.kind === Kind.FRAGMENT_SPREAD) {
                const name = sel.name.value;
                if (seen.has(name))
                    continue;
                spread.add(name);
                walk(fragments.get(name)?.selectionSet, root, new Set([...seen, name]));
            }
        }
    };
    walk(selectionSet, true, new Set());
    return out;
}
function checkBulk(field, vars) {
    const arg = field.arguments?.find((a) => a.name.value === "mutation");
    const text = arg ? valueFromASTUntyped(arg.value, vars) : undefined;
    if (typeof text !== "string")
        throw new BillingRefusedError(BULK, `its mutation argument cannot be read (got ${text === undefined ? "nothing" : typeof text})`);
    let inner;
    try {
        inner = parse(text);
    }
    catch (error) {
        throw new BillingRefusedError(BULK, `its mutation does not parse (${error.message})`);
    }
    const fragments = new Map();
    for (const def of inner.definitions)
        if (def.kind === Kind.FRAGMENT_DEFINITION)
            fragments.set(def.name.value, def);
    const sets = inner.definitions.flatMap((d) => (d.kind === Kind.OPERATION_DEFINITION || d.kind === Kind.FRAGMENT_DEFINITION ? [d.selectionSet] : []));
    for (const set of sets) {
        for (const { field: f, root } of fieldsUnder(set, fragments)) {
            const name = f.name.value;
            if (CHARGE_MUTATIONS.includes(name) || name === BULK || (root && BILLING_MUTATION.test(name))) {
                throw new BillingRefusedError(BULK, `it runs the billing mutation ${name}, which cannot be checked through a bulk operation`);
            }
        }
    }
    const named = MENTION.exec(text);
    if (named)
        throw new BillingRefusedError(BULK, `its mutation names ${named[1]}, which cannot be checked through a bulk operation`);
}
const sameMoney = (sent, declared) => amountOf(sent?.amount) === amountOf(declared.amount) && sent?.currencyCode === declared.currencyCode;
const show = (m) => (m && typeof m === "object" ? `${m.amount} ${m.currencyCode}` : JSON.stringify(m));
function checkTest(mutation, args, ctx) {
    if (!ctx.production && args.test !== true) {
        throw new BillingRefusedError(mutation, `outside production (GLOW_ENV is not "production") a charge must be sent with test: true (got ${JSON.stringify(args.test)})`);
    }
}
export function checkCharge(mutation, args, ctx) {
    const plans = ctx.billing?.plans ?? [];
    const oneTime = ctx.billing?.oneTime ?? [];
    switch (mutation) {
        case "appSubscriptionCreate": {
            const name = args.name;
            const plan = plans.find((p) => p.name === name);
            if (!plan)
                throw new BillingRefusedError(mutation, `the plan ${JSON.stringify(name)} is not declared (declared: ${plans.map((p) => JSON.stringify(p.name)).join(", ") || "none"})`);
            checkTest(mutation, args, ctx);
            const trial = args.trialDays ?? 0;
            if (trial !== (plan.trialDays ?? 0))
                throw new BillingRefusedError(mutation, `${plan.name}: trialDays ${JSON.stringify(args.trialDays)} is not the declared ${plan.trialDays ?? 0}`);
            checkLineItems(mutation, plan, args.lineItems);
            return;
        }
        case "appPurchaseOneTimeCreate": {
            const charge = oneTime.find((c) => c.name === args.name);
            if (!charge)
                throw new BillingRefusedError(mutation, `the one-time charge ${JSON.stringify(args.name)} is not declared (declared: ${oneTime.map((c) => JSON.stringify(c.name)).join(", ") || "none"})`);
            checkTest(mutation, args, ctx);
            if (!sameMoney(args.price, charge.price))
                throw new BillingRefusedError(mutation, `${charge.name}: price ${show(args.price)} is not the declared ${show(charge.price)}`);
            return;
        }
        case "appUsageRecordCreate": {
            const price = args.price;
            const amount = amountOf(price?.amount);
            const usagePlans = plans.filter((p) => p.usage);
            if (!usagePlans.length)
                throw new BillingRefusedError(mutation, "no declared plan bills usage");
            if (!(amount > 0))
                throw new BillingRefusedError(mutation, `the usage amount ${JSON.stringify(price?.amount)} is not a positive decimal`);
            const fits = usagePlans.some((p) => p.usage.cappedAmount.currencyCode === price?.currencyCode && amount <= amountOf(p.usage.maxRecordAmount ?? p.usage.cappedAmount.amount));
            if (!fits) {
                const caps = usagePlans.map((p) => `${p.name}: ${p.usage.maxRecordAmount ?? p.usage.cappedAmount.amount} ${p.usage.cappedAmount.currencyCode}`).join(", ");
                throw new BillingRefusedError(mutation, `a usage record of ${show(price)} is over every declared usage cap (${caps})`);
            }
            return;
        }
        case "appSubscriptionLineItemUpdate": {
            const capped = args.cappedAmount;
            if (!plans.some((p) => p.usage && sameMoney(capped, p.usage.cappedAmount))) {
                throw new BillingRefusedError(mutation, `the capped amount ${show(capped)} is not a declared usage cap`);
            }
            return;
        }
    }
}
function checkLineItems(mutation, plan, lineItems) {
    const items = Array.isArray(lineItems) ? lineItems : lineItems && typeof lineItems === "object" ? [lineItems] : [];
    let recurring = 0;
    let usage = 0;
    for (const item of items) {
        const p = item?.plan ?? {};
        const keys = Object.keys(p);
        if (keys.length !== 1 || !["appRecurringPricingDetails", "appUsagePricingDetails"].includes(keys[0])) {
            throw new BillingRefusedError(mutation, `${plan.name}: each line item's plan must be exactly one of appRecurringPricingDetails or appUsagePricingDetails`);
        }
        if (p.appRecurringPricingDetails) {
            recurring++;
            const d = p.appRecurringPricingDetails;
            if (!plan.price)
                throw new BillingRefusedError(mutation, `${plan.name}: a recurring price is sent but the plan declares none`);
            if (!sameMoney(d.price, plan.price))
                throw new BillingRefusedError(mutation, `${plan.name}: price ${show(d.price)} is not the declared ${show(plan.price)}`);
            const interval = d.interval ?? "EVERY_30_DAYS";
            if (interval !== (plan.interval ?? "EVERY_30_DAYS"))
                throw new BillingRefusedError(mutation, `${plan.name}: interval ${interval} is not the declared ${plan.interval ?? "EVERY_30_DAYS"}`);
            if (d.discount !== undefined && d.discount !== null)
                throw new BillingRefusedError(mutation, `${plan.name}: a discount is sent but none is declared`);
            const known = new Set(["price", "interval", "discount"]);
            for (const k of Object.keys(d))
                if (!known.has(k))
                    throw new BillingRefusedError(mutation, `${plan.name}: unexpected recurring field ${k}`);
        }
        else {
            usage++;
            const d = p.appUsagePricingDetails;
            if (!plan.usage)
                throw new BillingRefusedError(mutation, `${plan.name}: a usage line is sent but the plan declares none`);
            if (!sameMoney(d.cappedAmount, plan.usage.cappedAmount))
                throw new BillingRefusedError(mutation, `${plan.name}: capped amount ${show(d.cappedAmount)} is not the declared ${show(plan.usage.cappedAmount)}`);
            if (d.terms !== plan.usage.terms)
                throw new BillingRefusedError(mutation, `${plan.name}: usage terms ${JSON.stringify(d.terms)} are not the declared ${JSON.stringify(plan.usage.terms)}`);
        }
    }
    if (recurring !== (plan.price ? 1 : 0) || usage !== (plan.usage ? 1 : 0)) {
        throw new BillingRefusedError(mutation, `${plan.name}: the line items (${recurring} recurring, ${usage} usage) are not the declared ${plan.price ? 1 : 0} recurring and ${plan.usage ? 1 : 0} usage`);
    }
}
