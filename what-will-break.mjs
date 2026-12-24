#!/usr/bin/env node
// The command line entry point. The tool itself is in src/, and src/main.mjs is the place to start reading.
import { main } from './src/main.mjs'

// Ctrl+C would end the program at once. This way it still stops the commands that it has started, and deletes its copies.
process.once('SIGINT', () => process.exit(130))
process.once('SIGTERM', () => process.exit(143))

process.exitCode = await main(process.argv.slice(2), process.cwd())
