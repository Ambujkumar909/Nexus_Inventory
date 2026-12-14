import type { Config } from '../config';

/** Per-route limit. Tests switch limits off with RATE_LIMIT_ENABLED=false. */
export function routeLimit(config: Config, max: number, minutes: number) {
  return { rateLimit: { max: config.RATE_LIMIT_ENABLED ? max : 1_000_000, timeWindow: minutes * 60_000 } };
}
