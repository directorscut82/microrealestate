import * as Express from 'express';
import * as JWT from 'jsonwebtoken';
import {
  ApplicationServicePrincipal,
  CollectionTypes,
  ConnectionRole,
  ConnectionType,
  InternalServicePrincipal,
  MongooseDocument,
  ServiceRequest,
  ServiceResponse,
  UserServicePrincipal
} from '@microrealestate/types';
import logger from './logger.js';
import Realm from '../collections/realm.js';
import ServiceError from './serviceerror.js';

/**
 * Minimal contract for the redis client we use in middlewares. We only need a
 * `get` to verify session-token presence (revocation check). Defining it here
 * keeps the middleware decoupled from the concrete RedisClient class so it
 * can be unit-tested with a stub.
 */
export interface RevocationStore {
  get: (key: string) => Promise<string | null>;
}

type ErrorBodyType = {
  status: number;
  message: string;
  // The server wrote `message` in Greek (an error that carries el === true).
  el?: true;
  stack?: string;
};

interface AsyncRequestHandler {
  (
    req: Express.Request,
    res: Express.Response,
    next: Express.NextFunction
  ): Promise<void | never | Express.Response> | void | Express.Response;
}

export function asyncWrapper(cb: AsyncRequestHandler): Express.Handler {
  return (req, res, next) => {
    let result: unknown;
    try {
      result = cb(req, res, next);
    } catch (error) {
      // what express's own router does with a handler that throws
      return next(error);
    }
    // A handler that is not async returns nothing (or the response): calling `.catch` on
    // it threw AFTER the answer had gone, and the error handler then tried to answer again.
    if (typeof (result as Promise<unknown> | undefined)?.catch === 'function') {
      return (result as Promise<unknown>).catch(next);
    }
  };
}

export function errorHandler(
  error: ServiceError | Error,
  req: Express.Request,
  res: Express.Response<ErrorBodyType>,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  next: Express.NextFunction
) {
  // Resolve the response status: ServiceError owns statusCode; other Express
  // / body-parser errors carry status or statusCode (e.g. PayloadTooLargeError
  // with statusCode 413). Fall back to 500 only when nothing meaningful is
  // attached.
  const anyErr = error as any;
  let status = 500;
  let message = error.message;
  if (error instanceof ServiceError && error.statusCode) {
    status = error.statusCode;
  } else if (anyErr?.name === 'MulterError') {
    // P2.3 / M5: multer surfaces upload limits as MulterError with codes
    // (LIMIT_FILE_SIZE, LIMIT_FILE_COUNT, LIMIT_UNEXPECTED_FILE, etc.).
    // Without this branch the asyncWrapper-caught error fell through to
    // the generic 500 path, hiding a recoverable user-input problem
    // behind an opaque "internal server error". 413 maps cleanly onto
    // LIMIT_FILE_SIZE; everything else (wrong field name, too many
    // files) is a malformed-request 422 the client should surface.
    status = anyErr.code === 'LIMIT_FILE_SIZE' ? 413 : 422;
  } else if (Number.isFinite(anyErr?.status)) {
    status = Number(anyErr.status);
  } else if (Number.isFinite(anyErr?.statusCode)) {
    status = Number(anyErr.statusCode);
  } else if (
    anyErr?.code === 11000 ||
    anyErr?.code === 11001 ||
    anyErr?.name === 'MongoServerError' && anyErr?.code === 11000
  ) {
    // Wave-21 C30-B5: convert raw mongo duplicate-key errors into 409 with a
    // sanitized message. The native E11000 message includes the offending
    // value and full index name — useful in logs but not safe to surface to
    // the client (it leaks index names and document content).
    status = 409;
    message = 'Duplicate resource: a record with this identifier already exists';
  }

  const responseBody: ErrorBodyType = {
    status,
    message
  };

  // Only the boolean, only as the error's own property: the screens print a server's text
  // on the strength of this mark.
  if (
    Object.prototype.hasOwnProperty.call(error, 'el') &&
    anyErr.el === true
  ) {
    responseBody.el = true;
  }

  // Stack is gated by an explicit DEBUG_ERRORS=true flag rather than the
  // implicit NODE_ENV !== 'production' check. The stricter gate prevents
  // accidentally leaking stack traces in staging / dev-flavoured prod
  // builds where NODE_ENV happens to not be set to "production".
  if (process.env.DEBUG_ERRORS === 'true') {
    responseBody.stack = error.stack;
  }

  // Winston's `logger.error(errorObject)` historically dropped the message
  // on this codebase, leaving empty `[object Object]` log lines. Stringify
  // explicitly so the message and stack land in the log output.
  logger.error(error.stack || error.message || String(error));
  res.status(responseBody.status).json(responseBody);
}

