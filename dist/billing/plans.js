export const BILLING_INTERVALS = Object.freeze(["EVERY_30_DAYS", "ANNUAL"]);
export function amountOf(v) {
    if (typeof v === "number")
        return Number.isFinite(v) ? v : NaN;
    if (typeof v === "string" && /^\s*\d+(\.\d+)?\s*$/.test(v))
        return Number(v);
    return NaN;
}
export function validateBilling(billing) {
    const problems = [];
    if (!billing || typeof billing !== "object")
        throw new Error("billing must be an object: { plans, oneTime }");
    const money = (where, m) => {
        if (!m || typeof m !== "object")
            return problems.push(`${where} must be { amount, currencyCode }`);
        if (!(amountOf(m.amount) > 0))
            problems.push(`${where}.amount must be a positive decimal (got ${JSON.stringify(m.amount)})`);
        if (typeof m.currencyCode !== "string" || !/^[A-Z]{3}$/.test(m.currencyCode))
            problems.push(`${where}.currencyCode must be a 3-letter ISO code (got ${JSON.stringify(m.currencyCode)})`);
    };
    const names = new Set();
    for (const [i, p] of (billing.plans ?? []).entries()) {
        const where = `billing.plans[${i}]`;
        if (!p || typeof p.name !== "string" || !p.name.trim()) {
            problems.push(`${where}.name must be a non-empty string`);
            continue;
        }
        if (names.has(p.name))
            problems.push(`${where}: the plan name ${JSON.stringify(p.name)} is declared twice`);
        names.add(p.name);
        if (!p.price && !p.usage)
            problems.push(`${where} (${p.name}) needs a price, a usage line, or both`);
        if (p.price)
            money(`${where}.price`, p.price);
        if (p.interval !== undefined && !BILLING_INTERVALS.includes(p.interval))
            problems.push(`${where}.interval must be one of ${BILLING_INTERVALS.join(", ")}`);
        if (p.trialDays !== undefined && !(Number.isInteger(p.trialDays) && p.trialDays >= 0 && p.trialDays <= 1000))
            problems.push(`${where}.trialDays must be a whole number of days`);
        if (p.usage) {
            money(`${where}.usage.cappedAmount`, p.usage.cappedAmount);
            if (typeof p.usage.terms !== "string" || !p.usage.terms.trim())
                problems.push(`${where}.usage.terms must be the usage terms shown to the merchant`);
            if (p.usage.maxRecordAmount !== undefined) {
                const max = amountOf(p.usage.maxRecordAmount);
                if (!(max > 0))
                    problems.push(`${where}.usage.maxRecordAmount must be a positive decimal`);
                else if (max > amountOf(p.usage.cappedAmount?.amount))
                    problems.push(`${where}.usage.maxRecordAmount is above the capped amount`);
            }
        }
    }
    const oneNames = new Set();
    for (const [i, c] of (billing.oneTime ?? []).entries()) {
        const where = `billing.oneTime[${i}]`;
        if (!c || typeof c.name !== "string" || !c.name.trim()) {
            problems.push(`${where}.name must be a non-empty string`);
            continue;
        }
        if (oneNames.has(c.name))
            problems.push(`${where}: the charge name ${JSON.stringify(c.name)} is declared twice`);
        oneNames.add(c.name);
        money(`${where}.price`, c.price);
    }
    if (problems.length)
        throw new Error(`billing: ${problems.join("; ")}`);
}
