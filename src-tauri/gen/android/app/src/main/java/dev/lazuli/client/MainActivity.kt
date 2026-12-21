package dev.lazuli.client

import android.graphics.Color
import android.os.Bundle
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class LazuliAndroidBridge(private val activity: MainActivity) {
  @JavascriptInterface
  fun setActiveSessionCount(count: Int) {
    activity.runOnUiThread {
      activity.updateActiveSessionCount(count)
    }
  }
}

class MainActivity : TauriActivity() {
  @Volatile
  private var activeSessionCount: Int = 0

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
    webView.addJavascriptInterface(LazuliAndroidBridge(this), "LazuliAndroid")
  }

  override fun onPause() {
    if (activeSessionCount > 0) {
      SessionKeepAliveService.startOrUpdate(this, activeSessionCount)
    }
    super.onPause()
  }

  override fun onDestroy() {
    if (isFinishing) {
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
}
