package dev.lazuli.client

import android.graphics.Color
import android.os.Bundle
import android.view.View
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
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
}
