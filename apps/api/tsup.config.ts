import { defineConfig } from 'tsup';

export default defineConfig({
  entry: {
    main: 'src/main.ts',
    'cli/migrate': 'src/cli/migrate.ts',
    'cli/seed-root': 'src/cli/seed-root.ts',
    'cli/reset-password': 'src/cli/reset-password.ts',
    'cli/import-supabase': 'src/cli/import-supabase.ts',
    'cli/audit-verify': 'src/cli/audit-verify.ts',
    'cli/seed-demo': 'src/cli/seed-demo.ts',
  },
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  sourcemap: true,
  clean: true,
  splitting: true,
  // The shared package ships TypeScript source, so bundle it in.
  noExternal: ['@nexus/shared'],
});
