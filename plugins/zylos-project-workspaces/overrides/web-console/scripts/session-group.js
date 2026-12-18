#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
const uuid = '[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}';
const endpointPattern = new RegExp(`^wc(?:p-${uuid})?-${uuid}-(${uuid})$`, 'i');
export function groupForEndpoint(endpoint) {
  const match = typeof endpoint === 'string' && endpoint.match(endpointPattern);
  if (!match) throw new Error('Invalid project console conversation address');
  return match[1].toLowerCase();
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 3) throw new Error('Expected one conversation address');
    process.stdout.write(`${groupForEndpoint(process.argv[2])}\n`);
  } catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1; }
}
