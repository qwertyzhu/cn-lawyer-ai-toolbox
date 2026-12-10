// scripts/law-review-log.json: when each list entry was last checked against its official text, and how.
import fs from 'node:fs';
import path from 'node:path';
import { SCRIPTS_DIR } from './law-text.mjs';

export const REVIEW_LOG_FILE = path.join(SCRIPTS_DIR, 'law-review-log.json');

export function readReviewLog() {
  return fs.existsSync(REVIEW_LOG_FILE) ? JSON.parse(fs.readFileSync(REVIEW_LOG_FILE, 'utf8')) : {};
}

export function recordChecks(checks) {
  const log = { ...readReviewLog(), ...checks };
  const sorted = Object.fromEntries(Object.keys(log).sort().map((k) => [k, log[k]]));
  fs.writeFileSync(REVIEW_LOG_FILE, `${JSON.stringify(sorted, null, 2)}\n`);
}
