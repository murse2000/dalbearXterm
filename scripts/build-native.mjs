import { build } from 'esbuild';
import { mkdir, readFile, writeFile, copyFile, access, rm, readdir, realpath } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const folder = process.argv.includes('--qa') ? 'qa-win-x64' : process.argv.includes('--preview') ? 'preview-win-x64' : 'native-win-x64';
const output = path.resolve('release', folder);
const hostOutput = path.resolve('.tools/native-host-build');
const rust = path.resolve('.tools/rust-target');
const rustManifest = 'native/Cargo.toml';
const target = 'x86_64-pc-windows-msvc';
const manifest = JSON.parse(await readFile('package.json', 'utf8'));
execFileSync('cargo', ['build', '--locked', '--release', '--manifest-path', rustManifest, '--target-dir', rust, '--target', target], { stdio: 'inherit' });
await import('./build-icon.mjs');
execFileSync('dotnet', ['restore', 'src/NativeHost.csproj', '--locked-mode', '--packages', '.tools/nuget'], { stdio: 'inherit' });
execFileSync('dotnet', ['build', 'src/NativeHost.csproj', '-c', 'Release', '--no-restore', `-p:Version=${manifest.version}`, '-o', hostOutput], { stdio: 'inherit' });
await mkdir(path.join(output, 'web'), { recursive: true });
const expectedOutput = path.join(await realpath('release'), folder);
if (await realpath(output) !== expectedOutput) throw new Error('배포 폴더가 작업 경로를 벗어났습니다.');
for (const name of ['runtime', 'node_modules', 'backend.cjs', 'licenses/Node.js.txt']) {
  const old = path.join(output, name);
  if (name === 'runtime' || name === 'node_modules') {
    const actual = await realpath(old).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (actual && actual !== path.join(expectedOutput, name)) throw new Error('이전 배포 폴더 경로를 확인하세요.');
    if (actual) await rm(old, { recursive: true });
  } else await rm(old, { force: true });
}
await build({ entryPoints: ['src/renderer.ts'], outfile: path.join(output, 'web/renderer.js'), bundle: true, platform: 'browser', minify: true });
await build({ entryPoints: ['src/native-preload.ts'], outfile: path.join(output, 'web/native-preload.js'), bundle: true, platform: 'browser', minify: true });
const html = (await readFile('src/index.html', 'utf8')).replaceAll('__APP_VERSION__', manifest.version).replace('<script src="renderer.js"></script>', '<script src="native-preload.js"></script>\n  <script src="renderer.js"></script>');
await writeFile(path.join(output, 'web/index.html'), html); await copyFile('src/style.css', path.join(output, 'web/style.css'));
await copyFile('src/ui-text.json', path.join(output, 'web/ui-text.json'));
await copyFile(path.join(rust, target, 'release/dalbear-backend.exe'), path.join(output, 'dalbear-backend.exe'));
for (const name of await readdir(hostOutput)) if (name.endsWith('.dll') || name === 'dalbearXterm.exe' || name === 'dalbearXterm.exe.config') await copyFile(path.join(hostOutput, name), path.join(output, name));
await copyFile('assets/icon.svg', path.join(output, 'web/icon.svg'));
const licenses = path.join(output, 'licenses'); await mkdir(licenses, { recursive: true });
for (const name of ['LICENSE.txt', 'NOTICE.txt']) await copyFile(path.join('.tools/nuget/microsoft.web.webview2/1.0.4258.31', name), path.join(licenses, `WebView2-${name}`));
await copyFile('.tools/nuget/newtonsoft.json/13.0.4/LICENSE.md', path.join(licenses, 'Newtonsoft.Json.txt'));
for (const [module, name] of [['@xterm/xterm', 'xterm'], ['@xterm/addon-fit', 'xterm-addon-fit'], ['@xterm/addon-search', 'xterm-addon-search'], ['zod', 'zod']]) await copyFile(path.join('node_modules', module, 'LICENSE'), path.join(licenses, `${name}.txt`));
const metadata = JSON.parse(execFileSync('cargo', ['metadata', '--locked', '--format-version', '1', '--filter-platform', target, '--manifest-path', rustManifest], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }));
const resolved = new Set(metadata.resolve.nodes.map(node => node.id));
const notices = [];
for (const pkg of metadata.packages.filter(pkg => pkg.source && resolved.has(pkg.id))) {
  const directory = path.dirname(pkg.manifest_path);
  const files = (await readdir(directory, { withFileTypes: true })).filter(file => file.isFile() && /^(licen[cs]e|copying|copyright|notice)/i.test(file.name)).map(file => file.name);
  if (pkg.license_file && !files.includes(pkg.license_file)) files.push(pkg.license_file);
  const texts = await Promise.all(files.map(file => readFile(path.join(directory, file), 'utf8')));
  notices.push(pkg.name + ' ' + pkg.version + ' / ' + (pkg.license || pkg.license_file || '') + '\n' + (pkg.repository || '') + '\n' + texts.join('\n\n'));
}
await writeFile(path.join(licenses, 'Rust-dependencies.txt'), notices.join('\n\n' + '='.repeat(64) + '\n\n'));
const veloLicense = path.join('.tools', 'velopack-1.2.0-LICENSE.txt');
try { await access(veloLicense); } catch {
  const response = await fetch('https://raw.githubusercontent.com/velopack/velopack/f2edcbcafb81da5b3c884aaea330e225ad91d8b6/LICENSE');
  if (!response.ok) throw new Error(`Velopack 라이선스 다운로드 실패: ${response.status}`);
  await writeFile(veloLicense, await response.text());
}
await copyFile(veloLicense, path.join(licenses, 'Velopack.txt'));
console.log(`Windows 네이티브 빌드 완료: ${output}`);
