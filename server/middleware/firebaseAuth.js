import firebaseAdmin from '../config/firebaseAdmin.js';
import User from '../models/User.js';
import { sendErrorResponse, redactSensitiveText } from '../utils/errorResponse.js';

export const firebaseAuth = async (req, res, next) => {
    let token = req.body?.firebaseToken;

    if (!token && req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
        token = req.headers.authorization.split(' ')[1];
    }

    if (!token) {
        return sendErrorResponse(res, {
            statusCode: 401,
            code: 'FIREBASE_TOKEN_MISSING',
            message: 'Google verification token is missing. Please sign in again.'
        });
    }

    if (!firebaseAdmin?.apps?.length) {
        console.error('[Firebase Auth] Firebase Admin SDK is not initialized.');
        return sendErrorResponse(res, {
            statusCode: 503,
            code: 'AUTH_SERVICE_UNAVAILABLE',
            message: 'Authentication service is temporarily unavailable. Please try email/password login or retry shortly.'
        });
    }

    try {
        const decodedToken = await firebaseAdmin.auth().verifyIdToken(token);
        const { uid, email, name, email_verified: emailVerified } = decodedToken;

        let user = await User.findOne({ firebaseUid: uid });

        if (!user && email) {
            const normalizedEmail = String(email).trim().toLowerCase();
            const existingByEmail = await User.findOne({ email: normalizedEmail });
            if (existingByEmail) {
                if (existingByEmail.firebaseUid && existingByEmail.firebaseUid !== uid) {
                    return sendErrorResponse(res, {
                        statusCode: 409,
                        code: 'ACCOUNT_CONFLICT',
                        message: 'An account with this email is already linked to another authentication profile.'
                    });
                }
                if (emailVerified !== true) {
                    return sendErrorResponse(res, {
                        statusCode: 403,
                        code: 'EMAIL_NOT_VERIFIED',
                        message: 'Please verify your email address with Google before linking this existing account.'
                    });
                }
                existingByEmail.firebaseUid = uid;
                if (!existingByEmail.name && name) existingByEmail.name = name;
                user = await existingByEmail.save();
            }
        }

        if (!user) {
            user = await User.create({
                firebaseUid: uid,
                email: email ? String(email).trim().toLowerCase() : undefined,
                name: name || 'User',
                role: email === 'dhruvpatel3768@gmail.com' ? 'admin' : 'user'
            });
        } else if (email === 'dhruvpatel3768@gmail.com' && user.role !== 'admin') {
            user.role = 'admin';
            await user.save();
        }

        req.user = user;
        req.firebaseUser = decodedToken;
        next();
    } catch (error) {
        if (error?.code === 11000) {
            return sendErrorResponse(res, {
                statusCode: 409,
                code: 'ACCOUNT_CONFLICT',
                message: 'Account conflict while syncing your profile. Please retry signing in.'
            });
        }

        const fbCode = String(error?.code || '');
        const isExpired = fbCode === 'auth/id-token-expired' || fbCode === 'auth/id-token-revoked';
        console.error(
            `[Firebase Auth] Token verify error (${fbCode || 'unknown'}):`,
            redactSensitiveText(error?.message)
        );
        return sendErrorResponse(res, {
            statusCode: 401,
            code: isExpired ? 'FIREBASE_TOKEN_EXPIRED' : 'FIREBASE_TOKEN_INVALID',
            message: 'Invalid or expired Google authentication token. Please sign in again.'
        });
    }
};
