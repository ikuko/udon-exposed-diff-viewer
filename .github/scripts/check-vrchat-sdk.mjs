#!/usr/bin/env node
/**
 * Pick the oldest VRChat SDK version that has not been generated yet.
 *
 * Usage:
 *   node check-vrchat-sdk.mjs <vrc-get-info-package.json> <generated-versions.txt>
 *
 * - The first argument is the output of:
 *     vrc-get info package com.vrchat.worlds --json-format 1
 * - The second argument is a newline-separated list of directory names under
 *   UdonExposed/ (e.g. v3.11.0-beta.1).
 *
 * Environment:
 *   INCLUDE_PRERELEASE  Set to "false" to ignore beta versions (default: true).
 *   VRC_SDK_SKIP_FILE   Optional skip list (default: .github/vrchat-sdk-skip.txt).
 *   GITHUB_OUTPUT       GitHub Actions output file.
 *   GITHUB_STEP_SUMMARY GitHub Actions job summary file.
 */

import fs from 'node:fs';

const [versionsPath, generatedPath] = process.argv.slice(2);

if (!versionsPath || !generatedPath) {
  console.error('Usage: check-vrchat-sdk.mjs <versions.json> <generated-versions.txt>');
  process.exit(1);
}

const readText = (filePath) => {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    console.error(`Failed to read ${filePath}: ${error.message}`);
    process.exit(1);
  }
};

let versionsJson;
try {
  versionsJson = JSON.parse(readText(versionsPath));
} catch (error) {
  console.error(`Failed to parse ${versionsPath} as JSON: ${error.message}`);
  process.exit(1);
}

if (!Array.isArray(versionsJson.versions) || versionsJson.versions.length === 0) {
  console.error(`${versionsPath} does not contain any package versions.`);
  process.exit(1);
}

const includePrerelease = process.env.INCLUDE_PRERELEASE !== 'false';
const skipFilePath = process.env.VRC_SDK_SKIP_FILE || '.github/vrchat-sdk-skip.txt';

const skippedVersions = new Set();
if (fs.existsSync(skipFilePath)) {
  for (const line of readText(skipFilePath).split(/\r?\n/)) {
    const value = line.trim().replace(/^v/i, '');
    if (!value || value.startsWith('#')) continue;
    skippedVersions.add(value);
  }
}

/**
 * Parse a semver-ish version. VRChat SDK versions are semver, but we accept a
 * leading "v" and ignore build metadata for ordering.
 */
const parseVersion = (raw) => {
  if (typeof raw !== 'string') return null;
  const value = raw.trim().replace(/^v/i, '');
  const match = value.match(
    /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/
  );
  if (!match) return null;

  return {
    raw: value,
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : [],
  };
};

const comparePrereleaseIdentifier = (a, b) => {
  const aIsNumber = /^\d+$/.test(a);
  const bIsNumber = /^\d+$/.test(b);

  if (aIsNumber && bIsNumber) return Number(a) - Number(b);
  if (aIsNumber) return -1;
  if (bIsNumber) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
};

const compareVersions = (a, b) => {
  for (const key of ['major', 'minor', 'patch']) {
    if (a[key] !== b[key]) return a[key] - b[key];
  }

  // A version without a prerelease is newer than the same version with one.
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1;
  if (b.prerelease.length === 0) return -1;

  const length = Math.max(a.prerelease.length, b.prerelease.length);
  for (let i = 0; i < length; i++) {
    if (a.prerelease[i] === undefined) return -1;
    if (b.prerelease[i] === undefined) return 1;

    const result = comparePrereleaseIdentifier(a.prerelease[i], b.prerelease[i]);
    if (result !== 0) return result;
  }

  return 0;
};

const generatedVersions = readText(generatedPath)
  .split(/\r?\n/)
  .map((line) => line.trim())
  .filter((line) => /^v\d+\.\d+\.\d+/.test(line))
  .map(parseVersion)
  .filter(Boolean);

if (generatedVersions.length === 0) {
  console.error(
    'No generated v* versions were found under UdonExposed/. ' +
      'Refusing to select a version because the baseline is unknown.'
  );
  process.exit(1);
}

generatedVersions.sort(compareVersions);
const baseline = generatedVersions[generatedVersions.length - 1];

const availableVersions = [];
const seen = new Set();

for (const entry of versionsJson.versions) {
  if (!entry || entry.is_yanked || typeof entry.version !== 'string') continue;

  const parsed = parseVersion(entry.version);
  if (!parsed || seen.has(parsed.raw)) continue;

  seen.add(parsed.raw);
  availableVersions.push(parsed);
}

const newerVersions = availableVersions
  .filter((version) => compareVersions(version, baseline) > 0)
  .sort(compareVersions);

const skippedCandidates = newerVersions.filter((version) =>
  skippedVersions.has(version.raw)
);

const candidates = newerVersions
  .filter((version) => includePrerelease || version.prerelease.length === 0)
  .filter((version) => !skippedVersions.has(version.raw));

const selected = candidates[0] || null;

console.log(`Latest generated version: v${baseline.raw}`);
console.log(`Include prerelease: ${includePrerelease}`);
console.log(`Skipped versions: ${skippedVersions.size === 0 ? 'none' : [...skippedVersions].join(', ')}`);
console.log(`Newer versions: ${newerVersions.length === 0 ? 'none' : newerVersions.map((v) => `v${v.raw}`).join(', ')}`);
console.log(`Candidates: ${candidates.length === 0 ? 'none' : candidates.map((v) => `v${v.raw}`).join(', ')}`);
console.log(`Selected version: ${selected ? `v${selected.raw}` : 'none'}`);

if (skippedCandidates.length > 0) {
  console.log(`Ignored by skip list: ${skippedCandidates.map((v) => `v${v.raw}`).join(', ')}`);
}

if (process.env.GITHUB_OUTPUT) {
  fs.appendFileSync(
    process.env.GITHUB_OUTPUT,
    `version=${selected ? selected.raw : ''}\ncount=${candidates.length}\n`
  );
} else {
  console.log(`version=${selected ? selected.raw : ''}`);
}

if (process.env.GITHUB_STEP_SUMMARY) {
  const summary = [
    '### VRChat SDK check',
    '',
    `- Latest generated version: \`v${baseline.raw}\``,
    `- Include prerelease: \`${includePrerelease}\``,
    `- Newer versions: ${newerVersions.length === 0 ? 'none' : newerVersions.map((v) => `\`v${v.raw}\``).join(', ')}`,
    `- Ignored by skip list: ${skippedCandidates.length === 0 ? 'none' : skippedCandidates.map((v) => `\`v${v.raw}\``).join(', ')}`,
    `- Selected version: ${selected ? `\`v${selected.raw}\`` : 'none'}`,
    '',
  ];
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary.join('\n'));
}
