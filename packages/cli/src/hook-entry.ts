import { runHook } from './adapters/hook-transport.js';

await runHook(process.argv.slice(2));
