import { defineConfig } from 'tsdown';

/**
 * Builds dist/ in two formats so the package works everywhere:
 * - dist/index.js  + index.d.ts   for `import` (ESM)
 * - dist/index.cjs + index.d.cts  for `require` (CommonJS, e.g. Jest)
 */
export default defineConfig({
	entry: ['src/index.ts'],
	format: ['esm', 'cjs'],
	platform: 'node',
	target: 'node22',
	dts: true,
	clean: true,
	sourcemap: true,
	// Check the built package the way npm and TypeScript users will see it.
	publint: true,
	attw: { profile: 'node16' },
});
