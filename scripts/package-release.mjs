import { signingIdentity, verifySignatures } from './signing.mjs';
import { readFile, readdir, access, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
const manifest = JSON.parse(await readFile('package.json', 'utf8'));
const version = manifest.version;
const qa = process.argv.includes('--qa');
const output = path.resolve(qa ? 'release/github-qa' : 'release/github');
const vpk = path.resolve('.tools/vpk/vpk.exe');
// Use a certificate already provisioned in the current user's Windows store.
const thumbprint = signingIdentity(version);
const signing = thumbprint ? ['--signParams', '/sha1 ' + thumbprint + ' /fd SHA256 /tr http://timestamp.digicert.com /td SHA256'] : [];
try { await access(vpk); } catch { execFileSync('dotnet', ['tool', 'install', 'vpk', '--tool-path', '.tools/vpk', '--version', '1.2.0'], { stdio: 'inherit' }); }
execFileSync(process.execPath, ['scripts/build-native.mjs', ...(qa ? ['--qa'] : [])], { stdio: 'inherit' });
execFileSync(vpk, ['pack', ...signing, '--packId', 'DalbearXterm', '--packVersion', version, '--packDir', path.resolve(qa ? 'release/qa-win-x64' : 'release/native-win-x64'), '--mainExe', 'dalbearXterm.exe', '--packTitle', 'dalbearXterm', '--packAuthors', 'murse2000', '--icon', path.resolve('assets/icon.ico'), '--releaseNotes', path.resolve(`release-notes/${version}.md`), '--runtime', 'win-x64', '--framework', 'net48,webview2', '--outputDir', output, '--skip-updates', '--yes'], { stdio: 'inherit' });
verifySignatures(version, output);
const sums = [];
for (const name of (await readdir(output)).sort()) if (name !== 'SHA256SUMS') sums.push(`${createHash('sha256').update(await readFile(path.join(output, name))).digest('hex')}  ${name}`);
await writeFile(path.join(output, 'SHA256SUMS'), sums.join('\n') + '\n');
console.log(`릴리즈 패키지 완료: ${output}`);
