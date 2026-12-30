#!/usr/bin/env node
// 在 macOS runner 上构建「未签名」iOS IPA（仅 CI 用；本地需要 macOS + Xcode + CocoaPods）。
//
// 仓库没有 Apple Developer 证书，Xcode 的 exportArchive 阶段必然失败；
// 但 archive 阶段产出的 .app 是完整的。本脚本关闭代码签名、容忍导出失败，
// 再把 .app 按 IPA 规范打进 Payload/ 目录，得到可交给 AltStore / SideStore / Sideloadly 重签的未签名包。
// 用法：node scripts/build-ios.mjs   （产物：ios-artifacts/Ausic-<version>-ios.ipa）
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = process.env.PROJECT_ROOT || resolve(dirname(fileURLToPath(import.meta.url)), '..');
const genDir = join(root, 'src-tauri/gen/apple');
const outDir = join(root, 'ios-artifacts');
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;

/** 把 Xcode 工程的自动签名改成 Manual 并彻底关闭签名校验。 */
export function disableCodeSigning(text) {
  let next = text;
  next = next.replace(/CODE_SIGN_STYLE\s*=\s*[^;]+;/g, 'CODE_SIGN_STYLE = Manual;');
  next = next.replace(
    /CODE_SIGN_IDENTITY(\[[^\]]*\])?\s*=\s*[^;]+;/g,
    (_m, suffix = '') => `CODE_SIGN_IDENTITY${suffix} = "";`,
  );
  next = next.replace(/DEVELOPMENT_TEAM\s*=\s*[^;]+;/g, 'DEVELOPMENT_TEAM = "";');
  next = next.replace(/CODE_SIGNING_REQUIRED\s*=\s*[^;]+;/g, 'CODE_SIGNING_REQUIRED = NO;');
  if (/CODE_SIGNING_ALLOWED\s*=/.test(next)) {
    next = next.replace(/CODE_SIGNING_ALLOWED\s*=\s*[^;]+;/g, 'CODE_SIGNING_ALLOWED = NO;');
  } else {
    next = next.replace(/(buildSettings\s*=\s*\{)/g, '$1\n\t\t\t\tCODE_SIGNING_ALLOWED = NO;');
  }
  return next;
}

const md5 = (file) => createHash('md5').update(readFileSync(file)).digest('hex');

/** 把仓库里预生成的 iOS 图标（src-tauri/icons/ios/*.png）覆盖进 tauri ios init 生成的资产目录。
 *  tauri ios init 只铺模板自带的默认图标（Tauri 徽标），不会读取 icons/ios；
 *  必须在 init 之后、xcodebuild 之前覆盖 AppIcon.appiconset，安装到手机上的桌面图标才是 Ausic 的复古电台 logo。 */
export function applyIosIcons(genAppleDir, iconsIosDir) {
  const appIconDir = join(genAppleDir, 'Assets.xcassets', 'AppIcon.appiconset');
  if (!existsSync(appIconDir)) throw new Error(`未找到 AppIcon.appiconset：${appIconDir}`);
  const contents = JSON.parse(readFileSync(join(appIconDir, 'Contents.json'), 'utf8'));
  const wanted = new Set();
  for (const img of contents.images || []) if (img && img.filename) wanted.add(img.filename);
  const copied = [];
  for (const file of readdirSync(iconsIosDir)) {
    if (!file.endsWith('.png')) continue;
    cpSync(join(iconsIosDir, file), join(appIconDir, file));
    copied.push(file);
  }
  if (!copied.includes('AppIcon-512@2x.png')) throw new Error('src-tauri/icons/ios 里缺少 AppIcon-512@2x.png');
  const missing = [...wanted].filter((f) => !existsSync(join(appIconDir, f)));
  if (missing.length) throw new Error(`Contents.json 引用的图标缺失：${missing.join(', ')}`);
  if (md5(join(iconsIosDir, 'AppIcon-512@2x.png')) !== md5(join(appIconDir, 'AppIcon-512@2x.png'))) {
    throw new Error('iOS 图标覆盖校验失败（AppIcon-512@2x.png 哈希不一致）');
  }
  return { appIconDir, copied };
}

