#!/usr/bin/env node
/**
 * Reapply locally-owned Zylos Console customizations after a Core upgrade.
 * Uses: git merge-file -p <current> <baseline> <custom>. All files are staged
 * first, so a conflict leaves every live file untouched.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const zylosRoot = process.env.ZYLOS_DIR || path.join(os.homedir(), 'zylos');
const skillsRoot = path.join(zylosRoot, '.claude', 'skills');
const mappings = [
  ['web-console/public/app.js', path.join(skillsRoot, 'web-console/public/app.js')],
  ['web-console/public/index.html', path.join(skillsRoot, 'web-console/public/index.html')],
  ['web-console/public/styles.css', path.join(skillsRoot, 'web-console/public/styles.css')],
  ['web-console/scripts/server.js', path.join(skillsRoot, 'web-console/scripts/server.js')],
  ['web-console/scripts/db.js', path.join(skillsRoot, 'web-console/scripts/db.js')]
];
// Files wholly owned by this plugin have no upstream baseline. They are copied
// verbatim, unlike compatibility overlays which use a three-way merge.
const ownedFiles = [
  ['web-console/scripts/session-group.js', path.join(skillsRoot, 'web-console/scripts/session-group.js')],
  ['web-console/scripts/restricted-engine.js', path.join(skillsRoot, 'web-console/scripts/restricted-engine.js')],
  ['web-console/scripts/restricted-shell.py', path.join(skillsRoot, 'web-console/scripts/restricted-shell.py')],
  ['web-console/public/i18n.js', path.join(skillsRoot, 'web-console/public/i18n.js')]
];
const args = process.argv.slice(2);
const mode = args.includes('--apply') ? 'apply' : 'check';
const migrateI18n = args.includes('--migrate-i18n');
if (args.some((arg) => !['--apply', '--check', '--migrate-i18n'].includes(arg))) {
  console.error('Usage: apply-overrides.mjs [--check|--apply] [--migrate-i18n]');
  process.exit(64);
}
const contents = (file) => fs.readFileSync(file, 'utf8');
const equal = (a, b) => a === b;
const staged = [];
let conflicts = 0;

for (const [relative, target] of mappings) {
  const baseline = path.join(pluginRoot, 'baseline', relative);
  const custom = path.join(pluginRoot, 'overrides', relative);
  if (![baseline, custom, target].every(fs.existsSync)) {
    console.error(`Missing required source for ${relative}`);
    process.exit(2);
  }
  const currentText = contents(target);
  const baselineText = contents(baseline);
  const customText = contents(custom);
  if (equal(currentText, customText)) {
    console.log(`applied  ${relative}`);
    continue;
  }
  // One-time controlled migration from the short-lived inline localization
  // experiment. Normal upgrade checks still use the three-way merge below.
  if (migrateI18n) {
    console.log(`migrating ${relative}`);
    staged.push({ relative, target, text: customText });
    continue;
  }
  let merged;
  try {
    merged = execFileSync('git', ['merge-file', '-p', target, baseline, custom], { encoding: 'utf8' });
  } catch (error) {
    if (Number.isInteger(error.status) && error.status >= 1 && error.status <= 127) {
      console.error(`conflict ${relative}`);
      conflicts += 1;
      continue;
    }
    throw error;
  }
  if (equal(merged, currentText)) console.log(`unchanged ${relative}`);
  else {
    console.log(`pending  ${relative}`);
    staged.push({ relative, target, text: merged });
  }
}

for (const [relative, target] of ownedFiles) {
  const custom = path.join(pluginRoot, 'overrides', relative);
  if (!fs.existsSync(custom)) {
    console.error(`Missing owned source for ${relative}`);
    process.exit(2);
  }
  const customText = contents(custom);
  const currentText = fs.existsSync(target) ? contents(target) : null;
  if (currentText === customText) {
    console.log(`applied  ${relative}`);
  } else {
    console.log(`${currentText === null ? 'missing  ' : 'pending  '} ${relative}`);
    staged.push({ relative, target, text: customText });
  }
}

if (conflicts) {
  console.error(`No files were changed: ${conflicts} merge conflict(s) require review.`);
  process.exit(1);
}
if (mode === 'check') {
  console.log(staged.length ? `${staged.length} file(s) need the overlay applied.` : 'All customizations are applied.');
  process.exit(0);
}
if (staged.length) {
  const backupRoot = path.join(pluginRoot, 'backups', new Date().toISOString().replace(/[:.]/g, '-'));
  for (const { relative, target, text } of staged) {
    const backup = path.join(backupRoot, relative);
    fs.mkdirSync(path.dirname(backup), { recursive: true });
    if (fs.existsSync(target)) fs.copyFileSync(target, backup);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
  }
  console.log(`Applied ${staged.length} file(s). Backup: ${backupRoot}`);
} else {
  console.log('Nothing to apply.');
}
