# AusicInstall 的两个静态方法只由 Rust 侧通过 JNI 方法名字符串调用，
# Java/Kotlin 侧没有直接引用；R8 默认会把它们当无用代码删掉，
# 导致 v0.5.6 及以前版本点「立即安装」时 JNI 抛 NoSuchMethodError、ART 直接杀进程（「Ausic 已停止运行」）。
-keep class com.aunger.ausic.AusicInstall { *; }
-keep class androidx.core.content.FileProvider { *; }
