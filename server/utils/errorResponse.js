import crypto from 'node:crypto';

const REDACT_PATTERN = /(mongodb\+srv:\/\/\S+|-----BEGIN\s+[A-Z ]*PRIVATE KEY-----[\s\S]*?-----END\s+[A-Z ]*PRIVATE KEY-----|Bearer\s+[A-Za-z0-9\-_.]+)/gi;

export function redactSensitiveText(input) {
    if (input === null || input === undefined) return '';
    return String(input).replace(REDACT_PATTERN, '[REDACTED]');
}

/**
 * Middleware that attaches a short request correlation ID for diagnostics and safe client error reporting.
 */
export function attachRequestId(req, res, next) {
    const incoming = req.headers?.['x-request-id'];
    const cleanIncoming =
        typeof incoming === 'string' && /^[A-Za-z0-9\-_.]{4,64}$/.test(incoming.trim())
            ? incoming.trim()
            : null;
    const requestId = cleanIncoming || crypto.randomUUID().slice(0, 12);
    req.requestId = requestId;
    if (typeof res?.setHeader === 'function') {
        res.setHeader('X-Request-Id', requestId);
    }
    next();
}

export function statusToDefaultCode(status) {
    switch (Number(status)) {
        case 400: return 'BAD_REQUEST';
        case 401: return 'UNAUTHORIZED';
        case 403: return 'FORBIDDEN';
        case 404: return 'NOT_FOUND';
        case 409: return 'CONFLICT';
        case 410: return 'GONE';
        case 413: return 'PAYLOAD_TOO_LARGE';
        case 422: return 'VALIDATION_ERROR';
        case 429: return 'RATE_LIMITED';
        case 503: return 'SERVICE_UNAVAILABLE';
        default: return 'INTERNAL_SERVER_ERROR';
    }
}

export function normalizeDomainError(error, fallbackMessage = 'An unexpected server error occurred.') {
    if (!error) {
        return {
            statusCode: 500,
            code: 'INTERNAL_SERVER_ERROR',
            message: fallbackMessage
        };
    }

    // Express body-parser malformed JSON
    if (error.type === 'entity.parse.failed' || (error instanceof SyntaxError && error.status === 400)) {
        return {
            statusCode: 400,
            code: 'INVALID_JSON',
            message: 'Malformed JSON in request body.'
        };
    }

    if (error.type === 'entity.too.large' || error.status === 413) {
        return {
            statusCode: 413,
            code: 'PAYLOAD_TOO_LARGE',
            message: 'Request payload exceeds the maximum allowed size.'
        };
    }

    // Mongoose validation error -> 422 + safe fieldErrors
    if (error.name === 'ValidationError' && error.errors && typeof error.errors === 'object') {
        const fieldErrors = {};
        for (const [key, val] of Object.entries(error.errors)) {
            fieldErrors[key] = redactSensitiveText(val?.message || 'Invalid value.');
        }
        const firstMsg = Object.values(fieldErrors)[0] || 'Validation failed.';
        return {
            statusCode: 422,
            code: 'VALIDATION_ERROR',
            message: firstMsg,
            fieldErrors
        };
    }

    // Mongoose ObjectId cast failure -> 400
    if (error.name === 'CastError') {
        return {
            statusCode: 400,
            code: 'INVALID_IDENTIFIER',
            message: 'Invalid identifier format.',
            ...(error.path ? { fieldErrors: { [error.path]: 'Invalid ID format.' } } : {})
        };
    }

    // Mongo duplicate key error -> 409
    if (error.code === 11000) {
        const dupFields = error.keyPattern ? Object.keys(error.keyPattern) : [];
        const fieldErrors = {};
        for (const f of dupFields) {
            fieldErrors[f] = 'Already exists.';
        }
        return {
            statusCode: 409,
            code: 'DUPLICATE_CONFLICT',
            message: 'A duplicate record already exists.',
            ...(Object.keys(fieldErrors).length > 0 ? { fieldErrors } : {})
        };
    }

    // Known domain errors carry an explicit statusCode (< 500)
    const explicitStatus = Number(error.statusCode || error.status);
    if (Number.isInteger(explicitStatus) && explicitStatus >= 400 && explicitStatus < 500) {
        return {
            statusCode: explicitStatus,
            code: error.code || statusToDefaultCode(explicitStatus),
            message: redactSensitiveText(error.message || fallbackMessage),
            ...(error.fieldErrors && typeof error.fieldErrors === 'object' ? { fieldErrors: error.fieldErrors } : {}),
            ...(error.details && typeof error.details === 'object' ? { details: error.details } : {})
        };
    }

    return {
        statusCode: explicitStatus === 503 ? 503 : 500,
        code: explicitStatus === 503 ? 'SERVICE_UNAVAILABLE' : 'INTERNAL_SERVER_ERROR',
        message: fallbackMessage
    };
}

/**
 * Sends a backward-compatible structured API error response without leaking stack traces or secrets.
 */
export function sendErrorResponse(res, {
    statusCode = 500,
    code = null,
    message = 'An unexpected server error occurred.',
    fieldErrors = null,
    details = null,
    requestId = null,
    extra = null
} = {}) {
    const reqId = requestId || res?.req?.requestId || null;
    const body = {
        success: false,
        code: code || statusToDefaultCode(statusCode),
        message: redactSensitiveText(message),
        ...(fieldErrors && Object.keys(fieldErrors).length > 0 ? { fieldErrors } : {}),
        ...(details && typeof details === 'object' ? { details } : {}),
        ...(reqId ? { requestId: reqId } : {}),
        ...(extra && typeof extra === 'object' ? extra : {})
    };
    return res.status(statusCode).json(body);
}

/**
 * Reusable controller catch handler converting known domain errors cleanly while redacting 5xx internals.
 */
export function respondWithDomainError(res, error, fallbackMessage = 'Operation failed. Please try again.', { logLabel = '[API Error]', domainErrorClasses = [] } = {}) {
    const isKnownDomain = domainErrorClasses.some((Cls) => Cls && error instanceof Cls);
    const normalized = isKnownDomain
        ? {
            statusCode: Number(error.statusCode) || 400,
            code: error.code || statusToDefaultCode(error.statusCode || 400),
            message: redactSensitiveText(error.message || fallbackMessage),
            ...(error.fieldErrors ? { fieldErrors: error.fieldErrors } : {}),
            ...(error.details ? { details: error.details } : {})
        }
        : normalizeDomainError(error, fallbackMessage);

    if (normalized.statusCode >= 500) {
        const reqId = res?.req?.requestId ? ` reqId=${res.req.requestId}` : '';
        console.error(`${logLabel}${reqId}:`, redactSensitiveText(error?.stack || error?.message || error));
    }

    return sendErrorResponse(res, normalized);
}

/**
 * Final Express 4-arg error middleware ensuring malformed JSON and uncaught throws never return HTML/stack traces.
 */
export function globalErrorHandler(err, req, res, next) {
    if (res.headersSent) {
        return next(err);
    }
    const normalized = normalizeDomainError(err, 'An unexpected server error occurred.');
    if (normalized.statusCode >= 500) {
        console.error(
            `[UnhandledError] reqId=${req?.requestId || 'none'} ${req?.method || ''} ${req?.originalUrl || ''}:`,
            redactSensitiveText(err?.stack || err?.message || err)
        );
    }
    return sendErrorResponse(res, {
        ...normalized,
        requestId: req?.requestId || null
    });
}
