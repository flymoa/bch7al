package app.bch7al.reader

import android.net.Uri
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class ReceiptReaderModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("Bch7alReceiptReader")

    AsyncFunction("readLines") { source: String, promise: Promise ->
      val context = requireNotNull(appContext.reactContext)
      val uri = Uri.parse(source)
      require(uri.scheme == "file" || uri.scheme == "content")
      val image = InputImage.fromFilePath(context, uri)
      val reader = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)
      try {
        reader.process(image).addOnCompleteListener { task ->
          try {
            if (!task.isSuccessful) {
              promise.reject("ERR_RECEIPT_OCR", "Could not read receipt", task.exception)
            } else {
              val lines = task.result.textBlocks.flatMap { it.lines }.mapNotNull { line ->
                val box = line.boundingBox ?: return@mapNotNull null
                mapOf("text" to line.text, "top" to box.top, "left" to box.left,
                  "width" to box.width(), "height" to box.height())
              }
              promise.resolve(lines)
            }
          } finally {
            reader.close()
          }
        }
      } catch (error: Exception) {
        reader.close()
        promise.reject("ERR_RECEIPT_OCR", "Could not process image", error)
      }
    }
  }
}
