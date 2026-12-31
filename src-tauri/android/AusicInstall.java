package com.aunger.ausic;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import androidx.core.content.FileProvider;

import java.io.File;

/**
 * Android 应用内安装：把已下载到应用缓存目录的 APK 交给系统自带的安装界面（PackageInstaller）。
 *
 * 安卓 7.0 起不允许把文件路径直接交给别的应用，必须用 FileProvider 包成 content:// 地址并授予临时读权限；
 * 同时需要清单里声明 REQUEST_INSTALL_PACKAGES，且用户已允许本应用「安装未知应用」。
 * 由 Rust 侧通过 JNI（ndk_context 提供的 Application Context）静态调用：
 * - {@link #install(Context, String)}：返回值 "ok" 已拉起系统安装器（Rust 侧随后延迟退出自身，
 *   避免国产 ROM 判定「应用正在运行」而拒绝安装）；"need_permission" 已跳到授权页；"err:xxx" 失败原因。
 * - {@link #statusBarHeight(Context)}：返回系统状态栏高度（dp/CSS px），供前端让出顶部安全区。
 *
 * 注意：这两个方法只从 Rust 侧按方法名字符串反射调用，Java/Kotlin 侧没有任何直接引用，
 * 必须在 proguard-rules.pro 里保留（本仓库 patch-android-install.py 会自动补），
 * 否则 release 包被 R8 剥离方法后 JNI 会抛 NoSuchMethodError 并导致进程崩溃。
 */
public final class AusicInstall {
    private AusicInstall() {}

    public static String install(Context ctx, String path) {
        try {
            File apk = new File(path);
            if (!apk.isFile()) return "err:安装包不存在，请重新下载";

            if (Build.VERSION.SDK_INT >= 26) {
                // 用户还没允许本应用安装未知应用：先跳到系统授权页，回来后再点「立即安装」
                if (!ctx.getPackageManager().canRequestPackageInstalls()) {
                    Intent set = new Intent(
                            Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                            Uri.parse("package:" + ctx.getPackageName()));
                    set.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    ctx.startActivity(set);
                    return "need_permission";
                }
            }

            Uri uri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", apk);
            Intent it = new Intent(Intent.ACTION_VIEW);
            it.setDataAndType(uri, "application/vnd.android.package-archive");
            it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            if (it.resolveActivity(ctx.getPackageManager()) == null) {
                return "err:系统没有可用的安装程序，请到「文件管理」里打开 APK 安装";
            }
            ctx.startActivity(it);
            return "ok";
        } catch (Throwable t) {
            // 只 catch Exception 会漏掉 NoClassDefFoundError（如 FileProvider 被混淆剥离），
            // 未捕获的 Throwable 会变成 JNI 挂起异常，导致 ART 在线程 detach 时直接杀进程。
            String msg = t.getMessage();
            return "err:" + (msg == null || msg.isEmpty() ? t.getClass().getSimpleName() : msg);
        }
    }

    /** 系统状态栏高度（dp，即 WebView CSS px）；失败返回 0 */
    public static int statusBarHeight(Context ctx) {
        try {
            int id = ctx.getResources().getIdentifier("status_bar_height", "dimen", "android");
            if (id <= 0) return 0;
            float density = ctx.getResources().getDisplayMetrics().density;
            return Math.round(ctx.getResources().getDimensionPixelSize(id) / (density > 0 ? density : 1f));
        } catch (Throwable t) {
            return 0;
        }
    }
}
