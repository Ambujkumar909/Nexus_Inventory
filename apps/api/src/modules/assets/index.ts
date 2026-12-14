// Assets module: the inventory of units and their shelf status.
// Owns tables: assets, asset_counts and asset_count_deltas. Other modules change units only through these functions.
import type { FastifyInstance } from 'fastify';
import type { ModuleDeps } from '../../platform/deps';
import type { Guards } from '../identity';
import { Snapshot } from '../../platform/changes';
import { countAssets, type AssetCount } from './repository';
import { registerAssetRoutes } from './routes';

export {
  applyEdit,
  findAssetByTag,
  foldAssetCounts,
  findExistingKeys,
  getAsset,
  insertAssetsSkippingDuplicates,
  listAccessories,
  lockAccessories,
  lockAsset,
  markAssigned,
  setParent,
  markAvailable,
  markMaintenance,
  markScrapped,
  type NewAsset,
} from './repository';

export type { AssetCount } from './repository';

/** What other modules may read from the assets module once it is mounted. */
export interface AssetsReadModel {
  /** Unit counts by category, status, brand and purchase month, cached until units change. */
  counts: Snapshot<AssetCount[]>;
}

export function assetsModule(app: FastifyInstance, deps: ModuleDeps, guards: Guards): AssetsReadModel {
  const counts = new Snapshot(deps.changes, () => countAssets(deps.db));
  registerAssetRoutes(app, deps, guards, counts);
  return { counts };
}
