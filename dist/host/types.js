export class NotImplementedYetError extends Error {
    ticket;
    constructor(what, ticket) {
        super(`${what} is not implemented yet`);
        this.name = "NotImplementedYetError";
        this.ticket = ticket;
    }
}
