package expo.modules.nativeocr

import android.net.Uri
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.chinese.ChineseTextRecognizerOptions
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import kotlin.math.abs

class NativeOcrModule : Module() {
  private val recognizer by lazy {
    TextRecognition.getClient(ChineseTextRecognizerOptions.Builder().build())
  }

  override fun definition() = ModuleDefinition {
    Name("NativeOcr")

    OnDestroy {
      try {
        recognizer.close()
      } catch (_: Exception) {
        // ignore
      }
    }

    AsyncFunction("recognizeText") { imageUri: String, promise: Promise ->
      val context = appContext.reactContext
      if (context == null) {
        promise.reject("ERR_NO_CONTEXT", "React Context 尚未就绪", null)
        return@AsyncFunction
      }

      try {
        val parsedUri = if (imageUri.startsWith("content://") || imageUri.startsWith("file://")) {
          Uri.parse(imageUri)
        } else {
          Uri.fromFile(File(imageUri))
        }

        val inputImage = InputImage.fromFilePath(context, parsedUri)
        // ML Kit 的 boundingBox 处于旋转校正后的正向坐标系中，当旋转角为 90/270 时需交换宽高
        val isRotated = inputImage.rotationDegrees == 90 || inputImage.rotationDegrees == 270
        val imgWidth = (if (isRotated) inputImage.height else inputImage.width).toDouble().coerceAtLeast(1.0)
        val imgHeight = (if (isRotated) inputImage.width else inputImage.height).toDouble().coerceAtLeast(1.0)

        recognizer.process(inputImage)
          .addOnSuccessListener { visionText ->
            val rawLines = mutableListOf<Map<String, Any>>()

            for (block in visionText.textBlocks) {
              for (line in block.lines) {
                val rect = line.boundingBox
                val top = if (rect != null) rect.top / imgHeight else 0.0
                val left = if (rect != null) rect.left / imgWidth else 0.0
                val width = if (rect != null) rect.width() / imgWidth else 0.0
                val height = if (rect != null) rect.height() / imgHeight else 0.0

                rawLines.add(
                  mapOf(
                    "text" to line.text,
                    "confidence" to (line.confidence?.toDouble() ?: 0.95),
                    "top" to top,
                    "left" to left,
                    "width" to width,
                    "height" to height
                  )
                )
              }
            }

            val sortedLines = rawLines.sortedWith { a, b ->
              val topA = a["top"] as Double
              val topB = b["top"] as Double
              if (abs(topA - topB) > 0.012) {
                topA.compareTo(topB)
              } else {
                (a["left"] as Double).compareTo(b["left"] as Double)
              }
            }

            val fullText = sortedLines.joinToString("\n") { it["text"] as String }

            promise.resolve(
              mapOf(
                "engine" to "google_mlkit_zh",
                "fullText" to fullText,
                "lines" to sortedLines
              )
            )
          }
          .addOnFailureListener { e ->
            promise.reject("ERR_MLKIT_OCR", e.localizedMessage ?: "ML Kit 识别失败", e)
          }
      } catch (e: Exception) {
        promise.reject("ERR_IMAGE_READ", e.localizedMessage ?: "读取截图文件失败", e)
      }
    }
  }
}
