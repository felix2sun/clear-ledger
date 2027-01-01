package expo.modules.shareintent

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.provider.OpenableColumns
import android.util.Base64
import android.util.Log
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.UUID
import java.util.concurrent.Executors
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sqrt

class ShareIntentModule : Module() {
  companion object {
    private const val EVENT_NAME = "onShareIntentReceived"
    private const val SHARE_DIR = "shared-inbox"
    private const val MAX_RAW_BYTES = 1_500_000L
    private const val MAX_SHORT_SIDE = 1600
    private const val MAX_PIXELS = 8_000_000.0
    private const val JPEG_QUALITY = 85
    private val DIRECT_MIMES = setOf("image/jpeg", "image/png", "image/webp")
  }

  /** 串行 IO 线程池：所有磁盘拷贝、图片压缩及 pendingImages / isObserving 读写均在此执行 */
  private val ioExecutor = Executors.newSingleThreadExecutor()

  /** 仅在 ioExecutor 上访问 */
  private var pendingImages: List<Map<String, String>> = emptyList()
  private var isObserving: Boolean = false

  /** 主线程/调用线程上对同一个 Intent 去重，避免 OnCreate / OnNewIntent / 重载重复入队 */
  @Volatile
  private var lastHandledIntent: Intent? = null

  private fun getShareDir(): File? =
    appContext.reactContext?.cacheDir?.let { File(it, SHARE_DIR) }

  override fun definition() = ModuleDefinition {
    Name("ShareIntent")

    Events(EVENT_NAME)

    OnCreate {
      // 冷启动尽早把 content:// 拷贝进沙箱，防止分享方进程结束导致 URI 授权失效；不主动发事件，由 JS 拉取
      appContext.currentActivity?.intent?.let { captureIntent(it, emitIfObserving = false) }
    }

    OnActivityEntersForeground {
      // 部分设备冷启动时 OnCreate 阶段 currentActivity 尚未就绪，进前台时第一时间补抓，防止分享方 URI 临时授权过期
      appContext.currentActivity?.intent?.let { captureIntent(it, emitIfObserving = true) }
    }

    OnStartObserving(EVENT_NAME) {
      submitSafely {
        isObserving = true
        // 若在监听注册前已有 OnNewIntent / OnActivityEntersForeground 写入的积压图片，立即推送给 JS
        if (pendingImages.isNotEmpty()) {
          val images = pendingImages
          pendingImages = emptyList()
          sendEvent(EVENT_NAME, mapOf("images" to images))
        }
      }
    }

    OnStopObserving(EVENT_NAME) {
      submitSafely { isObserving = false }
    }

    OnNewIntent { intent ->
      captureIntent(intent, emitIfObserving = true)
    }

    AsyncFunction("getInitialSharedImages") { promise: Promise ->
      // 模块实例重建（如开发环境重载）时兜底再检查一次当前 Activity 的 Intent；不触发事件，避免重复投递
      appContext.currentActivity?.intent?.let { captureIntent(it, emitIfObserving = false) }

      val queued = submitSafely {
        val images = pendingImages
        pendingImages = emptyList()
        promise.resolve(images)
      }
      if (!queued) {
        promise.resolve(emptyList<Map<String, String>>())
      }
    }

    AsyncFunction("readAsDataUrl") { uriString: String, promise: Promise ->
      val queued = submitSafely {
        try {
          val file = resolveFile(uriString)
          promise.resolve(encodeFileAsDataUrl(file))
        } catch (e: Exception) {
          promise.reject("ERR_READ_IMAGE", "无法读取分享的图片: ${e.message}", e)
        }
      }
      if (!queued) {
        promise.reject("ERR_EXECUTOR_SHUTDOWN", "分享模块正在销毁，请重试", null)
      }
    }

    AsyncFunction("clearSharedImages") { uriStrings: List<String>, promise: Promise ->
      val queued = submitSafely {
        uriStrings.forEach { uriString ->
          try {
            resolveFile(uriString).delete()
          } catch (_: Exception) {
            // 忽略单个文件删除失败
          }
        }
        promise.resolve(null)
      }
      if (!queued) {
        promise.resolve(null)
      }
    }

    OnDestroy {
      ioExecutor.shutdownNow()
      clearInbox()
    }
  }

  private fun submitSafely(block: () -> Unit): Boolean {
    return try {
      ioExecutor.execute(block)
      true
    } catch (_: Exception) {
      false
    }
  }

