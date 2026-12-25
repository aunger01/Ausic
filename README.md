# Ausic Player

> **Ausic — Aunger Music**
> *Your Music, Your Way.*

纯静态个人音乐播放器，自 [AungerOS](https://github.com/aunger01/AungerOS) 的 `os/music/` 拆出独立演进。零后端、零构建、免依赖，一份页面自适应电脑端与手机端，数据只存本机。

## 亮点

- **在线搜索**：网易云 / QQ / 酷我多源同搜交错排，当前曲换源失败自动换平台救场
- **自定义音源**：Meting 兼容服务、洛雪 `.js` 音源脚本（本地文件 / 在线链接 / 订阅 JSON）、手填直链，全部由自己填，默认无预置
- **本地音乐**：多选音频 / 选文件夹 / 拖入，同名 `.lrc` 自动配歌词，音频与歌词存 IndexedDB
- **电台频道**：Radio Browser 免密钥目录 + 自定义直播流，支持 LIVE 进度与断线重连
- **沉浸式「正在播放」**：大封面、模糊背景、滚动歌词、完整播放控制，支持 Media Session 锁屏操控
- **个性化**：深浅色 + 多套配色主题，宽屏三栏 / 窄屏横向导航 / 手机单列自适应
- **离线可用**：Service Worker 预缓存同源静态资源，装成应用后断网也能打开

## 本地运行

```bash
python3 -m http.server 8000
# 打开 http://localhost:8000
```

> 建议走 HTTP 本地服务，不要用 `file://` 直接双击打开——本地文件协议下自定义音源脚本的请求会失败。

## 安装为应用

已配 `manifest.json`、`sw.js` 与全套图标：

- **电脑端**：Chrome / Edge 地址栏「安装应用」，得到独立窗口
- **手机端**：浏览器「添加到主屏幕」或「安装应用」，全屏运行

## 目录结构

```
index.html            入口页（含主题首帧脚本、品牌与 PWA 元信息）
style.css             样式（响应式断点 980px / 520px，多配色主题）
js/store.js           IndexedDB（音频/歌词 Blob）+ localStorage（歌单/偏好/音源）
js/providers.js       内置在线音源适配层 + 自定义 Meting 服务
js/lx.js              洛雪音源脚本浏览器端兼容层（实验性）
js/radio.js           电台频道（Radio Browser 目录 + 自定义直播流）
js/app.js             主界面、播放引擎、沉浸式播放页、设置与持久化
manifest.json         PWA 清单
sw.js                 离线缓存（仅同源静态资源）
icon-{192,512,1024}.png  圆角透明图标（沿用 AungerOS 复古电台原画）
apple-touch-icon.png  180×180 无 alpha 满幅主屏图标
```

## 音源与隐私

内置在线音源调用公开接口，不内置、不托管任何音频与版权内容；歌单、收藏、自定义音源与本地文件均保存在浏览器本机（`localStorage` 前缀 `aunger-music:v1:*`、IndexedDB `aunger-music`），无埋点、不上传。会员曲或失效音源可自行接入 Meting 服务或洛雪脚本，播放器默认不替用户部署后端。

## 维护约定

- 改 JS / CSS 必须递增 `index.html` 中全部 `?v=YYYYMMDD-N` 戳，并同步 `sw.js` 的 `SHELL` 与 `CACHE` 版本，否则访客会读旧缓存。
- 新增静态资源需加入 `sw.js` 的 `SHELL` 列表。

## 来源与协议

- 本项目为 AungerOS 内自研音乐模块的独立拆分版，非第三方项目搬运；图标沿用 AungerOS 的 `os/icons/music-v2.png` 复古电台原画。
- [MIT](LICENSE) · Copyright (c) 2026 Aunger
