## 下载与安装

- **Windows**：`Ausic_*-setup.exe` 或 `.msi`；SmartScreen 提示时点「更多信息 → 仍要运行」
- **macOS**：`Ausic_*_universal.dmg`（Apple 芯片与 Intel 通用）；首次打开如被拦截，到 系统设置 → 隐私与安全性 →「仍要打开」，或执行 `xattr -dr com.apple.quarantine /Applications/Ausic.app`
- **Linux**：`.deb` / `.rpm` 直接安装；`.AppImage` 加执行权限后运行（需 WebKitGTK 4.1）
- **Android**：`Ausic-*-android-universal.apk` 传到手机直接安装（允许「安装未知应用」）；自签名证书固定，后续版本可覆盖安装
- **iOS**：`Ausic-*-ios-unsigned.ipa` 是未签名包，需用 AltStore / SideStore / Sideloadly 等工具以自有 Apple ID 重签后安装，不能上架 App Store
- **升级**：桌面端在应用内「设置 → 版本更新」检测新版本；覆盖安装保留本地歌单 / 收藏 / 离线缓存
