#!/usr/bin/env node
// `devhub`: see run.ts. Runs on Node 24's type stripping, no build step.

import { run } from "./run.ts";

process.exitCode = await run(process.argv.slice(2));
