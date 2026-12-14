import type { FastifyInstance } from 'fastify';
import { AppError } from './errors';

export const CSRF_HEADER = 'x-requested-with';
export const CSRF_VALUE = 'nexus';

/**
 * Browsers cannot add a custom header to a cross-site form post, so requiring
 * one on every write blocks cross-site request forgery. The session cookie is
 * also SameSite=Strict, so this is a second layer.
 */
export function registerCsrfGuard(app: FastifyInstance) {
  app.addHook('onRequest', async (request) => {
    if (request.method === 'GET' || request.method === 'HEAD' || request.method === 'OPTIONS') return;
    if (request.headers[CSRF_HEADER] !== CSRF_VALUE) {
      throw new AppError(403, 'CSRF', 'This request was blocked. Please reload the page and try again.');
    }
  });
}
