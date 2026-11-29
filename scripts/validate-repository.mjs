#!/usr/bin/env node
/**
 * Fast, dependency-free validation for the public marketplace repository.
 * Full runtime compatibility remains the responsibility of the plugin verifier.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const required = [
  'README.md',
  'README.zh-CN.md',
  'docs/architecture.md',
  'docs/INSTALL.md',
  'docs/INSTALL.zh-CN.md',
  'docs/NODE-CONTROL-P0.md',
  'docs/NODE-CONTROL-P0.zh-CN.md',
  'apps/README.md',
  'packages/README.md',
  'schemas/README.md',
  'deploy/README.md',
  'apps/node-agent/go.mod',
  'apps/node-agent/cmd/zylos-node/main.go',
  'apps/node-agent/internal/agent/agent.go',
  '.agents/plugins/marketplace.json',
  'marketplace.json'
];

const fail = (message) => {
  console.error(`Repository validation failed: ${message}`);
  process.exitCode = 1;
};

for (const relative of required) {
  if (!fs.existsSync(path.join(root, relative))) fail(`missing ${relative}`);
}

const readJson = (relative) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, relative), 'utf8'));
  } catch (error) {
    fail(`invalid JSON in ${relative}: ${error.message}`);
    return null;
  }
};

const marketplaces = [
  '.agents/plugins/marketplace.json',
  'marketplace.json'
].map(readJson).filter(Boolean);

for (const marketplace of marketplaces) {
  if (!marketplace.name || !Array.isArray(marketplace.plugins)) {
    fail('marketplace must contain a name and plugins array');
    continue;
  }
  for (const entry of marketplace.plugins) {
    const sourcePath = entry?.source?.path;
    if (!entry?.name || entry?.source?.source !== 'local' || typeof sourcePath !== 'string') {
      fail(`marketplace ${marketplace.name} has an invalid plugin entry`);
      continue;
    }
    const pluginPath = path.resolve(root, sourcePath);
    const manifestPath = path.join(pluginPath, '.codex-plugin', 'plugin.json');
    if (!fs.existsSync(manifestPath)) {
      fail(`marketplace plugin path has no manifest: ${sourcePath}`);
      continue;
    }
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (manifest.name !== entry.name) fail(`marketplace entry ${entry.name} does not match its manifest`);
    if (!entry.policy?.installation || !entry.policy?.authentication || !entry.category) {
      fail(`marketplace entry ${entry.name} is missing required policy/category metadata`);
    }
  }
}

if (!process.exitCode) console.log('Repository marketplace layout validated.');
