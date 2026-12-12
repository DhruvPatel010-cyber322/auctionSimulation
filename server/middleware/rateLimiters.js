import rateLimit from 'express-rate-limit';

function parsePositiveInt(rawValue, fallback) {
    const num = Number(rawValue);
    return Number.isInteger(num) && num > 0 ? num : fallback;
}

export const LOGIN_RATE_LIMIT_DEFAULTS = {
    windowMs: parsePositiveInt(process.env.LOGIN_RATE_LIMIT_WINDOW_MS, 15 * 60 * 1000),
    max: parsePositiveInt(process.env.LOGIN_RATE_LIMIT_MAX, 15),
    skipSuccessfulRequests: true
};

export const AUTH_ACTION_RATE_LIMIT_DEFAULTS = {
    windowMs: parsePositiveInt(process.env.AUTH_ACTION_RATE_LIMIT_WINDOW_MS, 15 * 60 * 1000),
    max: parsePositiveInt(process.env.AUTH_ACTION_RATE_LIMIT_MAX, 60)
};

function computeRetryAfterSeconds(req, windowMs) {
    const resetTime = req.rateLimit?.resetTime;
    if (resetTime instanceof Date) {
        return Math.max(1, Math.ceil((resetTime.getTime() - Date.now()) / 1000));
    }
    return Math.max(1, Math.ceil(windowMs / 1000));
}

/**
 * Creates a sliding/fixed-window Express rate limiter for login endpoints.
 * Counts failed attempts (`skipSuccessfulRequests: true`) by default so valid
 * users and team switches are not throttled while repeated invalid attempts return HTTP 429.
 * Designed for single-instance Express deployment (in-memory store; resets on server restart).
 */
export function createLoginRateLimiter(overrides = {}) {
    const windowMs = parsePositiveInt(overrides.windowMs, LOGIN_RATE_LIMIT_DEFAULTS.windowMs);
    const max = parsePositiveInt(overrides.max, LOGIN_RATE_LIMIT_DEFAULTS.max);
    const skipSuccessfulRequests =
        typeof overrides.skipSuccessfulRequests === 'boolean'
            ? overrides.skipSuccessfulRequests
            : LOGIN_RATE_LIMIT_DEFAULTS.skipSuccessfulRequests;

    return rateLimit({
        windowMs,
        max,
        skipSuccessfulRequests,
        standardHeaders: true,
        legacyHeaders: false,
        handler: (req, res) => {
            const retryAfterSeconds = computeRetryAfterSeconds(req, windowMs);
            return res.status(429).json({
                message: 'Too many login attempts. Please wait a few minutes and try again.',
                code: 'RATE_LIMIT_EXCEEDED',
                retryAfterSeconds
            });
        },
        ...overrides,
        windowMs,
        max,
        skipSuccessfulRequests
    });
}

/**
 * Creates a general rate limiter for sensitive account actions
 * such as password changes, username setup, or admin session exchanges.
 */
export function createAuthActionRateLimiter(overrides = {}) {
    const windowMs = parsePositiveInt(overrides.windowMs, AUTH_ACTION_RATE_LIMIT_DEFAULTS.windowMs);
    const max = parsePositiveInt(overrides.max, AUTH_ACTION_RATE_LIMIT_DEFAULTS.max);

    return rateLimit({
        windowMs,
        max,
        standardHeaders: true,
        legacyHeaders: false,
        handler: (req, res) => {
            const retryAfterSeconds = computeRetryAfterSeconds(req, windowMs);
            return res.status(429).json({
                message: 'Too many authentication requests. Please try again shortly.',
                code: 'RATE_LIMIT_EXCEEDED',
                retryAfterSeconds
            });
        },
        ...overrides,
        windowMs,
        max
    });
}

export const loginRateLimiter = createLoginRateLimiter();
export const authActionRateLimiter = createAuthActionRateLimiter();
