# Ausic Player

> **Ausic — Aunger Music**
> *Your Music, Your Way.*

纯静态个人音乐播放器，自 [AungerOS](https://github.com/aunger01/AungerOS) 的 `os/music/` 拆出独立演进。零后端、零构建、免依赖，一份页面自适应电脑端与手机端，数据只存本机。

## 亮点

- **在线搜索**：默认只开「网易云」一个渠道，避免同一首歌重复出现；搜索页右上角标签可手动点亮 QQ 音乐 / 酷我（需洛雪脚本）多源同搜交错排，当前曲换源失败自动换平台救场
- **歌单导入**：粘贴网易云 / QQ 音乐分享出来的公开歌单链接（或纯网易云歌单 ID），由内置 Meting 服务的 `?type=playlist` 读取曲目并存为本地歌单，免登录、免后端
- **歌单导出 / 备份**：歌单、「我的收藏」、「我的电台（收藏）」与「在线电台 → 自定义电台」右上角「⋯」均可导出为 M3U 播放列表（给外部播放器）或 JSON 备份（完整曲目 / 直播流信息）；JSON 可从「导入歌单 → 从备份恢复」或「在线电台 → 导入电台」导回，M3U 可从「导入歌单 → 从 M3U 导入」或「导入电台」选目标导回（新建歌单 / 我的电台收藏 / 自定义电台）
- **自定义音源**：内置 Meting 服务（搜索 / 取链 / 歌词 / 封面 / 歌单）；也可自填 Meting 兼容服务、洛雪 `.js` 音源脚本（本地文件 / 在线链接 / 订阅 JSON）、手填直链，全部由自己填，默认无预置
- **本地音乐**：多选音频 / 选文件夹 / 拖入，同名 `.lrc` 自动配歌词，音频与歌词存 IndexedDB
- **电台频道**：「在线电台」顶部用分段 Tab 在「在线电台」（Radio Browser 免密钥目录）与「自定义电台」（自定义直播流与导入的第三方 M3U 列表）间切换，默认在线电台；「我的电台」专做收藏，支持 LIVE 进度与断线重连
- **沉浸式「正在播放」**：大封面、模糊背景、滚动歌词、完整播放控制，支持 Media Session 锁屏操控
- **个性化**：深浅色 + 多套配色主题，宽屏三栏 / 窄屏横向导航 / 手机单列自适应
- **离线可用**：Service Worker 预缓存同源静态资源，装成应用后断网也能打开

## 本地运行

```bash
python3 -m http.server 8000
# 打开 http://localhost:8000
```

> 建议走 HTTP 本地服务，不要用 `file://` 直接双击打开——本地文件协议下自定义音源脚本的请求会失败。

## 桌面客户端（Tauri 2，可选）

仓库同时带了一个 Tauri 2 外壳（`src-tauri/`），把现有静态站点原样嵌进桌面窗口；**网页端行为完全不变**——桌面专属能力全部由 `js/desktop.js` 桥接，纯网页里它什么都不做。**未签名自用构建**，安装包由 GitHub Actions 云端产出，本地不需要装 Rust。

- **原生文件选择**：本地音乐（多选 / 选文件夹）、导入歌词、洛雪脚本、JSON / M3U 恢复都走系统原生对话框，不再出现浏览器「上传到此站点」的确认框，也不经网页上传
- **离线缓存**：听过的在线歌曲由 Rust 后台落盘到系统缓存目录（默认上限 2 GB，可设 1 / 2 / 4 / 8 GB，超出按最久未播放自动清理），下次播放直接读本地、断网也能听；本地导入与电台直播流不进缓存。「设置 → 离线缓存」可查看占用、逐首删除或一键清空
- **版本更新检测**：启动后自动比对 GitHub 最新正式 Release，也可在「设置 → 版本更新」手动检查；发现新版只提示并打开下载页，不静默安装
- **无重复品牌**：窗口标题栏已有图标 + 名称，页面内左上角品牌在桌面壳里隐藏
- **下载**：到 [Releases](https://github.com/aunger01/Ausic/releases) 取最新 `v*` 正式版（Windows `.msi/.exe`、macOS 通用 `.dmg`、Linux `.AppImage/.deb`）
- **发行**：推一个 `v*` 标签即触发 `.github/workflows/desktop-release.yml`，桌面三端 + Android / iOS 并行构建并直接发布到 Release（更新检测依赖正式发布的 Release，不能是 Draft）
- **发布说明**：发版前把面向用户的改动写进 `release-notes/<tag>.md`（如 `release-notes/v0.2.2.md`），内部实现不用写；构建完成后工作流自动生成并写回 Release 正文，末尾统一附 `release-notes/_footer.md` 的下载与安装说明。没写对应文件时用两次 tag 之间的提交标题兜底
- **本地开发**（需 Rust + MSVC Build Tools，仅 Windows 目标需要）：`npm install` → `npm run dev` / `npm run build`
- **未签名提示**：Windows 首次运行点「更多信息 → 仍要运行」；macOS 去「系统设置 → 隐私与安全性 → 仍要打开」
- 打包前 `scripts/prepare-dist.mjs` 会把根目录静态资源复制到 `dist/` 供嵌入（不进版本库）

### 手机端（Android APK / iOS 未签名 IPA）

同一个 Tauri 壳也产出手机安装包，由同一条工作流自动构建并挂在同一个 Release：

- **Android**：`Ausic-*-android-universal.apk`（arm64 + armv7，自签名 release 包，证书固定可覆盖升级），传到手机允许「安装未知应用」直接装；签名密钥保存在仓库 Secrets（`ANDROID_KEY_BASE64` / `ANDROID_KEY_ALIAS` / `ANDROID_KEY_PASSWORD`），不入库
- **iOS**：`Ausic-*-ios-unsigned.ipa` 未签名包（`scripts/build-ios.mjs` 关掉签名编出真机 `.app` 再按 IPA 规范打包），需用 AltStore / SideStore / Sideloadly 等以自有 Apple ID 重签后安装，不能上架 App Store
- 手机壳里页面走原有的响应式移动端布局，`js/desktop.js` 与首帧脚本会识别 Android / iOS 而**不启用**桌面专属增强（原生对话框、离线缓存、更新卡片）；Android 上 `<input type=file>` 直接弹系统文件选择器，没有 Windows 的「上传到此站点」提示
- **应用图标**：`tauri ios init` / `tauri android init` 只铺模板默认的 Tauri 徽标；构建时会把仓库里的 `src-tauri/icons/ios`、`src-tauri/icons/android`（Ausic 复古电台 logo）覆盖进生成的工程并校验哈希，安装后的桌面图标才是 Ausic
- **安全区**：手机壳里 WebView 铺到状态栏下面，页面按 `env(safe-area-inset-*)` 给顶栏 / 沉浸播放页 / 底部抽屉让出刘海与 Home 指示条，网页端 `env()` 为 0 不受影响
- **返回手势**：只在手机壳内启用（纯网页 / Aunger OS 内嵌不写 history、不挂手势）——屏幕左边缘向右滑返回上一级；视图切换记入 WebView 历史，Android 系统返回手势 / 返回键逐级回退，返回按钮改为回退历史不重复压栈

## 安装为应用

已配 `manifest.json`、`sw.js` 与全套图标：

- **电脑端**：Chrome / Edge 地址栏「安装应用」，得到独立窗口
- **手机端**：浏览器「添加到主屏幕」或「安装应用」，全屏运行

## 目录结构

```
index.html            入口页（含主题首帧脚本、品牌与 PWA 元信息）
style.css             样式（响应式断点 980px / 520px，多配色主题）
js/store.js           IndexedDB（音频/歌词 Blob）+ localStorage（歌单/偏好/音源）
js/providers.js       内置在线音源适配层 + Meting 歌单解析 + 自定义 Meting 服务
js/lx.js              洛雪音源脚本浏览器端兼容层（实验性）
js/radio.js           电台频道（在线电台 / 自定义电台 / 导入电台）
js/desktop.js         桌面壳桥接层（仅 Tauri 壳内初始化；纯网页里是空操作）
js/app.js             主界面、播放引擎、沉浸式播放页、设置与持久化
manifest.json         PWA 清单
sw.js                 离线缓存（仅同源静态资源）
icon-{192,512,1024}.png  圆角透明图标（沿用 AungerOS 复古电台原画）
apple-touch-icon.png  180×180 无 alpha 满幅主屏图标
package.json          Tauri CLI 开发依赖（仅桌面壳用，网页版不需要）
scripts/prepare-dist.mjs  打包前复制静态资源到 dist/
scripts/build-ios.mjs      macOS 上打 iOS 未签名 IPA（仅 CI 用）
scripts/release-notes.mjs  生成 Release 发布说明正文（仅 CI 用）
release-notes/        各版本发布说明（<tag>.md，面向用户）+ 通用下载安装说明 _footer.md
src-tauri/            Tauri 2 壳（Rust 配置与各平台图标；src-tauri/gen/ 由 CI 现场生成，不入库）
.github/workflows/desktop-release.yml  打 tag 自动构建桌面三端 + Android APK + iOS IPA
```

## 音源与隐私

内置在线音源调用公开接口，不内置、不托管任何音频与版权内容；歌单导入只读取公开歌单的歌名与歌手，无需登录任何账号。歌单、收藏、自定义音源与本地文件均保存在浏览器本机（`localStorage` 前缀 `aunger-music:v1:*`、IndexedDB `aunger-music`），无埋点、不上传。会员曲或失效音源可自行接入 Meting 服务或洛雪脚本，播放器默认不替用户部署后端。

## 维护约定

- 改 JS / CSS 必须递增 `index.html` 中全部 `?v=YYYYMMDD-N` 戳，并同步 `sw.js` 的 `SHELL` 与 `CACHE` 版本，否则访客会读旧缓存。
- 新增静态资源需加入 `sw.js` 的 `SHELL` 列表。

## 来源与协议

- 本项目为 AungerOS 内自研音乐模块的独立拆分版，非第三方项目搬运；图标沿用 AungerOS 的 `os/icons/music-v2.png` 复古电台原画。
- [MIT](LICENSE) · Copyright (c) 2026 Aunger
