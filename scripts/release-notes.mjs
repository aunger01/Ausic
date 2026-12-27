#!/usr/bin/env node
/**
 * 生成 GitHub Release 发布说明（Release 正文）。
 *
 * 用法：node scripts/release-notes.mjs <tag> <输出文件>
 *
 * 规则：
 * 1. 优先读取 release-notes/<tag>.md —— 面向用户的手写更新说明（内部实现细节不写进来）。
 * 2. 没写该版本的说明文件时，用两次 tag 之间的提交标题兜底，至少能看出改了什么。
 * 3. 末尾统一附加 release-notes/_footer.md（下载与安装说明），让每一版正文都自带安装指引。
 *
 * 只在发版工作流里调用，网页端运行不依赖本脚本。
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const tag = process.argv[2];
const outFile = process.argv[3];
if (!tag || !outFile) {
  console.error('用法: node scripts/release-notes.mjs <tag> <outFile>');
  process.exit(2);
}

const git = (args) => {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
};

const notesDir = join(root, 'release-notes');
const versionFile = join(notesDir, `${tag}.md`);
let body = '';

if (existsSync(versionFile)) {
  body = readFileSync(versionFile, 'utf8').trim();
  console.log(`[release-notes] 使用手写说明 release-notes/${tag}.md`);
} else {
  // 兜底：上一个 tag 到当前 tag 之间合并进来的提交标题
  const prev = git(['describe', '--tags', '--abbrev=0', `${tag}^`]);
  const range = prev ? `${prev}..${tag}` : tag;
  const subjects = git(['log', '--no-merges', '--pretty=format:- %s', range])
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  body = ['## 本次更新', '', ...(subjects.length ? subjects : ['- 维护性更新（详见提交记录）'])].join('\n');
  console.log(`[release-notes] 未找到 release-notes/${tag}.md，用 ${range} 的提交标题兜底（${subjects.length} 条）`);
}

/* 本次没有重新打包的平台（沿用旧包）：在说明里补一段「去哪下上一版的包」，避免用户在最新 Release 里找不到该平台资产。
 * 由发版工作流通过环境变量 SKIPPED（逗号列表，如 "android,ios"）传入；GitHub API 需要 GH_TOKEN（Actions 自带）。 */
const SKIP_PATTERNS = {
  windows: ['setup.exe', '.msi'],
  linux: ['.appimage', '.deb', '.rpm'],
  macos: ['-mac.dmg', '.dmg'],
  android: ['.apk'],
  ios: ['.ipa'],
};
const SKIP_LABELS = { windows: 'Windows', linux: 'Linux', macos: 'macOS', android: 'Android', ios: 'iOS' };

async function buildSkippedSection(skipped) {
  const list = skipped.split(',').map((s) => s.trim().toLowerCase()).filter((s) => SKIP_PATTERNS[s]);
  if (!list.length) return '';
  const repo = process.env.GH_REPO || 'aunger01/Ausic';
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '';
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'ausic-release-notes' };
  if (token) headers.Authorization = `Bearer ${token}`;
  let releases = [];
  try {
    const res = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=50`, { headers });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    releases = (await res.json()).filter((r) => !r.draft);
  } catch (e) {
    console.warn(`[release-notes] 读取历史 Release 失败，跳过平台说明留空：${e.message || e}`);
    return '';
  }
  const rows = [];
  for (const key of list) {
    for (const r of releases) {
      const asset = (r.assets || []).find((a) => SKIP_PATTERNS[key].some((p) => String(a.name || '').toLowerCase().endsWith(p)));
      if (asset) {
        rows.push(`- **${SKIP_LABELS[key]}**：本版无改动，沿用 [${asset.name}](${asset.browser_download_url})（${r.tag_name}）`);
        break;
      }
    }
  }
  if (!rows.length) return '';
  return [
    '## 本次未重新打包的平台',
    '',
    '以下平台本版没有改动，安装包与上一版相同，直接下载上面的旧包即可（应用内「检查更新」在这些平台不会提示本版本）。',
    '',
    ...rows,
  ].join('\n');
}

const skippedEnv = (process.env.SKIPPED || '').trim();
const skippedSection = skippedEnv ? await buildSkippedSection(skippedEnv) : '';
if (skippedSection) console.log(`[release-notes] 已追加未重打平台说明：${skippedEnv}`);

const footerFile = join(notesDir, '_footer.md');
if (skippedSection) body += `\n\n${skippedSection}`;
if (existsSync(footerFile)) {
  const footer = readFileSync(footerFile, 'utf8').trim();
  if (footer) body += `\n\n${footer}`;
}

const outPath = outFile;
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, `${body}\n`, 'utf8');
console.log(`[release-notes] 已写入 ${outPath}（${body.length} 字符）`);
