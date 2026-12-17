package com.koder.schoolsbye

import android.Manifest
import android.app.AlarmManager
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.VibrationEffect
import android.provider.Settings
import android.os.Vibrator
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.core.view.WindowInsetsControllerCompat
import org.json.JSONArray

class MainActivity : TauriActivity() {
  // Called from the web page: system bar icons, haptics, daily notifications.
  inner class ThemeBridge {
    @JavascriptInterface
    fun setLightBars(light: Boolean) {
      runOnUiThread {
        val c = WindowInsetsControllerCompat(window, window.decorView)
        c.isAppearanceLightStatusBars = light
        c.isAppearanceLightNavigationBars = light
      }
    }

    /** Short tap. level 1 = soft, 2 = strong. */
    @JavascriptInterface
    fun tick(level: Int) {
      if (level <= 0) return
      if (level >= 2) buzz(VibrationEffect.EFFECT_HEAVY_CLICK, 30, 255) else buzz(VibrationEffect.EFFECT_CLICK, 18, 170)
    }

    /** Firmer one for long presses. */
    @JavascriptInterface
    fun thud(level: Int) {
      if (level <= 0) return
      buzz(VibrationEffect.EFFECT_HEAVY_CLICK, 55, 255, longer = true)
    }

    @JavascriptInterface
    fun askNotifications() {
      if (Build.VERSION.SDK_INT >= 33 &&
        checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
      ) {
        runOnUiThread { requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 7) }
      }
    }

    @JavascriptInterface
    fun canNotify(): Boolean = (getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).areNotificationsEnabled()

    /** System page with this app's notification switches (when the permission dialog can't show any more). */
    @JavascriptInterface
    fun openNotificationSettings() {
      runOnUiThread {
        startActivity(
          Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
            .putExtra(Settings.EXTRA_APP_PACKAGE, packageName)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
        )
      }
    }

    /** Shows a notification right now (to check that they work). */
    @JavascriptInterface
    fun testNotify(title: String, text: String): String {
      val am = getSystemService(Context.ALARM_SERVICE) as AlarmManager
      val exact = Build.VERSION.SDK_INT < 31 || am.canScheduleExactAlarms()
      return NotifyReceiver.show(this@MainActivity, 99, title, text) + ", точные будильники: $exact"
    }

    @JavascriptInterface
    fun canExact(): Boolean =
      Build.VERSION.SDK_INT < 31 || (getSystemService(Context.ALARM_SERVICE) as AlarmManager).canScheduleExactAlarms()

    @JavascriptInterface
    fun openExactSettings() {
      if (Build.VERSION.SDK_INT >= 31) {
        runOnUiThread {
          startActivity(Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, Uri.parse("package:$packageName")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }
      }
    }

    @JavascriptInterface
    fun openBatterySettings() {
      runOnUiThread {
        startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
      }
    }

    /** json: [{at: epochMillis, title, text}, ...] — replaces everything scheduled before. */
    @JavascriptInterface
    fun schedule(json: String) {
      cancelAll()
      val am = getSystemService(Context.ALARM_SERVICE) as AlarmManager
      val arr = JSONArray(json)
      for (i in 0 until arr.length()) {
        val o = arr.getJSONObject(i)
        val pi = pending(i, o.getString("title"), o.getString("text"), PendingIntent.FLAG_UPDATE_CURRENT) ?: continue
        val at = o.getLong("at")
        if (Build.VERSION.SDK_INT < 31 || am.canScheduleExactAlarms()) am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi)
        else am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi)
      }
      getSharedPreferences("notify", MODE_PRIVATE).edit().putInt("count", arr.length()).apply()
    }

    @JavascriptInterface
    fun cancelAll() {
      val am = getSystemService(Context.ALARM_SERVICE) as AlarmManager
      val prefs = getSharedPreferences("notify", MODE_PRIVATE)
      for (i in 0 until prefs.getInt("count", 0)) {
        pending(i, "", "", PendingIntent.FLAG_NO_CREATE)?.let {
          am.cancel(it)
          it.cancel()
        }
      }
      prefs.edit().putInt("count", 0).apply()
    }
  }

  private fun pending(id: Int, title: String, text: String, flag: Int): PendingIntent? {
    val intent = Intent(this, NotifyReceiver::class.java).putExtra("id", id).putExtra("title", title).putExtra("text", text)
    return PendingIntent.getBroadcast(this, id, intent, flag or PendingIntent.FLAG_IMMUTABLE)
  }

  @Suppress("DEPRECATION")
  private fun buzz(effect: Int, ms: Long, amp: Int, longer: Boolean = false) {
    val v = getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
    if (!v.hasVibrator()) return
    if (Build.VERSION.SDK_INT >= 29 && !longer) v.vibrate(VibrationEffect.createPredefined(effect))
    else if (Build.VERSION.SDK_INT >= 26) v.vibrate(VibrationEffect.createOneShot(ms, amp))
    else v.vibrate(ms)
  }

  private var webViewRef: WebView? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        val wv = webViewRef
        if (wv == null) {
          isEnabled = false
          onBackPressedDispatcher.onBackPressed()
          isEnabled = true
          return
        }
        wv.evaluateJavascript("(window.__onBack ? window.__onBack() : false)") { res ->
          if (res != "true") {
            isEnabled = false
            onBackPressedDispatcher.onBackPressed()
            isEnabled = true
          }
        }
      }
    })
  }

  // The app draws its own thin scroll indicator; hide the system one so there is only one.
  override fun onWebViewCreate(webView: WebView) {
    webViewRef = webView
    webView.isVerticalScrollBarEnabled = false
    webView.isHorizontalScrollBarEnabled = false
    webView.overScrollMode = View.OVER_SCROLL_NEVER
    webView.addJavascriptInterface(ThemeBridge(), "AndroidNative")
  }
}
