import { packageConfig } from '../../vite.package.ts';

export default packageConfig({
  workers: ['src/internal/worker.ts'],
  // Run by hand around a change to the server or the engine; never in CI.
  tasks: {
    bench: { command: 'node --experimental-strip-types --no-warnings bench/server.ts' },
  },
});
