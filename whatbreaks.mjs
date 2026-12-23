#!/usr/bin/env node
// The command line entry point. The tool itself is in src/, and src/main.mjs is the place to start reading.
import { main } from './src/main.mjs'

process.exitCode = await main(process.argv.slice(2), process.cwd())
