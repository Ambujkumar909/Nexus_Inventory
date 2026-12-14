// Assets module: the inventory of units and their shelf status.
// Owns table: assets. Other modules change units only through these functions.
import type { FastifyInstance } from 'fastify';
import type { ModuleDeps } from '../../platform/deps';
import type { Guards } from '../identity';
import { registerAssetRoutes } from './routes';

export {
  applyEdit,
  findAssetByTag,
  findExistingKeys,
  getAsset,
  insertAssetsSkippingDuplicates,
  lockAsset,
  markAssigned,
  markAvailable,
  markMaintenance,
  markScrapped,
  type NewAsset,
} from './repository';

export function assetsModule(app: FastifyInstance, deps: ModuleDeps, guards: Guards) {
  registerAssetRoutes(app, deps, guards);
}
