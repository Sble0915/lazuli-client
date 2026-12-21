package dev.lazuli.client

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat

class SessionKeepAliveService : Service() {
  private var wakeLock: PowerManager.WakeLock? = null
  private var wifiLock: WifiManager.WifiLock? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    when (intent?.action) {
      ACTION_STOP -> {
        releaseLocks()
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        stopSelf()
        return START_NOT_STICKY
      }
      else -> {
        val count = intent?.getIntExtra(EXTRA_SESSION_COUNT, 1)?.coerceAtLeast(1) ?: 1
        ensureNotificationChannel()
        val notification = buildNotification(count)
        val fgsType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
          ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
        } else {
          0
        }
        try {
          ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, fgsType)
        } catch (_: Exception) {
          stopSelf()
          return START_NOT_STICKY
        }
        acquireLocks()
      }
    }
    return START_NOT_STICKY
  }

  override fun onDestroy() {
    releaseLocks()
    super.onDestroy()
  }

  override fun onTaskRemoved(rootIntent: Intent?) {
    releaseLocks()
    ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
    stopSelf()
    super.onTaskRemoved(rootIntent)
  }

  private fun acquireLocks() {
    try {
      if (wakeLock == null) {
        val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager
        wakeLock = pm?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "LazuliClient:SessionKeepAlive")
          ?.apply { setReferenceCounted(false) }
      }
      if (wakeLock?.isHeld == false) {
        wakeLock?.acquire()
      }
    } catch (_: Exception) {
      // Best effort; Foreground Service itself provides primary protection
    }

    try {
      if (wifiLock == null) {
        val wm = applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
        val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
          WifiManager.WIFI_MODE_FULL_LOW_LATENCY
        } else {
          @Suppress("DEPRECATION")
          WifiManager.WIFI_MODE_FULL_HIGH_PERF
        }
        wifiLock = wm?.createWifiLock(mode, "LazuliClient:SessionWifi")
          ?.apply { setReferenceCounted(false) }
      }
      if (wifiLock?.isHeld == false) {
        wifiLock?.acquire()
      }
    } catch (_: Exception) {
      // Best effort
    }
  }

  private fun releaseLocks() {
    try {
      if (wakeLock?.isHeld == true) {
        wakeLock?.release()
      }
    } catch (_: Exception) {
    }
    wakeLock = null

    try {
      if (wifiLock?.isHeld == true) {
        wifiLock?.release()
      }
    } catch (_: Exception) {
    }
    wifiLock = null
  }

  private fun ensureNotificationChannel() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val manager = getSystemService(NotificationManager::class.java) ?: return
      if (manager.getNotificationChannel(CHANNEL_ID) == null) {
        val channel = NotificationChannel(
          CHANNEL_ID,
          "SSH 세션 연결 유지",
          NotificationManager.IMPORTANCE_LOW
        ).apply {
          description = "앱 전환 또는 파일 선택 중에도 SSH/SFTP/RDP 연결이 끊어지지 않도록 유지합니다."
          setShowBadge(false)
        }
        manager.createNotificationChannel(channel)
      }
    }
  }

  private fun buildNotification(sessionCount: Int): Notification {
    val openIntent = Intent(this, MainActivity::class.java).apply {
      flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
    }
    val pendingFlags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    } else {
      PendingIntent.FLAG_UPDATE_CURRENT
    }
    val contentIntent = PendingIntent.getActivity(this, 0, openIntent, pendingFlags)

    val text = if (sessionCount == 1) {
      "활성 SSH 세션 1개 연결 유지 중"
    } else {
      "활성 SSH 세션 ${sessionCount}개 연결 유지 중"
    }

    return NotificationCompat.Builder(this, CHANNEL_ID)
      .setSmallIcon(R.mipmap.ic_launcher)
      .setContentTitle("Lazuli Client")
      .setContentText(text)
      .setOngoing(true)
      .setSilent(true)
      .setCategory(NotificationCompat.CATEGORY_SERVICE)
      .setPriority(NotificationCompat.PRIORITY_LOW)
      .setContentIntent(contentIntent)
      .build()
  }

  companion object {
    private const val CHANNEL_ID = "lazuli_session_keepalive"
    private const val NOTIFICATION_ID = 7701
    private const val ACTION_START_OR_UPDATE = "dev.lazuli.client.action.KEEPALIVE_START"
    private const val ACTION_STOP = "dev.lazuli.client.action.KEEPALIVE_STOP"
    private const val EXTRA_SESSION_COUNT = "session_count"

    fun startOrUpdate(context: Context, sessionCount: Int) {
      if (sessionCount <= 0) {
        stop(context)
        return
      }
      val intent = Intent(context.applicationContext, SessionKeepAliveService::class.java).apply {
        action = ACTION_START_OR_UPDATE
        putExtra(EXTRA_SESSION_COUNT, sessionCount)
      }
      try {
        ContextCompat.startForegroundService(context.applicationContext, intent)
      } catch (_: Exception) {
        // Ignore if OS denies FGS start from restricted background state
      }
    }

    fun stop(context: Context) {
      val intent = Intent(context.applicationContext, SessionKeepAliveService::class.java).apply {
        action = ACTION_STOP
      }
      try {
        context.applicationContext.stopService(intent)
      } catch (_: Exception) {
      }
    }
  }
}
