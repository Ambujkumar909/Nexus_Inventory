import type { UserRole } from '@nexus/shared';

/** The signed-in person doing something. Audit columns are filled from this, never from the browser. */
export interface Actor {
  id: string;
  name: string;
  role: UserRole;
}
