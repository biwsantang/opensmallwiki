import * as Effect from 'effect/Effect';
import { main } from './infrastructure/main.js';

process.exitCode = await Effect.runPromise(main);
