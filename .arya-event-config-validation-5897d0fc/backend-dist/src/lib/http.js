import { ZodError } from "zod";
export class HttpError extends Error {
    status;
    constructor(status, message) {
        super(message);
        this.status = status;
        this.name = "HttpError";
    }
}
export class SanitizedInternalError extends HttpError {
    context;
    originalError;
    constructor(message, context, originalError) {
        super(500, message);
        this.context = context;
        this.originalError = originalError;
        this.name = "SanitizedInternalError";
    }
}
export function privateErrorHandler(context, publicMessage) {
    return (error, _req, _res, next) => {
        next(error instanceof HttpError || error instanceof ZodError
            ? error
            : new SanitizedInternalError(publicMessage, context, error));
    };
}
export function asyncHandler(handler) {
    return (req, res, next) => {
        Promise.resolve(handler(req, res, next)).catch(next);
    };
}
