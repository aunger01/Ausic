![Ausic · Your Music, Your Way.](readme-hero.png)

[Releases](https://github.com/aunger01/Ausic/releases) · [GitHub](https://github.com/aunger01/Ausic) · [Aunger OS](https://github.com/aunger01/AungerOS)

一个纯静态个人音乐播放器，自 [AungerOS](https://github.com/aunger01/AungerOS) 拆出独立演进。零后端、免构建，一份页面自适应电脑端与手机端，数据只存本机。

![双端预览](readme-preview.png)

## 亮点

| | 网页端 | 桌面客户端 | 手机客户端 |
|---|---|---|---|
| 形态 | 宽屏三栏 / 窄屏横向导航 / 手机单列，自适应 | Tauri 2 原生窗口，隐藏页面内重复品牌 | Android APK / iOS 未签名 IPA，安全区与返回手势适配 |
| 播放 | 在线搜索、歌单、本地音乐、歌词、电台、沉浸式播放页 | 同左 + 系统原生文件对话框 | 同左 + 系统文件选择器 |
| 数据 | 歌单、收藏、本地文件只存本机 | 同左 + 在线歌曲离线缓存（默认 2 GB，可调） | 同左 |
| 离线 | Service Worker 预缓存静态资源 | 听过的歌落盘，断网也能听 | 同网页端 |

## 里面有什么

- **在线搜索**：默认单渠道，避免同一首歌重复出现；需要时可在搜索页手动点亮多个渠道一起搜，结果交错排列，当前曲播放失败自动换源救场
- **歌单导入**：粘贴分享出来的公开歌单链接，即可解析曲目并存为本机歌单，免登录、不上传账号信息
- **导出与备份**：歌单、「我的收藏」、「我的电台（收藏）」与「自定义电台」右上角「⋯」均可导出 M3U 播放列表或 JSON 备份；两者都能导回，M3U 支持选择导到新建歌单 / 我的电台收藏 / 自定义电台
- **本地音乐**：多选音频 / 选文件夹 / 拖入，同名 `.lrc` 自动配歌词，音频与歌词存本机
- **电台频道**：「在线电台」与「自定义电台」分段切换，可添加直播流或导入第三方 M3U 列表；「我的电台」专做收藏，支持 LIVE 进度与断线重连
- **沉浸式「正在播放」**：大封面、模糊背景、滚动歌词、完整播放控制，支持锁屏操控
- **个性化**：深浅色 + 多套配色主题，可跟随系统 / OS 主题；宽屏三栏 / 窄屏横向导航 / 手机单列自适应

## 本地运行

```bash
python3 -m http.server 8000
# 打开 http://localhost:8000
```

> 建议走 HTTP 本地服务，不要用 `file://` 直接双击打开——本地文件协议下部分脚本请求会被浏览器拦截。

## 客户端下载

到 [Releases](https://github.com/aunger01/Ausic/releases) 取最新 `v*` 正式版（未签名自用构建，不经商店分发；安装与升级说明随每版发布说明附上）：

| 平台 | 资产 | 说明 |
|---|---|---|
| Windows | `Ausic_*-setup.exe` / `.msi` | 首次运行点「更多信息 → 仍要运行」 |
| macOS | `Ausic_*_universal.dmg` | Apple 芯片与 Intel 通用；被拦截时去「系统设置 → 隐私与安全性 → 仍要打开」 |
| Linux | `.AppImage` / `.deb` / `.rpm` | AppImage 需 WebKitGTK 4.1 |
| Android | `Ausic-*-android-universal.apk` | arm64 + armv7 自签名包，允许「安装未知应用」直接装，可覆盖升级 |
| iOS | `Ausic-*-ios-unsigned.ipa` | 未签名包，需用 AltStore / SideStore / Sideloadly 以自有 Apple ID 重签后安装 |

桌面壳可在「设置 → 离线缓存 / 版本更新」管理缓存与检查新版；手机壳页面走原有响应式布局，启用安全区适配、左边缘右滑返回（Android 返回键逐级回退）与「设置 → 版本更新」入口。两者都不改网页端行为。

## 部署与维护

纯静态托管即可；离线缓存 `sw.js` 只预缓存同源静态资源，不缓存第三方接口与音频流。装成应用：电脑 Chrome / Edge 地址栏「安装应用」，手机浏览器「添加到主屏幕」。

- 改 JS / CSS 必须递增 `index.html` 中全部 `?v=YYYYMMDD-N` 戳，并同步 `sw.js` 的 `SHELL` 与 `CACHE` 版本；新增前端静态资源需加入 `SHELL`
- 发版前把面向用户的改动写进 `release-notes/<tag>.md`（内部实现不用写），推 `v*` 标签即触发 `.github/workflows/desktop-release.yml` 五端构建并自动写回 Release 正文，统一附 `release-notes/_footer.md`；没写文件时用两次 tag 间提交标题兜底
- 本地开发桌面壳（需 Rust + MSVC Build Tools）：`npm install` → `npm run dev` / `npm run build`；打包前 `scripts/prepare-dist.mjs` 复制静态资源到 `dist/`（不入库），`scripts/build-ios.mjs` 与 `scripts/release-notes.mjs` 仅 CI 用
- 核心目录：`index.html` / `style.css` / `js/app.js`（主界面与播放引擎）、`js/store.js`（IndexedDB）、`js/providers.js`（在线音源适配与歌单解析）、`js/lx.js`（音源脚本兼容层）、`js/radio.js`（电台）、`js/desktop.js`（桌面壳桥接）、`src-tauri/`（Tauri 2 壳）

## 说明与协议

- **隐私**：不收集访客数据、无埋点、不上传；歌单、收藏、自定义配置与本地文件均保存在本机，仓库不含账号、令牌等凭据
- **来源**：本项目为 AungerOS 内自研音乐模块的独立拆分版，非第三方项目搬运；图标沿用 AungerOS 的复古电台原画，不内置、不托管任何音频与版权内容
- **协议**：[MIT](LICENSE) · Copyright (c) 2026 Aunger
