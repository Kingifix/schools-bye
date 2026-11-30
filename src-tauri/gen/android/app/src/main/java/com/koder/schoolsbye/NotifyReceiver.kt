package com.koder.schoolsbye

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build

/** Shows the daily summary prepared by the web part (title + text come in the intent). */
class NotifyReceiver : BroadcastReceiver() {
  override fun onReceive(ctx: Context, intent: Intent) {
    val title = intent.getStringExtra("title") ?: return
    show(ctx, intent.getIntExtra("id", 0), title, intent.getStringExtra("text") ?: "")
  }

  companion object {
    /** Posts the notification; returns a short diagnostic line. */
    fun show(ctx: Context, id: Int, title: String, text: String): String {
      val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      if (Build.VERSION.SDK_INT >= 26) {
        nm.createNotificationChannel(NotificationChannel("daily2", "Сводка на завтра", NotificationManager.IMPORTANCE_HIGH))
      }
      val open = PendingIntent.getActivity(
        ctx, 0, Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
      )
      val b = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(ctx, "daily2") else Notification.Builder(ctx)
      b.setSmallIcon(R.drawable.ic_notify)
        .setCategory(Notification.CATEGORY_REMINDER)
        .setWhen(System.currentTimeMillis())
        .setShowWhen(true)
        .setContentTitle(title)
        .setContentText(text.lineSequence().firstOrNull() ?: "")
        .setStyle(Notification.BigTextStyle().bigText(text))
        .setContentIntent(open)
        .setAutoCancel(true)
      val nid = id + 1000 + (System.currentTimeMillis() % 1000).toInt()
      nm.notify(nid, b.build())
      val importance = if (Build.VERSION.SDK_INT >= 26) nm.getNotificationChannel("daily2")?.importance else -1
      return "системой разрешены: ${nm.areNotificationsEnabled()}, важность канала: $importance, активных: ${nm.activeNotifications.size}"
    }
  }
}
