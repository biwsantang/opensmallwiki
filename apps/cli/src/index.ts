#!/usr/bin/env node
import * as Effect from 'effect/Effect';
import { main } from './infrastructure/main.js';

const packageJsonUrl = new URL('../package.json', import.meta.url);
process.exitCode = await Effect.runPromise(main(packageJsonUrl));
