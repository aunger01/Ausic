#!/usr/bin/env node
/**
 * 发版前判断「这次哪些平台真的需要重新打包」。
 *
 * 用法：node scripts/release-plan.mjs [tag]
 * 输出：写入 $GITHUB_OUTPUT（windows / linux / macos / android / ios / any / skipped / reason），
 *       同时把一行人类可读的计划打到日志里。
 *
 * 规则（保守：拿不准就全打）：
 * - 与上一个 tag 比较，取 git diff --name-only 的改动文件列表（工作区里还没提交的改动不算）；
 * - 只有「明确只属于某个平台」的文件才只影响该平台：
 *     src-tauri/src/taskbar.rs、src-tauri/src/smtc.rs            → 仅 Windows
 *     src-tauri/android/**、scripts/patch-android-install.py     → 仅 Android
 *     scripts/build-ios.mjs                                     → 仅 iOS
 * - 纯文档（README.md、release-notes/**、.gitignore 等）不影响任何平台；
 * - 其它任何文件（网页前端、src-tauri 其它 Rust / 配置 / 图标、依赖清单、工作流本体…）一律视为全平台重新打包。
 * - 环境变量 TARGETS（workflow_dispatch 输入）非空时直接覆盖：all=全打；或逗号列表 windows,linux,macos,android,ios。
 * - 环境变量 PLAN_FILES 非空时（本地调试用）不跑 git，直接用给定逗号列表当改动文件。
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const ALL = ['windows', 'linux', 'macos', 'android', 'ios'];

const git = (args) => {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
};

/** 单个改动文件 → 需要重打的平台数组（空数组 = 不影响构建） */
export function affectedPlatforms(file) {
  const f = file.replace(/\\/g, '/').trim();
  if (!f) return [];
  // 文档类：不参与任何安装包
  if (/^(README\.md|LICENSE|\.gitignore|\.gitattributes|\.editorconfig)$/i.test(f)) return [];
  if (f.startsWith('release-notes/')) return [];
  // 明确只属于单一平台的文件
  if (f === 'src-tauri/src/taskbar.rs' || f === 'src-tauri/src/smtc.rs') return ['windows'];
  if (f.startsWith('src-tauri/android/') || f === 'scripts/patch-android-install.py') return ['android'];
  if (f === 'scripts/build-ios.mjs') return ['ios'];
  // 其它一律全平台（网页前端、src-tauri 公共代码/配置/图标、依赖清单、CI 工作流等）
  return ALL;
}

function main() {
  const tag = process.argv[2] || '';
  const targetsOverride = (process.env.TARGETS || '').trim();
  let files = [];
  let base = '';
  let mode = 'auto';

  if (process.env.PLAN_FILES != null && process.env.PLAN_FILES !== '') {
    files = process.env.PLAN_FILES.split(',').map((s) => s.trim()).filter(Boolean);
    base = '(PLAN_FILES)';
    mode = 'files';
  } else if (tag) {
    // 上一个 tag：优先「当前 tag 的父提交之前的最近 tag」，tag 尚未创建时退回到 HEAD 的最近 tag
    base = git(['describe', '--tags', '--abbrev=0', `${tag}^`]);
    if (!base) base = git(['describe', '--tags', '--abbrev=0', 'HEAD']);
    if (base) {
      const out = git(['diff', '--name-only', `${base}..HEAD`]);
      files = out ? out.split(/\r?\n/).filter(Boolean) : [];
    }
  } else {
    base = git(['describe', '--tags', '--abbrev=0', 'HEAD']);
    if (base) {
      const out = git(['diff', '--name-only', `${base}..HEAD`]);
      files = out ? out.split(/\r?\n/).filter(Boolean) : [];
    }
  }

  const plan = Object.fromEntries(ALL.map((k) => [k, false]));
  let reason = '';

  if (targetsOverride) {
    mode = 'override';
    if (targetsOverride.toLowerCase() === 'all') {
      ALL.forEach((k) => (plan[k] = true));
      reason = `TARGETS=all`;
    } else {
      const want = targetsOverride.split(',').map((s) => s.trim().toLowerCase()).filter((s) => ALL.includes(s));
      want.forEach((k) => (plan[k] = true));
      reason = `TARGETS=${want.join(',') || '(空)'}`;
    }
  } else if (!base && mode !== 'files') {
    // 没有历史 tag 可比：全打
    ALL.forEach((k) => (plan[k] = true));
    reason = '没有可比较的上一版 tag，全平台重打';
  } else {
    const hit = new Set();
    for (const f of files) for (const p of affectedPlatforms(f)) hit.add(p);
    ALL.forEach((k) => (plan[k] = hit.has(k)));
    reason = files.length ? `改动 ${files.length} 个文件，命中平台：${[...hit].join(',') || '无'}` : '没有改动，全部跳过';
  }

  // 至少要打一个平台；否则视为异常（例如手工打 tag 却没改动），退回全打更安全
  if (!ALL.some((k) => plan[k]) && mode !== 'override') {
    ALL.forEach((k) => (plan[k] = true));
    reason = (reason ? reason + '；' : '') + '命中平台为空，保守起见全平台重打';
  }

  const skipped = ALL.filter((k) => !plan[k]);
  const any = ALL.some((k) => plan[k]);

  console.log(`[release-plan] base=${base || '(无)'} tag=${tag || '(HEAD)'}`);
  if (files.length) console.log(`[release-plan] files: ${files.join(', ')}`);
  console.log(`[release-plan] ${ALL.map((k) => `${k}=${plan[k] ? 'build' : 'skip'}`).join(' ')}  (${reason})`);

  const out = process.env.GITHUB_OUTPUT;
  if (out) {
    const lines = ALL.map((k) => `${k}=${plan[k]}`);
    lines.push(`any=${any}`, `skipped=${skipped.join(',')}`, `base=${base}`);
    appendFileSync(out, lines.join('\n') + '\n', 'utf8');
  }
}

if (process.env.PLAN_NO_MAIN !== '1') main();