export function needAccessToken(
  accessTokenSecret: string | undefined,
  revocationStore?: RevocationStore
): (
  req: Express.Request,
  res: Express.Response,
  next: Express.NextFunction
) => void | Promise<void | Express.Response> {
  return async (
    request: Express.Request,
    res: Express.Response,
    next: Express.NextFunction
  ) => {
    const req = request as ServiceRequest;
    if (!accessTokenSecret) {
      logger.error('accessTokenSecret not set');
      return res.sendStatus(401);
    }

    let accessToken;
    let isSessionCookie = false;
    // landlord api sends accessToken in the authorization header
    if (req.headers.authorization) {
      accessToken = req.headers.authorization.split(' ')[1];
    }

    // tenant api sends accessToken in the sessionToken cookie
    if (!req.headers.authorization && req.cookies && req.cookies.sessionToken) {
      accessToken = req.cookies.sessionToken;
      isSessionCookie = true;
    }

    if (!accessToken) {
      logger.warn('accessToken not passed in the request');
      return res.sendStatus(401);
    }

    try {
      const decoded = JWT.verify(
        accessToken,
        accessTokenSecret,
        { algorithms: ['HS256'] }
      ) as JWT.JwtPayload;

      // Bearer access tokens are stateless by design and rotate every ~5 min,
      // so we never check Redis for them (perf cost + no logout primitive).
      // Tenant sessionToken cookies are long-lived. The /signout handler
      // deletes them from Redis to revoke the session, so we MUST verify the
      // token is still present here — otherwise the cookie keeps working
      // after signout.
      if (isSessionCookie && revocationStore) {
        const stored = await revocationStore.get(accessToken);
        if (!stored) {
          logger.warn('sessionToken revoked or expired in store');
          return res.sendStatus(401);
        }
      }
      if (decoded.account) {
        const user: UserServicePrincipal = {
          type: 'user',
          email: decoded.account.email,
          role: decoded.account.role
        };
        req.user = user;
      } else if (decoded.application) {
        const user: ApplicationServicePrincipal = {
          type: 'application',
          clientId: decoded.application.clientId
        };
        req.user = user;
      } else if (decoded.service) {
        const user: InternalServicePrincipal = {
          type: 'service',
          serviceId: decoded.service.serviceId,
          realmId: decoded.service.realmId,
          role: decoded.service.role
        };
        req.user = user;
      } else {
        logger.warn('accessToken is invalid');
        return res.sendStatus(401);
      }
    } catch (error) {
      logger.warn('jwt verification failed', {
        error: (error as Error)?.message,
        name: (error as Error)?.name
      });
      return res.sendStatus(401);
    }

    next();
  };
}