/** 给 Info.plist 打 iOS 端必需的键：
 *  - 文件共享 UIFileSharingEnabled / LSSupportsOpeningDocumentsInPlace：应用内更新把 IPA 存到沙盒 Documents/updates，用户可在「文件」里看到再交给自签工具；
 *  - 后台音频 UIBackgroundModes = audio：锁屏 / 切后台 / CarPlay 蓝牙通道继续播放，锁屏与车机「正在播放」的歌词（mediaSession.metadata）也靠它保活。 */
export function applyIosFileSharing(xml) {
  let next = xml;
  const keys = ['UIFileSharingEnabled', 'LSSupportsOpeningDocumentsInPlace'];
  const missing = keys.filter((k) => !new RegExp(`<key>\\s*${k}\\s*</key>`).test(next));
  if (missing.length) {
    const add = missing.map((k) => `\t<key>${k}</key>\n\t<true/>\n`).join('');
    const idx = next.lastIndexOf('</dict>');
    if (idx < 0) throw new Error('Info.plist 结构异常：找不到根 </dict>');
    next = next.slice(0, idx) + add + next.slice(idx);
  }
  if (!/<key>\s*UIBackgroundModes\s*<\/key>/.test(next)) {
    const add = '\t<key>UIBackgroundModes</key>\n\t<array>\n\t\t<string>audio</string>\n\t</array>\n';
    const idx = next.lastIndexOf('</dict>');
    if (idx < 0) throw new Error('Info.plist 结构异常：找不到根 </dict>');
    next = next.slice(0, idx) + add + next.slice(idx);
  } else if (!/<key>\s*UIBackgroundModes\s*<\/key>\s*<array>[\s\S]*?<string>\s*audio\s*<\/string>[\s\S]*?<\/array>/.test(next)) {
    next = next.replace(/(<key>\s*UIBackgroundModes\s*<\/key>\s*<array>)/, '$1\n\t\t<string>audio</string>');
  }
  return next;
}

/** 递归查找指定文件名（限制深度，避免遍历 Xcode DerivedData 里的巨型缓存）。 */
export function findFiles(dirs, name, maxDepth = 8) {
  const out = [];
  const walk = (dir, depth) => {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const p = join(dir, entry.name);
      if (entry.isDirectory()) walk(p, depth + 1);
      else if (entry.name === name) out.push(p);
    }
  };
  for (const dir of dirs) walk(dir, 0);
  return out;
}

/** 递归查找目录（限制深度，避免遍历 Xcode DerivedData 里的巨型缓存）。 */
export function findDirs(dirs, predicate, maxDepth = 10) {
  const hits = [];
  const walk = (dir, depth) => {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const path = join(dir, entry.name);
      if (predicate(entry.name)) {
        hits.push(path);
        continue; // .app 内部不再深入
      }
      walk(path, depth + 1);
    }
  };
  for (const dir of dirs) walk(dir, 0);
  return hits;
}

/** 从候选 .app 中挑出真机包：排除模拟器、要求 Info.plist，优先 Release-iphoneos / arm64。 */
export function pickAppBundle(paths) {
  const ranked = paths
    .filter((path) => !/sim(ulator)?/i.test(path))
    .filter((path) => existsSync(join(path, 'Info.plist')))
    .map((path) => ({
      path,
      score: (/Release-iphoneos/.test(path) ? 2 : 0) + (/[\\/]arm64[\\/]/.test(path) ? 1 : 0) + (/[\\/]build[\\/]/.test(path) ? 1 : 0),
    }))
    .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  return ranked.length ? ranked[0].path : null;
}

function fail(message) {
  console.error(`[ios] ${message}`);
  process.exit(1);
}

