# Google ML Kit 依赖的 firebase-components:16.1.0 自带规则缺少成员声明，
# 在 R8 Full Mode（AGP 8+/9 默认开启）下会裁剪掉 TextRegistrar / CommonComponentRegistrar /
# VisionCommonRegistrar 的默认无参构造函数，导致 MlKitContext 未注册任何组件，
# 调用 TextRecognition.getClient() 时抛出 NullPointerException (Object.getClass() on a null object reference)。
-keep class * implements com.google.firebase.components.ComponentRegistrar {
  <init>();
  java.util.List getComponents();
}
