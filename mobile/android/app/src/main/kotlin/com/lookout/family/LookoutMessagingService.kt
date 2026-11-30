package com.lookout.family

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.google.android.gms.tasks.Tasks
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import com.google.firebase.storage.FirebaseStorage
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.TimeUnit

/**
 * Handles data-only high-priority FCM alerts per CONTRACT.md §5 (v1.1):
 *  - Selects severity-matched notification channel (urgent_alerts / check_ins / info)
 *  - Fetches optional alert JPEG from Firebase Storage for BigPictureStyle
 *  - Silently updates or cancels existing notifications on kind == "alert_update"
 */
class LookoutMessagingService : FirebaseMessagingService() {

    companion object {
        const val CHANNEL_URGENT = "urgent_alerts"
        const val CHANNEL_CHECK_IN = "check_ins"
        const val CHANNEL_INFO = "info"

        fun ensureChannels(context: Context) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
            val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val channels = listOf(
                NotificationChannel(
                    CHANNEL_URGENT,
                    "Urgent safety alerts",
                    NotificationManager.IMPORTANCE_HIGH
                ).apply { description = "Possible falls and help gestures" },
                NotificationChannel(
                    CHANNEL_CHECK_IN,
                    "Check-in alerts",
                    NotificationManager.IMPORTANCE_DEFAULT
                ).apply { description = "Absence, stillness, and Hub status alerts" },
                NotificationChannel(
                    CHANNEL_INFO,
                    "Activity updates",
                    NotificationManager.IMPORTANCE_LOW
                ).apply {
                    description = "General rules and quiet updates"
                    setSound(null, null)
                }
            )
            channels.forEach { manager.createNotificationChannel(it) }
        }
    }

    override fun onMessageReceived(message: RemoteMessage) {
        ensureChannels(this)
        val data = message.data
        if (data.isEmpty()) return

        val kind = data["kind"] ?: return
        val homeId = data["homeId"] ?: ""
        val alertId = data["alertId"] ?: "hub_status"
        val notificationId = alertId.hashCode()
        val manager = NotificationManagerCompat.from(this)

        if (kind == "alert_update") {
            val status = data["status"] ?: ""
            if (status == "resolved" || status == "auto_resolved" || status == "acknowledged") {
                // FCM posts background alerts under the server's tag and ID 0.
                manager.cancel(alertId, 0)
                manager.cancel(notificationId)
                // Replace silently (no sound/vibration) or dismiss if resolved.
                if (status == "resolved" || status == "auto_resolved") {
                    return
                }
                val title = data["title"] ?: "Alert updated"
                val body = data["body"] ?: "Handled by a family member"
                val silentNotif = NotificationCompat.Builder(this, CHANNEL_INFO)
                    .setSmallIcon(R.drawable.ic_lookout_notification)
                    .setContentTitle(title)
                    .setContentText(body)
                    .setSilent(true)
                    .setAutoCancel(true)
                    .setContentIntent(buildOpenIntent(homeId, alertId))
                    .build()
                runCatching { manager.notify(alertId, 0, silentNotif) }
                return
            }

            // Asynchronous image attachment for an already-open alert: silently upgrade
            // the existing notification in-place with BigPictureStyle (no second chime).
            val hasImage = data["hasImage"] == "true"
            val imageUrl = data["imageUrl"]
            if (status == "open" && (hasImage || !imageUrl.isNullOrBlank())) {
                val bmp = fetchAlertBitmap(homeId, alertId, imageUrl) ?: return
                val severity = data["severity"] ?: "check_in"
                val channelId = channelForSeverity(severity)
                val title = data["title"] ?: "Lookout safety alert"
                val body = data["body"] ?: "Tap to view details"
                val upgraded = NotificationCompat.Builder(this, channelId)
                    .setSmallIcon(R.drawable.ic_lookout_notification)
                    .setContentTitle(title)
                    .setContentText(body)
                    .setLargeIcon(bmp)
                    .setStyle(
                        NotificationCompat.BigPictureStyle()
                            .bigPicture(bmp)
                            .bigLargeIcon(null as Bitmap?)
                            .setSummaryText(body)
                    )
                    .setSilent(true)
                    .setOnlyAlertOnce(true)
                    .setAutoCancel(true)
                    .setPriority(priorityForSeverity(severity))
                    .setContentIntent(buildOpenIntent(homeId, alertId))
                    .build()
                runCatching { manager.notify(alertId, 0, upgraded) }
            }
            return
        }

        val severity = data["severity"] ?: "check_in"
        val channelId = channelForSeverity(severity)
        val title = data["title"] ?: message.notification?.title ?: "Lookout alert"
        val body = data["body"] ?: message.notification?.body ?: "Tap to view details"
        val hasImage = data["hasImage"] == "true"
        val imageUrl = data["imageUrl"]

        val builder = NotificationCompat.Builder(this, channelId)
            .setSmallIcon(R.drawable.ic_lookout_notification)
            .setContentTitle(title)
            .setContentText(body)
            .setAutoCancel(true)
            .setPriority(priorityForSeverity(severity))
            .setContentIntent(buildOpenIntent(homeId, alertId))

        if ((hasImage || !imageUrl.isNullOrBlank()) && homeId.isNotEmpty() && alertId.isNotEmpty()) {
            fetchAlertBitmap(homeId, alertId, imageUrl)?.let { bmp ->
                builder
                    .setLargeIcon(bmp)
                    .setStyle(
                        NotificationCompat.BigPictureStyle()
                            .bigPicture(bmp)
                            .bigLargeIcon(null as Bitmap?)
                            .setSummaryText(body)
                    )
            }
        }

        runCatching { manager.notify(alertId, 0, builder.build()) }
    }

    private fun channelForSeverity(severity: String): String = when (severity) {
        "urgent" -> CHANNEL_URGENT
        "info" -> CHANNEL_INFO
        else -> CHANNEL_CHECK_IN
    }

    private fun priorityForSeverity(severity: String): Int = when (severity) {
        "urgent" -> NotificationCompat.PRIORITY_HIGH
        "info" -> NotificationCompat.PRIORITY_LOW
        else -> NotificationCompat.PRIORITY_DEFAULT
    }

    private fun fetchAlertBitmap(homeId: String, alertId: String, imageUrl: String?): Bitmap? {
        if (!imageUrl.isNullOrBlank() && imageUrl.startsWith("https://")) {
            fetchBitmapFromUrl(imageUrl)?.let { return it }
        }
        if (homeId.isEmpty() || alertId.isEmpty()) return null
        return try {
            val ref = FirebaseStorage.getInstance().reference
                .child("homes/$homeId/alerts/$alertId.jpg")
            val bytes = Tasks.await(ref.getBytes(256 * 1024), 5, TimeUnit.SECONDS)
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
        } catch (_: Throwable) {
            null
        }
    }

    private fun fetchBitmapFromUrl(urlStr: String): Bitmap? {
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
                connectTimeout = 5000
                readTimeout = 5000
                instanceFollowRedirects = true
            }
            if (conn.responseCode !in 200..299) return null
            val maxBytes = 256 * 1024
            conn.inputStream.use { input ->
                val out = ByteArrayOutputStream()
                val buf = ByteArray(8192)
                var total = 0
                while (true) {
                    val read = input.read(buf)
                    if (read <= 0) break
                    total += read
                    if (total > maxBytes) return null
                    out.write(buf, 0, read)
                }
                val bytes = out.toByteArray()
                BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
            }
        } catch (_: Throwable) {
            null
        } finally {
            conn?.disconnect()
        }
    }

    private fun buildOpenIntent(homeId: String, alertId: String): PendingIntent {
        val intent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra("homeId", homeId)
            putExtra("alertId", alertId)
        }
        return PendingIntent.getActivity(
            this,
            alertId.hashCode(),
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
    }
}
