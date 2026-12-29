import { existsSync } from 'node:fs';
import { join } from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { sessionMiddleware } from './auth';
import { buildRouter } from './routes';
import { HttpError, type Ctx } from './util';

/** "https://{s}.tiles.example/{z}/{x}/{y}.png" → "https://*.tiles.example" for the Content-Security-Policy. */
function cspSource(urlTemplate: string): string | null {
  const m = urlTemplate.match(/^(https?:\/\/)([^/]+)/);
  return m ? m[1] + m[2].replace('{s}', '*') : null;
}

export function createApp(ctx: Ctx, opts: { staticDir?: string } = {}) {
  const app = express();
  app.disable('x-powered-by');
  if (ctx.config.trustProxy) app.set('trust proxy', 1);

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          // Leaflet positions the map with inline styles.
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:', 'blob:', cspSource(ctx.config.tileUrl)].filter((s): s is string => Boolean(s)),
          connectSrc: ["'self'", cspSource(ctx.config.geocoderUrl)].filter((s): s is string => Boolean(s)),
          fontSrc: ["'self'", 'data:'],
          objectSrc: ["'none'"],
          frameAncestors: ["'none'"],
          upgradeInsecureRequests: null,
        },
      },
      crossOriginEmbedderPolicy: false,
    }),
  );

  const api = express.Router();
  api.use(express.json({ limit: '100kb' }));

  // Defence in depth against cross-site request forgery, on top of SameSite cookies:
  // a browser always sends Origin on cross-site writes, and it has to be our own.
  api.use((req, _res, next) => {
    const origin = req.get('origin');
    if (req.method !== 'GET' && req.method !== 'HEAD' && origin) {
      let originHost: string | null = null;
      try {
        originHost = new URL(origin).host;
      } catch {
        /* malformed Origin header */
      }
      if (originHost !== req.host) return next(new HttpError(403, 'Cross-site request blocked.', 'csrf'));
    }
    next();
  });

  if (ctx.config.rateLimit) {
    const limited = (_req: Request, _res: Response, next: NextFunction) =>
      next(new HttpError(429, 'Too many requests. Give it a minute and try again.', 'rate_limited'));
    api.use(rateLimit({ windowMs: 5 * 60_000, limit: 1500, standardHeaders: 'draft-8', legacyHeaders: false, handler: limited }));
    api.use('/auth', rateLimit({ windowMs: 15 * 60_000, limit: 40, standardHeaders: 'draft-8', legacyHeaders: false, handler: limited }));
    // Uploads are what can fill the disk, so sending pictures has a small budget of its own. Eight photos for an activity fit many times over.
    api.post(['/images', '/me/avatar'], rateLimit({ windowMs: 5 * 60_000, limit: 60, standardHeaders: 'draft-8', legacyHeaders: false, handler: limited }));
    // Switching two-step login on or off takes a password or a code, so it gets a budget as tight as logging in does,
    // and one of its own. Looking up whether it is on is no guess at anything, and stays free.
    api.use(
      '/me/2fa',
      rateLimit({ windowMs: 15 * 60_000, limit: 40, standardHeaders: 'draft-8', legacyHeaders: false, handler: limited, skip: (req) => req.method === 'GET' }),
    );
  }

  api.use(sessionMiddleware(ctx));
  api.use(buildRouter(ctx));
  api.use((_req, _res, next) => next(new HttpError(404, 'Not found', 'not_found')));
  app.use('/api', api);

  // In production the same server also hands out the built web app.
  const staticDir = opts.staticDir;
  if (staticDir && existsSync(join(staticDir, 'index.html'))) {
    app.use(express.static(staticDir, { index: false, maxAge: '1h' }));
    app.use((req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return next();
      // With `root`, only the file name is checked for dotfiles, not the folders the checkout lives in.
      res.sendFile('index.html', { root: staticDir });
    });
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: { message: err.message, code: err.code } });
      return;
    }
    const status = (err as { status?: number })?.status;
    if (status === 413) {
      res.status(413).json({ error: { message: 'That upload is too large.', code: 'too_large' } });
      return;
    }
    if (status === 400) {
      res.status(400).json({ error: { message: 'That request could not be read.', code: 'bad_request' } });
      return;
    }
    console.error(err);
    res.status(500).json({ error: { message: 'Something went wrong on our side. Please try again.', code: 'server_error' } });
  });

  return app;
}
