#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
把「应用内安装 APK」与「状态栏安全区」所需的安卓侧文件补进 `tauri android init` 生成的工程（gen/android）。

用法：python3 scripts/patch-android-install.py [gen/android 目录]
（CI 里在 `tauri android init` 之后、`tauri android build` 之前运行；本地也可跑，幂等。）

做五件事：
1. 把 src-tauri/android/AusicInstall.java 放进应用包目录（包名从生成的 MainActivity.kt 读取）；
2. 把 src-tauri/android/file_paths.xml 放进 app/src/main/res/xml/；
3. 给 app/src/main/AndroidManifest.xml 补 REQUEST_INSTALL_PACKAGES 权限与 FileProvider 声明；
4. 把 src-tauri/android/proguard-rules.pro 放进 app/，保留 JNI 反射调用的 AusicInstall 方法；
5. 关闭 release 混淆并挂上 proguard-rules.pro：AusicInstall 只从 Rust 按方法名字符串调用，
   一旦 R8 把方法剥离，JNI 抛 NoSuchMethodError 且线程 detach 时会直接杀进程（「Ausic 已停止运行」）。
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
KEEP_MARK = 'com.aunger.ausic.AusicInstall'
PROGUARD_MARK = 'proguard-rules.pro'


def patch_proguard(root):
    dest = os.path.join(root, 'app', 'proguard-rules.pro')
    rules = open(os.path.join(SRC, 'proguard-rules.pro'), encoding='utf-8').read()
    if os.path.isfile(dest):
        old = open(dest, encoding='utf-8').read()
        if KEEP_MARK in old:
            print('[android-install] app/proguard-rules.pro 已含 JNI keep 规则，跳过')
        else:
            open(dest, 'w', encoding='utf-8', newline='\n').write(old.rstrip() + '\n\n' + rules)
            print('[android-install] app/proguard-rules.pro 已追加 JNI keep 规则')
    else:
        open(dest, 'w', encoding='utf-8', newline='\n').write(rules)
        print('[android-install] app/proguard-rules.pro 已写入 JNI keep 规则')


def patch_gradle(root):
    for fn in ('app/build.gradle.kts', 'app/build.gradle'):
        p = os.path.join(root, fn)
        if not os.path.isfile(p):
            continue
        text = open(p, encoding='utf-8').read()
        kotlin_dsl = fn.endswith('.kts')
        changed = False

        # 1) release 分支显式关掉 R8 混淆（模板可能默认开 minify）
        for old, new in (('isMinifyEnabled = true', 'isMinifyEnabled = false'),
                         ('minifyEnabled true', 'minifyEnabled false')):
            if old in text:
                text = text.replace(old, new)
                changed = True

        # 2) 挂上 proguard-rules.pro（万一后续又打开混淆，keep 规则仍生效）
        if PROGUARD_MARK not in text:
            line = ('            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")\n'
                    if kotlin_dsl else
                    "            proguardFiles getDefaultProguardFile('proguard-android-optimize.txt'), 'proguard-rules.pro'\n")
            m = re.search(r'(getByName\("release"\)\s*\{|release\s*\{)', text)
            if m:
                text = text[:m.end()] + '\n' + line + text[m.end():]
                changed = True
            else:
                print('[android-install] 警告：%s 未找到 release buildType，未挂 proguardFiles' % fn)

        if changed:
            open(p, 'w', encoding='utf-8', newline='\n').write(text)
            print('[android-install] %s 已关闭 release 混淆并挂上 proguard-rules.pro' % fn)
        else:
            print('[android-install] %s 无需改动（已关闭混淆且已挂 keep 规则）' % fn)
        return
    print('[android-install] 警告：未找到 app/build.gradle(.kts)')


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

    # 4) proguard keep 规则（JNI 反射调用不能混淆掉）
    patch_proguard(root)
    # 5) release 构建关闭混淆并挂 keep 规则
    patch_gradle(root)


if __name__ == '__main__':
    main()
