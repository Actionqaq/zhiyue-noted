import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const version = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const compare = (a, b) => a.localeCompare(b, 'en', { numeric: true });
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const normalize = text => text.replace(/\r\n/g, '\n').trim();
const sections = text => normalize(text).split(/^## (?=v\d)/m).slice(1).map(section => section.trimEnd());

export function checkHistory(current, changelog, previousTags, previousLog, annotation) {
  const entries = sections(changelog);
  const expected = [current, ...previousTags];
  if (previousTags.length && compare(current, expected[1]) <= 0) {
    throw new Error(current + ' must be newer than ' + expected[1]);
  }
  const found = entries.map(entry => {
    const tag = entry.match(/^(v[\d.]+) · \d{4}-\d{2}-\d{2}\n/)?.[1];
    if (!tag || !/^- \S/m.test(entry)) throw new Error('Invalid CHANGELOG.md entry: ' + entry.split('\n')[0]);
    return tag;
  });
  if (found.join() !== expected.join()) {
    throw new Error('Expected CHANGELOG.md versions: ' + expected.join(', ') + '. Found: ' + found.join(', '));
  }
  if (previousLog !== undefined && entries.slice(1).join('\n') !== sections(previousLog).join('\n')) {
    throw new Error('Keep the published CHANGELOG.md entries from ' + expected[1] + ' unchanged.');
  }
  const body = entries[0].slice(entries[0].indexOf('\n') + 1).trim();
  const checks = /^\*\*回归检查\*\*\s*\S/m.exec(body);
  if (!checks) throw new Error('Missing **回归检查** for ' + current);
  const notes = body.slice(0, checks.index).trim();
  if (!/^- \S/m.test(notes)) throw new Error('Missing release notes for ' + current);
  if (annotation !== undefined && !normalize(annotation).startsWith(notes)) {
    throw new Error('The annotated tag ' + current + ' must start with the release notes before **回归检查**.');
  }
}

function main([target, mode, ...extra]) {
  const rebuild = mode === '--rebuild';
  if (extra.length || (mode && !rebuild) || (target !== undefined && !version.test(target))) {
    throw new Error('Usage: node .github/scripts/check-version.mjs [vX.Y.Z [--rebuild]]');
  }
  const project = readFileSync('desktop/StudyReview.Desktop.csproj', 'utf8');
  const current = 'v' + project.match(/<Version>([^<]+)<\/Version>/)?.[1];
  if (!version.test(current)) throw new Error('Expected <Version>X.Y.Z</Version> in the desktop project.');
  if (target && target !== current) throw new Error('Project version ' + current + ' differs from ' + target);

  const tags = (...filters) => git('tag', '--list', '--format=%(refname:strip=2)', ...filters, 'v*')
    .split(/\r?\n/).filter(tag => version.test(tag));
  const all = tags().sort((a, b) => compare(b, a));
  const merged = new Set(tags('--merged', 'HEAD'));
  const ref = 'refs/tags/' + current;
  if (target && !all.includes(target)) throw new Error('Missing release tag ' + target);
  const tagged = all.includes(current);
  if (tagged && git('rev-parse', ref + '^{commit}') !== git('rev-parse', 'HEAD')) {
    throw new Error('Expected HEAD at ' + current + '. Create a new version for a new commit.');
  }
  // Historical builds predate CHANGELOG.md. Never exempt a new tag push.
  if (rebuild && compare(current, 'v0.2.0') < 0 && tags('--merged', 'refs/tags/v0.2.0').includes(current)) {
    console.log('Rebuilding ' + current + ' from before the first version log.');
    return;
  }
  if (!all.includes('v0.2.0')) throw new Error('Missing v0.2.0. Fetch full history and release tags.');
  const previous = all.filter(tag => tag !== current && (!rebuild || compare(tag, current) < 0 || merged.has(tag)));
  for (const tag of previous) {
    if (!merged.has(tag)) throw new Error('HEAD must include the previous release ' + tag);
  }
  const [latest] = previous;
  const previousLog = latest && compare(latest, 'v0.2.0') >= 0
    ? git('show', 'refs/tags/' + latest + ':CHANGELOG.md') : undefined;
  const log = readFileSync('CHANGELOG.md', 'utf8');
  if (tagged && normalize(log) !== normalize(git('show', ref + ':CHANGELOG.md'))) {
    throw new Error('CHANGELOG.md has changed since ' + current + '. Create a new version.');
  }
  if (target && git('cat-file', '-t', ref) !== 'tag') throw new Error('Expected an annotated tag for ' + target);
  const annotation = target ? git('tag', '--list', '--format=%(contents)', target) : undefined;
  checkHistory(current, log, previous, previousLog, annotation);
  console.log('Verified ' + current + ' and ' + previous.length + ' earlier release records.');
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
