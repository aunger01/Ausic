// 把仓库根目录的静态站点复制到 dist/，供 Tauri 打包嵌入（不复制 .git / src-tauri / node_modules 等）。
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'dist');

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const entries = [
  'index.html',
  'pad',
  'style.css',
  'style-classic.css',
  'layout-carpad.css',
  'manifest.json',
  'sw.js',
  'js',
  'apple-touch-icon.png',
  'app-logo.png',
  'icon-192.png',
  'icon-512.png',
  'icon-1024.png',
];

for (const entry of entries) {
  cpSync(join(root, entry), join(out, entry), { recursive: true });
}

console.log('[prepare-dist] copied', entries.length, 'entries to dist/');
