package dev.lazuli.client

import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.lang.ref.WeakReference
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

class LazuliAndroidBridge(private val activity: MainActivity) {
  @JavascriptInterface
  fun setActiveSessionCount(count: Int) {
    activity.runOnUiThread {
      activity.updateActiveSessionCount(count)
    }
  }

  @JavascriptInterface
  fun copyFileToContentUri(tempPath: String, contentUri: String, callbackId: String) {
    activity.copyFileToContentUriAsync(tempPath, contentUri, callbackId)
  }
}

class MainActivity : TauriActivity() {
  @Volatile
  private var activeSessionCount: Int = 0
  private var webViewRef: WeakReference<WebView>? = null
  private val ioExecutor: ExecutorService = Executors.newCachedThreadPool()

  override fun onCreate(savedInstanceState: Bundle?) {
    val bgColor = Color.parseColor("#11111b")
    enableEdgeToEdge(
      statusBarStyle = SystemBarStyle.dark(bgColor),
      navigationBarStyle = SystemBarStyle.dark(bgColor)
    )
    super.onCreate(savedInstanceState)

    window.decorView.setBackgroundColor(bgColor)
    val contentView: View = findViewById(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(contentView) { view, insets ->
      val bars = insets.getInsets(
        WindowInsetsCompat.Type.systemBars() or
          WindowInsetsCompat.Type.displayCutout() or
          WindowInsetsCompat.Type.ime()
      )
      view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
      WindowInsetsCompat.CONSUMED
    }
    ViewCompat.requestApplyInsets(contentView)
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    webViewRef = WeakReference(webView)
    webView.addJavascriptInterface(LazuliAndroidBridge(this), "LazuliAndroid")
  }

  override fun onPause() {
    if (activeSessionCount > 0) {
      SessionKeepAliveService.startOrUpdate(this, activeSessionCount)
    }
    super.onPause()
  }

  override fun onDestroy() {
    webViewRef = null
    if (isFinishing) {
      ioExecutor.shutdownNow()
      SessionKeepAliveService.stop(this)
    }
    super.onDestroy()
  }

  fun updateActiveSessionCount(count: Int) {
    activeSessionCount = count.coerceAtLeast(0)
    if (activeSessionCount > 0) {
      SessionKeepAliveService.startOrUpdate(this, activeSessionCount)
    } else {
      SessionKeepAliveService.stop(this)
    }
  }

  fun copyFileToContentUriAsync(tempPath: String, contentUri: String, callbackId: String) {
    ioExecutor.execute {
      var sourceFile: File? = null
      var allowedToDelete = false
      try {
        val allowedDir = File(cacheDir, "sftp-downloads").canonicalFile
        val candidate = File(tempPath).canonicalFile
        if (!candidate.path.startsWith(allowedDir.path + File.separator)) {
          throw SecurityException("Invalid temporary download path")
        }
        sourceFile = candidate
        allowedToDelete = true

        if (!candidate.isFile) {
          throw IllegalStateException("Temporary download file not found")
        }

        val uri = Uri.parse(contentUri)
        if (uri.scheme != "content") {
          throw IllegalArgumentException("Expected Android content:// URI")
        }

        val outputStream = try {
          contentResolver.openOutputStream(uri, "wt")
        } catch (_: Exception) {
          null
        } ?: contentResolver.openOutputStream(uri, "w")
          ?: contentResolver.openOutputStream(uri)
          ?: throw IllegalStateException("Failed to open Android content URI for writing")

        FileInputStream(candidate).use { input ->
          outputStream.use { output ->
            input.copyTo(output, 64 * 1024)
            output.flush()
          }
        }

        deliverCopyCallback(callbackId, true, "")
      } catch (t: Throwable) {
        val msg = t.message ?: t.javaClass.simpleName
        deliverCopyCallback(callbackId, false, msg)
      } finally {
        if (allowedToDelete) {
          try {
            sourceFile?.delete()
          } catch (_: Throwable) {
            // Best-effort cleanup
          }
        }
      }
    }
  }

  private fun deliverCopyCallback(callbackId: String, ok: Boolean, errorMessage: String) {
    val js = "window.__lazuliAndroidCopyCallback && window.__lazuliAndroidCopyCallback(" +
      "${JSONObject.quote(callbackId)}, $ok, ${JSONObject.quote(errorMessage)});"
    runOnUiThread {
      webViewRef?.get()?.evaluateJavascript(js, null)
    }
  }
}