export function checkOrganization() {
  return async (
    request: Express.Request,
    response: Express.Response,
    next: Express.NextFunction
  ) => {
    const req = request as ServiceRequest;
    const res = response as ServiceResponse;

    // skip organization checks when request comes from tenantapi with sessionToken cookie
    if (!req.headers.authorization && req.cookies.sessionToken) {
      // Best-effort: if the session token (or organizationid header)
      // carries an organizationId, resolve req.realm so downstream code
      // doesn't crash dereferencing req.realm. We deliberately do NOT
      // jwt-verify here — the auth middleware already validated the token
      // against ACCESS_TOKEN_SECRET; we only peek at unverified claims to
      // pull the realmId. If nothing is available we fall through to next()
      // preserving the previous behavior.
      try {
        let orgIdCandidate: string | undefined;

        const sessionToken = req.cookies.sessionToken;
        if (typeof sessionToken === 'string') {
          const decoded = JWT.decode(sessionToken) as JWT.JwtPayload | null;
          if (decoded) {
            if (typeof decoded.organizationId === 'string') {
              orgIdCandidate = decoded.organizationId;
            } else if (
              decoded.account &&
              typeof (decoded.account as any).organizationId === 'string'
            ) {
              orgIdCandidate = (decoded.account as any).organizationId;
            }
          }
        }

        if (
          !orgIdCandidate &&
          typeof req.headers.organizationid === 'string'
        ) {
          orgIdCandidate = req.headers.organizationid;
        }

        if (
          orgIdCandidate &&
          /^[a-f0-9]{24}$/i.test(orgIdCandidate)
        ) {
          const realmDoc = (
            await Realm.findOne<MongooseDocument<CollectionTypes.Realm>>({
              _id: orgIdCandidate
            })
          )?.toObject();
          if (realmDoc) {
            realmDoc._id = String(realmDoc._id);
            req.realm = realmDoc;
          }
        }
      } catch (err) {
        logger.warn('failed to resolve realm for sessionToken request', {
          error: (err as Error)?.message
        });
      }
      return next();
    }

    switch (req.user.type) {
      case 'user':
        // for the current user, add all subscribed organizations in request object.
        // Sort by _id (creation order) — WITHOUT an explicit sort Mongo returns
        // natural (physical) order, which changes when a document is deleted and
        // re-inserted. A database RESTORE does exactly that, which moved the
        // user's original realm to the end and made the frontend's items[0]
        // auto-select a DIFFERENT organization after login (live incident,
        // July 2026: landed in a stale test realm after a restore round-trip).
        req.realms = (
          await Realm.find<MongooseDocument<CollectionTypes.Realm>>({
            members: { $elemMatch: { email: req.user.email } }
          }).sort({ _id: 1 })
        )
          .map((realm) => realm.toObject())
          .map((realm) => {
            realm._id = String(realm._id);
            return realm;
          });
        break;
      case 'application': {
        // for the current application access, add only the associated realm
        const realm = (
          await Realm.findOne<MongooseDocument<CollectionTypes.Realm>>({
            applications: { $elemMatch: { clientId: req.user.clientId } }
          })
        )?.toObject();
        if (realm) {
          realm._id = String(realm._id);
          req.realms = [realm];
        } else {
          req.realms = [];
        }
        break;
      }
      case 'service': {
        // for the current service access, add only the associated realm
        const realm = (
          await Realm.findOne<MongooseDocument<CollectionTypes.Realm>>({
            _id: req.user.realmId
          })
        )?.toObject();
        if (realm) {
          realm._id = String(realm._id);
          req.realms = [realm];
        } else {
          req.realms = [];
        }
        break;
      }
      default:
        logger.error(
          'checkOrganization: Invalid request received: neither user nor application'
        );
        return res.sendStatus(500);
    }

    // skip organization checks when fetching them
    if (req.path === '/realms') {
      return next();
    }

    // For other requests

    // check if organizationid header exists
    const organizationId = req.headers.organizationid;
    if (!organizationId) {
      logger.warn('organizationId not passed in request');
      return res.sendStatus(404);
    }
    // Validate organizationId format (must be a valid MongoDB ObjectId)
    if (typeof organizationId !== 'string' || !/^[a-f0-9]{24}$/i.test(organizationId)) {
      logger.warn('invalid organizationId format in request');
      return res.sendStatus(404);
    }

    // add organization in request object
    req.realm = (
      await Realm.findOne<MongooseDocument<CollectionTypes.Realm>>({
        _id: organizationId
      })
    )?.toObject();

    if (!req.realm) {
      // send 404 if req.realm is not set
      logger.warn('impossible to set organizationId in request');
      return res.sendStatus(404);
    }

    req.realm._id = String(req.realm._id);

    // current user is not a member of the organization
    if (!req.realms.find(({ _id }) => _id === req.realm?._id)) {
      // 403 = authenticated but not authorized for this org. 404 is reserved
      // for "the org doesn't exist at all" — semantics matter here for the
      // frontend, which uses 403 to redirect to the org-picker rather than
      // showing a generic "not found" screen on a revoked-member case.
      logger.warn('current user is not a member of the organization');
      return res.status(403).json({
        status: 403,
        message: 'You are not a member of this organization'
      });
    }

    // resolve the role for the current realm
    switch (req.user.type) {
      case 'user': {
        const user = req.user as UserServicePrincipal;
        user.role = req.realm.members.find(
          ({ email }) => email === user.email
        )?.role;
        break;
      }
      case 'application':
        req.user.role = req.realm.applications.find(
          ({ clientId }) =>
            clientId === (req.user as ApplicationServicePrincipal).clientId
        )?.role;
        break;
    }
    if (!req.user.role) {
      logger.warn('current user could no be found within realm');
      return res.sendStatus(404);
    }

    next();
  };
}

export function onlyRoles(roles: [ConnectionRole, ...ConnectionRole[]]) {
  return (
    request: Express.Request,
    response: Express.Response,
    next: Express.NextFunction
  ) => {
    const req = request as ServiceRequest;
    const res = response as ServiceResponse;

    if (!req.user) {
      logger.warn('user not set in request');
      return res.sendStatus(401);
    }

    if (!req.user.role) {
      logger.warn('role not set in user');
      return res.sendStatus(401);
    }

    if (!roles.includes(req.user.role)) {
      logger.warn('user does not have required role');
      return res.sendStatus(403);
    }

    next();
  };
}

export function notRoles(roles: [ConnectionRole, ...ConnectionRole[]]) {
  return (
    request: Express.Request,
    response: Express.Response,
    next: Express.NextFunction
  ) => {
    const req = request as ServiceRequest;
    const res = response as ServiceResponse;
    if (!req.user) {
      logger.warn('user not set in request');
      return res.sendStatus(401);
    }

    if (!req.user.role) {
      return next();
    }

    if (roles.includes(req.user.role)) {
      logger.warn('user has forbidden role');
      return res.sendStatus(403);
    }

    next();
  };
}

export function onlyTypes(types: [ConnectionType, ...ConnectionType[]]) {
  return (
    request: Express.Request,
    response: Express.Response,
    next: Express.NextFunction
  ) => {
    const req = request as ServiceRequest;
    const res = response as ServiceResponse;

    if (!req.user) {
      logger.warn('user not set in request');
      return res.sendStatus(401);
    }

    if (!req.user.type) {
      logger.warn('type not set in user');
      return res.sendStatus(401);
    }

    if (!types.includes(req.user.type)) {
      logger.warn('user does not have required type');
      return res.sendStatus(403);
    }

    next();
  };
}
