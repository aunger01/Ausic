#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
把「应用内安装 APK」所需的安卓侧文件补进 `tauri android init` 生成的工程（gen/android）。

用法：python3 scripts/patch-android-install.py [gen/android 目录]
（CI 里在 `tauri android init` 之后、`tauri android build` 之前运行；本地也可跑，幂等。）

做三件事：
1. 把 src-tauri/android/AusicInstall.java 放进应用包目录（包名从生成的 MainActivity.kt 读取）；
2. 把 src-tauri/android/file_paths.xml 放进 app/src/main/res/xml/；
3. 给 app/src/main/AndroidManifest.xml 补 REQUEST_INSTALL_PACKAGES 权限与 FileProvider 声明。
"""
import os
import re
import shutil
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
SRC = os.path.join(REPO, 'src-tauri', 'android')

PERM = 'android.permission.REQUEST_INSTALL_PACKAGES'
PROVIDER_MARK = 'com.aunger.ausic.fileprovider'


def main():
    root = sys.argv[1] if len(sys.argv) > 1 else os.path.join(REPO, 'src-tauri', 'gen', 'android')
    main_java = os.path.join(root, 'app', 'src', 'main', 'java')
    assert os.path.isdir(main_java), '找不到安卓工程：%s' % main_java

    # 1) 定位包名（从 tauri 生成的 MainActivity.kt 里读 package）
    pkg = None
    for dirpath, _dirs, files in os.walk(main_java):
        for fn in files:
            if fn == 'MainActivity.kt':
                text = open(os.path.join(dirpath, fn), encoding='utf-8').read()
                m = re.search(r'^package\s+([\w.]+)', text, re.M)
                if m:
                    pkg = m.group(1)
                    break
    assert pkg, '未能从 MainActivity.kt 解析出包名'
    pkg_dir = os.path.join(main_java, *pkg.split('.'))
    os.makedirs(pkg_dir, exist_ok=True)
    shutil.copyfile(os.path.join(SRC, 'AusicInstall.java'), os.path.join(pkg_dir, 'AusicInstall.java'))
    print('[android-install] Java 已放入包 %s' % pkg)

    # 2) FileProvider 路径配置
    res_xml = os.path.join(root, 'app', 'src', 'main', 'res', 'xml')
    os.makedirs(res_xml, exist_ok=True)
    shutil.copyfile(os.path.join(SRC, 'file_paths.xml'), os.path.join(res_xml, 'file_paths.xml'))
    print('[android-install] file_paths.xml 已复制')

    # 3) 清单补权限 + provider（已存在则跳过，可重复执行）
    manifest = os.path.join(root, 'app', 'src', 'main', 'AndroidManifest.xml')
    text = open(manifest, encoding='utf-8').read()
    changed = False

    if PERM not in text:
        m = re.search(r'<manifest\b[^>]*>', text)
        assert m, 'AndroidManifest.xml 缺少 <manifest> 根节点'
        text = text[:m.end()] + \
            '\n    <uses-permission android:name="%s" />' % PERM + text[m.end():]
        changed = True

    if 'androidx.core.content.FileProvider' not in text:
        provider = (
            '\n        <provider\n'
            '            android:name="androidx.core.content.FileProvider"\n'
            '            android:authorities="${applicationId}.fileprovider"\n'
            '            android:exported="false"\n'
            '            android:grantUriPermissions="true">\n'
            '            <meta-data\n'
            '                android:name="android.support.FILE_PROVIDER_PATHS"\n'
            '                android:resource="@xml/file_paths" />\n'
            '        </provider>\n    '
        )
        idx = text.rfind('</application>')
        assert idx > 0, 'AndroidManifest.xml 缺少 </application>'
        text = text[:idx] + provider + text[idx:]
        changed = True

    if changed:
        open(manifest, 'w', encoding='utf-8', newline='\n').write(text)
        print('[android-install] AndroidManifest.xml 已补权限与 FileProvider')
    else:
        print('[android-install] AndroidManifest.xml 已包含所需声明，跳过')


if __name__ == '__main__':
    main()
