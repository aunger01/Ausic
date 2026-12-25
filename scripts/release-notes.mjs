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

const footerFile = join(notesDir, '_footer.md');
if (existsSync(footerFile)) {
  const footer = readFileSync(footerFile, 'utf8').trim();
  if (footer) body += `\n\n${footer}`;
}

const outPath = outFile;
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, `${body}\n`, 'utf8');
console.log(`[release-notes] 已写入 ${outPath}（${body.length} 字符）`);