function run(command, args, options = {}) {
  console.log(`[ios] $ ${command} ${args.join(' ')}`);
  return spawnSync(command, args, { cwd: root, stdio: 'inherit', ...options });
}

function main() {
  const init = run(npx, ['tauri', 'ios', 'init', '--ci']);
  if (init.status !== 0) fail('tauri ios init 失败');

  // 模板默认图标是 Tauri 徽标：init 之后立刻用仓库里的 Ausic 图标覆盖，再进 xcodebuild
  try {
    const { copied } = applyIosIcons(genDir, join(root, 'src-tauri/icons/ios'));
    console.log(`[ios] 已写入 Ausic 图标 ${copied.length} 个 → gen/apple/Assets.xcassets/AppIcon.appiconset`);
  } catch (err) {
    fail(`写入 iOS 图标失败：${err.message}`);
  }

  // 打开「文件」App 共享：iOS 端应用内更新把 IPA 存到 Documents/updates，用户可在系统「文件」里看到并交给自签工具
  const plists = findFiles([genDir], 'Info.plist', 6);
  if (!plists.length) fail('未找到 iOS 工程的 Info.plist');
  let plistPatched = 0;
  for (const file of plists) {
    const raw = readFileSync(file, 'utf8');
    if (!/<plist[\s>]/.test(raw)) continue; // 跳过二进制 plist
    const next = applyIosFileSharing(raw);
    if (next !== raw) {
      writeFileSync(file, next, 'utf8');
      plistPatched++;
      console.log(`[ios] 已开启「文件」App 共享: ${file}`);
    }
  }
  console.log(`[ios] Info.plist 处理完成（文件共享 + 后台音频，新写入 ${plistPatched} 个，共 ${plists.length} 个）`);

  const projects = findDirs([genDir], (name) => name.endsWith('.xcodeproj'), 6)
    .map((dir) => join(dir, 'project.pbxproj'))
    .filter((file) => existsSync(file));
  if (projects.length === 0) fail('未找到 Xcode 工程的 project.pbxproj');
  const pbx = projects[0];
  console.log(`[ios] Xcode 工程: ${pbx}`);
  writeFileSync(pbx, disableCodeSigning(readFileSync(pbx, 'utf8')), 'utf8');
  console.log('[ios] 已关闭代码签名（Manual + CODE_SIGNING_ALLOWED=NO）');

  // exportArchive 需要签名，无证书时会以非零码退出；只要 .app 生成就算成功。
  const build = run(npx, ['tauri', 'ios', 'build', '--target', 'aarch64', '--ci']);
  if (build.status !== 0) {
    console.log('[ios] 构建命令返回非零（无签名时 exportArchive 失败的预期行为），继续检查 .app');
  }

  const roots = [genDir, join(homedir(), 'Library/Developer/Xcode/DerivedData')];
  const apps = findDirs(roots, (name) => name.endsWith('.app'));
  const app = pickAppBundle(apps);
  if (!app) fail('未找到真机 .app 产物，无法打包 IPA');
  console.log(`[ios] 选用 .app: ${app}`);
  // actool 把 AppIcon 编成 CgBI PNG 放进 .app；缺了说明资产目录没编进去
  const appIcon = join(app, 'AppIcon60x60@2x.png');
  if (!existsSync(appIcon)) fail('真机 .app 内缺少 AppIcon60x60@2x.png（应用图标未编入）');
  console.log(`[ios] 已编入应用图标: AppIcon60x60@2x.png（${statSync(appIcon).size} 字节）`);

  // 保险：Xcode 构建出的 .app/Info.plist 可能是二进制 plist 或由工程重新生成，这里用 PlistBuddy 再确认一次文件共享键与后台音频
  const appPlist = join(app, 'Info.plist');
  for (const k of ['UIFileSharingEnabled', 'LSSupportsOpeningDocumentsInPlace']) {
    const probe = spawnSync('/usr/libexec/PlistBuddy', ['-c', `Print :${k}`, appPlist], { encoding: 'utf8' });
    if (probe.status !== 0) {
      const add = spawnSync('/usr/libexec/PlistBuddy', ['-c', `Add :${k} bool true`, appPlist], { encoding: 'utf8' });
      if (add.status !== 0) fail(`写入 ${k} 到 App Info.plist 失败：${(add.stderr || '').trim()}`);
    }
  }
  const shareOk = ['UIFileSharingEnabled', 'LSSupportsOpeningDocumentsInPlace'].every((k) => {
    const r = spawnSync('/usr/libexec/PlistBuddy', ['-c', `Print :${k}`, appPlist], { encoding: 'utf8' });
    return r.status === 0 && /true/i.test(r.stdout || '');
  });
  if (!shareOk) fail('App Info.plist 未生效「文件」App 共享键');
  console.log('[ios] 已确认「文件」App 共享开启（UIFileSharingEnabled / LSSupportsOpeningDocumentsInPlace）');
  // 后台音频：UIBackgroundModes 数组里必须有 audio，否则锁屏 / 切后台 / CarPlay 会断播，锁屏歌词也无从显示
  const bgProbe = spawnSync('/usr/libexec/PlistBuddy', ['-c', 'Print :UIBackgroundModes', appPlist], { encoding: 'utf8' });
  if (bgProbe.status !== 0) {
    spawnSync('/usr/libexec/PlistBuddy', ['-c', 'Add :UIBackgroundModes array', appPlist], { encoding: 'utf8' });
  }
  const bgList = spawnSync('/usr/libexec/PlistBuddy', ['-c', 'Print :UIBackgroundModes', appPlist], { encoding: 'utf8' });
  if (!/\baudio\b/.test(bgList.stdout || '')) {
    const add = spawnSync('/usr/libexec/PlistBuddy', ['-c', 'Add :UIBackgroundModes:0 string audio', appPlist], { encoding: 'utf8' });
    if (add.status !== 0) {
      // 数组已存在且非空时 :0 会冲突，退一步用 Append
      const append = spawnSync('/usr/libexec/PlistBuddy', ['-c', 'Add :UIBackgroundModes: string audio', appPlist], { encoding: 'utf8' });
      if (append.status !== 0) fail(`写入 UIBackgroundModes audio 到 App Info.plist 失败：${(append.stderr || add.stderr || '').trim()}`);
    }
  }
  const bgOk = /\baudio\b/.test((spawnSync('/usr/libexec/PlistBuddy', ['-c', 'Print :UIBackgroundModes', appPlist], { encoding: 'utf8' }).stdout) || '');
  if (!bgOk) fail('App Info.plist 未生效后台音频键（UIBackgroundModes: audio）');
  console.log('[ios] 已确认后台音频开启（UIBackgroundModes: audio）');

  const stage = mkdtempSync(join(tmpdir(), 'ausic-ios-'));
  try {
    const payload = join(stage, 'Payload');
    mkdirSync(payload, { recursive: true });
    cpSync(app, join(payload, basename(app)), { recursive: true, dereference: false });
    mkdirSync(outDir, { recursive: true });
    const ipa = join(outDir, `Ausic-${version}-ios.ipa`);
    rmSync(ipa, { force: true });
    const zip = run('zip', ['-qry', ipa, 'Payload'], { cwd: stage });
    if (zip.status !== 0) fail('zip 打包 IPA 失败');
    const size = statSync(ipa).size;
    if (size === 0) fail('生成的 IPA 为空');
    const listing = spawnSync('unzip', ['-l', ipa], { encoding: 'utf8' });
    const entries = listing.status === 0 ? listing.stdout || '' : '';
    if (!/Payload\/[^/]+\.app\/Info\.plist/.test(entries)) fail('IPA 结构异常：缺少 Payload/*.app/Info.plist');
    console.log(`[ios] IPA 已生成: ${ipa}（${size} 字节）`);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : '';
if (invokedPath && invokedPath === fileURLToPath(import.meta.url)) main();
