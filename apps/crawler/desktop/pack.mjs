// Builds the Windows folder: the official Electron program plus our pages, unsigned. Needs `unzip` and `zip`.
//   npm ci --ignore-scripts && npm run pack:win      (result: ../dist/Crawler-win-x64 and the same as a .zip)
// The Electron program comes from Electron's own release, checked against the fingerprints inside the npm package.
import { cp, mkdir, readFile, rename, rm, writeFile, readdir, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { downloadArtifact } from '@electron/get';
import { createPackageWithOptions } from '@electron/asar';
import { flipFuses, FuseVersion, FuseV1Options } from '@electron/fuses';
import { PACKED } from './logic.js';

const here = dirname(fileURLToPath(import.meta.url)), apps = join(here, '../..'), out = join(here, '../dist'), cache = join(here, '../.cache');
const require = createRequire(import.meta.url), json = async (f) => JSON.parse(await readFile(f, 'utf8'));
const platform = process.argv.includes('--linux') ? 'linux' : 'win32'; // --linux only to check the folder's layout here
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'inherit'] }).toString().trim();

const electron = (await json(require.resolve('electron/package.json'))).version;
const zip = await downloadArtifact({ version: electron, artifactName: 'electron', platform, arch: 'x64', checksums: await json(require.resolve('electron/checksums.json')), cacheRoot: join(cache, 'electron') });

// the Windows part of koffi is not installed on other systems: fetch exactly what the lock file names
const lock = (await json(join(here, 'package-lock.json'))).packages[`node_modules/@koromix/koffi-${platform}-x64`];
await mkdir(cache, { recursive: true });
const tgz = join(cache, run('npm', ['pack', `@koromix/koffi-${platform}-x64@${lock.version}`, '--pack-destination', cache, '--cache', join(cache, 'npm')]).split('\n').pop());
if (`sha512-${createHash('sha512').update(await readFile(tgz)).digest('base64')}` !== lock.integrity) throw new Error('koffi does not match the lock file');

const name = `Crawler-${platform === 'win32' ? 'win' : 'linux'}-x64`, folder = join(out, name), staging = join(out, 'app');
await rm(folder, { recursive: true, force: true }); await rm(staging, { recursive: true, force: true }); await rm(`${folder}.zip`, { force: true });
await mkdir(folder, { recursive: true });
run('unzip', ['-q', zip, '-d', folder]);

// the same layout as the repository, holding only what the app reads
const put = async (from, to, filter) => cp(from, join(staging, to), { recursive: true, filter });
for (const d of PACKED) await put(join(apps, d), `apps/${d}`);
const desk = 'apps/crawler/desktop';
for (const f of ['main.js', 'logic.js', 'win.js', 'token.js', 'feed.js', 'preload.cjs', 'config.json', 'pages']) await put(join(here, f), `${desk}/${f}`);
for (const f of ['package.json', 'LICENSE', 'build/three.module.min.js', 'build/three.core.min.js']) await put(join(here, 'node_modules/three', f), `${desk}/node_modules/three/${f}`);
const koffi = join(here, 'node_modules/koffi');
await put(koffi, `${desk}/node_modules/koffi`, (f) => !/^[\\/](doc|vendor|lib)$|\.(c|cc|cpp|h|hh|hpp|S|asm|ts|map|cmake)$|CMakeLists/.test(f.slice(koffi.length)));
const native = join(staging, desk, `node_modules/@koromix/koffi-${platform}-x64`);
await mkdir(native, { recursive: true }); run('tar', ['-xzf', tgz, '-C', native, '--strip-components=1']);
// --own=Name,Name,...: a copy for the owner alone, with their own characters from the ignored folder. Never for customers.
const ownNames = process.argv.find((a) => a.startsWith('--own='))?.slice(6).split(',').filter(Boolean) ?? [];
if (ownNames.length) {
  for (const f of ['index.js', 'screen.js']) await put(join(apps, 'owner-town/private-skins', f), `apps/owner-town/private-skins/${f}`).catch((e) => { if (f === 'index.js' || e.code !== 'ENOENT') throw e; });
  const roles = ['owner', 'trainer', 'feedback', 'companion'];
  await writeFile(join(staging, desk, 'config.json'), JSON.stringify({ ...await json(join(here, 'config.json')), startWithComputer: true, own: ownNames.slice(0, roles.length).map((n, i) => [`own-${roles[i]}`, n]) }));
}
const app = await json(join(here, 'package.json'));
await writeFile(join(staging, 'package.json'), JSON.stringify({ name: 'crawler', productName: app.productName, version: app.version, type: 'module', main: `${desk}/main.js` }));
await writeFile(join(staging, desk, 'package.json'), JSON.stringify({ type: 'module' }));

const resources = join(folder, 'resources');
await rm(join(resources, 'default_app.asar'), { force: true });
await createPackageWithOptions(staging, join(resources, 'app.asar'), { unpack: '**/*.node' });
await rm(staging, { recursive: true });

const exe = join(folder, platform === 'win32' ? 'Crawler.exe' : 'crawler');
await rename(join(folder, platform === 'win32' ? 'electron.exe' : 'electron'), exe);
// the program cannot be turned into a general script runner or be debugged into, and only loads our packed app
await flipFuses(exe, { version: FuseVersion.V1, [FuseV1Options.RunAsNode]: false, [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false, [FuseV1Options.EnableNodeCliInspectArguments]: false, [FuseV1Options.OnlyLoadAppFromAsar]: true, [FuseV1Options.GrantFileProtocolExtraPrivileges]: false });
await cp(join(here, 'HOW-TO-TRY.txt'), join(folder, 'HOW-TO-TRY.txt'));
const zipped = ownNames.length ? join(out, 'only-for-me', `${name}.zip`) : `${folder}.zip`; // kept apart, so it is never sent by mistake
await mkdir(dirname(zipped), { recursive: true }); await rm(zipped, { force: true });
run('zip', ['-qr', zipped, name], out);

const size = async (p) => (await stat(p)).isDirectory() ? (await Promise.all((await readdir(p)).map((f) => size(join(p, f))))).reduce((a, b) => a + b, 0) : (await stat(p)).size;
const mb = (n) => `${(n / 1048576).toFixed(0)} MB`;
console.log(`${folder}: ${mb(await size(folder))} unpacked, ${mb(await size(zipped))} zipped; our part (app.asar) ${mb(await size(join(resources, 'app.asar')))}`);