  private fun captureIntent(intent: Intent?, emitIfObserving: Boolean) {
    val context = appContext.currentActivity ?: appContext.reactContext ?: return
    if (intent == null || intent === lastHandledIntent) return
    val action = intent.action ?: return
    if (action != Intent.ACTION_SEND && action != Intent.ACTION_SEND_MULTIPLE) return

    val uris = extractUris(intent, action)
    if (uris.isEmpty()) return

    val intentType = intent.type?.lowercase()
    val hasImageMime = intentType?.startsWith("image/") == true ||
      uris.any { uri ->
        val resolverType = try {
          context.contentResolver.getType(uri)?.lowercase()
        } catch (_: Exception) {
          null
        }
        if (resolverType?.startsWith("image/") == true) {
          true
        } else {
          // 兼容部分国产 ROM 分享时 type 为 */* 或 application/octet-stream，按扩展名兜底识别图片
          val name = queryDisplayName(context, uri) ?: uri.lastPathSegment ?: ""
          val ext = name.substringAfterLast('.', "").lowercase()
          ext in setOf("jpg", "jpeg", "png", "webp", "gif", "heic", "heif", "bmp")
        }
      }
    if (!hasImageMime) return

    lastHandledIntent = intent
    val copyCtx = appContext.currentActivity ?: context.applicationContext

    submitSafely {
      val images = uris.mapNotNull { uri -> copyToInbox(copyCtx, uri, intentType) }
      if (images.isEmpty()) {
        Log.w("ShareIntent", "Failed to copy any shared image URI to inbox (count=${uris.size})")
        return@submitSafely
      }

      if (emitIfObserving && isObserving) {
        // 热启动且 JS 已注册监听时直接推送事件，不再堆积到 pendingImages
        sendEvent(EVENT_NAME, mapOf("images" to images))
      } else {
        pendingImages = pendingImages + images
      }
    }
  }

  private fun extractUris(intent: Intent, action: String): List<Uri> {
    val streamUris: List<Uri> = when (action) {
      Intent.ACTION_SEND -> listOfNotNull(intent.getParcelableExtraCompat(Intent.EXTRA_STREAM))
      Intent.ACTION_SEND_MULTIPLE -> intent.getParcelableArrayListCompat(Intent.EXTRA_STREAM)
      else -> emptyList()
    }
    if (streamUris.isNotEmpty()) return streamUris

    // 兼容部分国产 ROM 截屏工具/图库仅通过 ClipData 传递 URI
    val clipData = intent.clipData ?: return emptyList()
    val clipUris = mutableListOf<Uri>()
    for (i in 0 until clipData.itemCount) {
      clipData.getItemAt(i)?.uri?.let { clipUris.add(it) }
    }
    return clipUris
  }

  /** content:// URI 的授权随分享方进程结束而失效，必须立刻拷贝到应用沙箱 */
  private fun copyToInbox(context: Context, uri: Uri, intentType: String?): Map<String, String>? {
    return try {
      val dir = getShareDir() ?: return null
      if (!dir.exists()) {
        dir.mkdirs()
      }
      val displayName = queryDisplayName(context, uri)
      val resolvedMime = resolveConcreteImageMime(context, uri, intentType, displayName)
      val ext = extensionFor(resolvedMime)
      val target = File(dir, "${UUID.randomUUID()}.$ext")
      context.contentResolver.openInputStream(uri)?.use { input ->
        target.outputStream().use { output -> input.copyTo(output) }
      } ?: return null
      mapOf(
        "uri" to Uri.fromFile(target).toString(),
        "name" to (displayName ?: target.name),
        "mimeType" to resolvedMime
      )
    } catch (_: Exception) {
      null
    }
  }

  /** 按 contentResolver -> intentType -> 扩展名 -> image/jpeg 顺序解析具体 MIME，绝不返回通配符 */
  private fun resolveConcreteImageMime(
    context: Context,
    uri: Uri,
    intentType: String?,
    displayName: String?
  ): String {
    val resolverMime = try {
      context.contentResolver.getType(uri)?.lowercase()?.trim()
    } catch (_: Exception) {
      null
    }
    if (isConcreteImageMime(resolverMime)) return resolverMime!!

    val normalizedIntentType = intentType?.lowercase()?.trim()
    if (isConcreteImageMime(normalizedIntentType)) return normalizedIntentType!!

    val ext = (displayName?.substringAfterLast('.', "") ?: uri.lastPathSegment?.substringAfterLast('.', "") ?: "")
      .lowercase()
      .trim()
    return when (ext) {
      "png" -> "image/png"
      "webp" -> "image/webp"
      "gif" -> "image/gif"
      "heic", "heif" -> "image/heic"
      "jpg", "jpeg" -> "image/jpeg"
      else -> "image/jpeg"
    }
  }

  private fun isConcreteImageMime(mime: String?): Boolean =
    mime != null && mime.startsWith("image/") && mime != "image/*"

  private fun queryDisplayName(context: Context, uri: Uri): String? {
    return try {
      context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
        ?.use { cursor ->
          val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
          if (idx >= 0 && cursor.moveToFirst()) cursor.getString(idx) else null
        }
    } catch (_: Exception) {
      null
    }
  }

  private fun extensionFor(mime: String): String = when (mime.lowercase()) {
    "image/png" -> "png"
    "image/webp" -> "webp"
    "image/gif" -> "gif"
    "image/heic", "image/heif" -> "heic"
    else -> "jpg"
  }

