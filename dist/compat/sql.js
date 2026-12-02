export class Sql {
    params = [];
    p(value) {
        this.params.push(value);
        return `$${this.params.length}`;
    }
    #alias = 0;
    alias() {
        return `t${this.#alias++}`;
    }
}
const IDENT = /^[a-z_][a-z0-9_]*$/;
export function q(name) {
    if (!IDENT.test(name))
        throw new Error(`compat: unsafe SQL identifier ${JSON.stringify(name)}`);
    return `"${name}"`;
}
