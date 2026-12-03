#!/usr/bin/env node
/**
 * Executable entry point for the dsh-connect-minimaxcode-bili fork.
 *
 * The plugin is a Cordis bundle whose real work happens when DSH loads
 * `lib/index.js`. This shim simply re-exports it so the `bin` key resolves to
 * a valid, node-check-clean file; running it directly is a no-op unless a
 * future version adds a CLI.
 */
export * from "./index.js";