  private fun mimeForFileExtension(ext: String): String = when (ext.lowercase()) {
    "png" -> "image/png"
    "webp" -> "image/webp"
    "gif" -> "image/gif"
    "heic", "heif" -> "image/heic"
    else -> "image/jpeg"
  }

  /** 对小尺寸标准格式直出；对大图或 HEIC/GIF 等非标准格式按比例缩放并压为 JPEG，兼顾长截图清晰度与请求体积 */
  private fun encodeFileAsDataUrl(file: File): String {
    val mime = mimeForFileExtension(file.extension)
    if (file.length() <= MAX_RAW_BYTES && mime in DIRECT_MIMES) {
      val bytes = file.readBytes()
      return "data:$mime;base64,${Base64.encodeToString(bytes, Base64.NO_WRAP)}"
    }

    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeFile(file.absolutePath, bounds)
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) {
      val bytes = file.readBytes()
      return "data:$mime;base64,${Base64.encodeToString(bytes, Base64.NO_WRAP)}"
    }

    val sampleSize = computeInSampleSize(bounds.outWidth, bounds.outHeight)
    val decodeOpts = BitmapFactory.Options().apply { inSampleSize = sampleSize }
    val decoded = BitmapFactory.decodeFile(file.absolutePath, decodeOpts)
    if (decoded == null) {
      val bytes = file.readBytes()
      return "data:$mime;base64,${Base64.encodeToString(bytes, Base64.NO_WRAP)}"
    }

    var scaled: Bitmap? = null
    try {
      val targetBitmap = maybeScaleDown(decoded)
      if (targetBitmap !== decoded) {
        scaled = targetBitmap
      }
      val output = ByteArrayOutputStream()
      targetBitmap.compress(Bitmap.CompressFormat.JPEG, JPEG_QUALITY, output)
      val b64 = Base64.encodeToString(output.toByteArray(), Base64.NO_WRAP)
      return "data:image/jpeg;base64,$b64"
    } finally {
      scaled?.recycle()
      decoded.recycle()
    }
  }

  private fun computeInSampleSize(width: Int, height: Int): Int {
    var sample = 1
    while (true) {
      val nextSample = sample * 2
      val nextW = width / nextSample
      val nextH = height / nextSample
      val nextMin = min(nextW, nextH)
      val nextPixels = nextW.toDouble() * nextH.toDouble()
      if (nextMin >= MAX_SHORT_SIDE || nextPixels >= MAX_PIXELS) {
        sample = nextSample
      } else {
        break
      }
    }
    return sample
  }

  private fun maybeScaleDown(bitmap: Bitmap): Bitmap {
    val w = bitmap.width
    val h = bitmap.height
    val minSide = min(w, h).toDouble()
    val pixels = w.toDouble() * h.toDouble()
    val shortScale = if (minSide > MAX_SHORT_SIDE) MAX_SHORT_SIDE / minSide else 1.0
    val pixelScale = if (pixels > MAX_PIXELS) sqrt(MAX_PIXELS / pixels) else 1.0
    val scale = min(1.0, min(shortScale, pixelScale))
    if (scale >= 0.999) return bitmap

    val targetW = (w * scale).roundToInt().coerceAtLeast(1)
    val targetH = (h * scale).roundToInt().coerceAtLeast(1)
    return Bitmap.createScaledBitmap(bitmap, targetW, targetH, true)
  }

  private fun resolveFile(uriString: String): File {
    val dir = getShareDir() ?: throw IllegalStateException("React Context 尚未就绪")
    val uri = Uri.parse(uriString)
    val file = if (uri.scheme == "file") File(uri.path ?: "") else File(uriString)
    // 只允许访问应用自己的收件箱目录（必须带路径分隔符，防止同前缀目录逃逸）
    val inbox = dir.canonicalFile
    val canonical = file.canonicalFile
    val prefix = if (inbox.path.endsWith(File.separator)) inbox.path else inbox.path + File.separator
    if (!canonical.path.startsWith(prefix)) {
      throw SecurityException("只能访问分享收件箱内的文件")
    }
    return canonical
  }

  private fun clearInbox() {
    val dir = getShareDir() ?: return
    dir.listFiles()?.forEach { it.delete() }
    dir.delete()
  }

  @Suppress("DEPRECATION")
  private fun Intent.getParcelableExtraCompat(key: String): Uri? =
    if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.TIRAMISU) {
      getParcelableExtra(key, Uri::class.java)
    } else {
      getParcelableExtra(key)
    }

  @Suppress("DEPRECATION")
  private fun Intent.getParcelableArrayListCompat(key: String): List<Uri> =
    if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.TIRAMISU) {
      getParcelableArrayListExtra(key, Uri::class.java) ?: emptyList()
    } else {
      getParcelableArrayListExtra(key) ?: emptyList()
    }
}
