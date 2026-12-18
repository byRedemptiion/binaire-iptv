package com.binaire.iptv

import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/**
 * Rappels du guide TV : « préviens-moi quand ce programme commence ».
 * Rangés dans le compte (users/{uid}/reminders) : un rappel posé sur la TV sonne aussi sur les téléphones
 * du compte si « Aussi sur mon téléphone » est coché.
 */
object Reminders {
    data class Reminder(val id: String, val channel: String, val streamId: String, val title: String,
                        val start: Long, val end: Long, val phone: Boolean, val origin: String)

    private const val CHANNEL = "binaire_reminders"
    private const val WORK = "binaire_reminders_sync"
    private const val LEAD = 5 * 60 // secondes avant le début

    private fun sp(ctx: Context) = ctx.applicationContext.getSharedPreferences("binaire_reminders", Context.MODE_PRIVATE)
    fun id(streamId: String, start: Long) = "${streamId}_$start".replace(Regex("[^A-Za-z0-9_-]"), "_")
    private fun isTv(ctx: Context) =
        (ctx.resources.configuration.uiMode and Configuration.UI_MODE_TYPE_MASK) == Configuration.UI_MODE_TYPE_TELEVISION

    private fun toJson(r: Reminder) = JSONObject().put("channel", r.channel).put("streamId", r.streamId).put("title", r.title)
        .put("start", r.start).put("end", r.end).put("phone", r.phone).put("origin", r.origin).toString()
    private fun fromJson(id: String, s: String): Reminder? = runCatching {
        val o = JSONObject(s)
        Reminder(id, o.optString("channel"), o.optString("streamId"), o.optString("title"), o.optLong("start"), o.optLong("end"),
            o.optBoolean("phone"), o.optString("origin"))
    }.getOrNull()

    fun all(ctx: Context): List<Reminder> = sp(ctx).all.mapNotNull { (k, v) -> (v as? String)?.let { fromJson(k, it) } }
    fun has(ctx: Context, streamId: String, start: Long) = sp(ctx).contains(id(streamId, start))

    fun add(ctx: Context, channel: String, streamId: String, e: EpgEntry, phone: Boolean) {
        val app = ctx.applicationContext
        val r = Reminder(id(streamId, e.start), channel.take(80), streamId, e.title.take(120), e.start, e.end, phone, Cloud.deviceUid(app) ?: "")
        sp(app).edit().putString(r.id, toJson(r)).apply()
        schedule(app, r)
        val owner = Cloud.ownerUid(app) ?: return
        Thread {
            runCatching {
                Cloud.setDoc(Cloud.token(app), "users/$owner/reminders/${r.id}", mapOf(
                    "channel" to r.channel, "streamId" to r.streamId, "title" to r.title, "start" to r.start, "end" to r.end,
                    "phone" to r.phone, "origin" to r.origin, "createdAt" to System.currentTimeMillis()))
            }
        }.start()
    }

    fun remove(ctx: Context, streamId: String, start: Long) {
        val app = ctx.applicationContext
        val rid = id(streamId, start)
        sp(app).edit().remove(rid).apply()
        cancel(app, rid)
        val owner = Cloud.ownerUid(app) ?: return
        Thread { runCatching { Cloud.deleteDoc(Cloud.token(app), "users/$owner/reminders/$rid") } }.start()
    }

    /** Ce rappel doit-il sonner sur cet appareil ? (posé ici, ou « aussi sur mon téléphone » et on est un téléphone) */
    private fun ringsHere(ctx: Context, r: Reminder) = r.origin == (Cloud.deviceUid(ctx) ?: "") || (r.phone && !isTv(ctx))

    private fun pending(ctx: Context, rid: String, r: Reminder?): PendingIntent {
        val i = Intent(ctx, Receiver::class.java).setAction("binaire.REMINDER.$rid").putExtra("id", rid)
        if (r != null) i.putExtra("title", r.title).putExtra("channel", r.channel).putExtra("start", r.start)
        return PendingIntent.getBroadcast(ctx, rid.hashCode(), i, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }

    private fun schedule(ctx: Context, r: Reminder) {
        if (!ringsHere(ctx, r)) return
        val at = (r.start - LEAD) * 1000
        if (r.start * 1000 < System.currentTimeMillis()) return
        val am = ctx.getSystemService(AlarmManager::class.java) ?: return
        runCatching { am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, maxOf(at, System.currentTimeMillis() + 5_000), pending(ctx, r.id, r)) }
    }

    private fun cancel(ctx: Context, rid: String) {
        runCatching { ctx.getSystemService(AlarmManager::class.java)?.cancel(pending(ctx, rid, null)) }
    }

    /** Récupère les rappels du compte (posés sur les autres appareils) et programme ceux qui doivent sonner ici. */
    fun sync(ctx: Context) {
        val app = ctx.applicationContext
        val owner = Cloud.ownerUid(app) ?: return
        val now = System.currentTimeMillis() / 1000
        val docs = runCatching { Cloud.listDocs(Cloud.token(app), "users/$owner/reminders") }.getOrNull() ?: return
        val ed = sp(app).edit()
        val seen = HashSet<String>()
        for ((rid, m) in docs) {
            val end = (m["end"] as? Long) ?: 0L
            if (end in 1 until now) { // terminé : on fait le ménage
                runCatching { Cloud.deleteDoc(Cloud.token(app), "users/$owner/reminders/$rid") }
                continue
            }
            val r = Reminder(rid, m["channel"] as? String ?: "", m["streamId"] as? String ?: "", m["title"] as? String ?: "",
                (m["start"] as? Long) ?: 0L, end, m["phone"] as? Boolean ?: false, m["origin"] as? String ?: "")
            seen += rid
            ed.putString(rid, toJson(r))
            schedule(app, r)
        }
        // Rappels supprimés depuis un autre appareil.
        for (r in all(app)) if (r.id !in seen && r.end < now + 86_400 && r.origin != (Cloud.deviceUid(app) ?: "-")) { ed.remove(r.id); cancel(app, r.id) }
        for (r in all(app)) if (r.end in 1 until now) ed.remove(r.id)
        ed.apply()
    }

    fun start(ctx: Context) {
        val req = PeriodicWorkRequestBuilder<SyncWorker>(15, TimeUnit.MINUTES).build()
        WorkManager.getInstance(ctx).enqueueUniquePeriodicWork(WORK, ExistingPeriodicWorkPolicy.KEEP, req)
        Thread { runCatching { sync(ctx) } }.start()
    }

    class SyncWorker(ctx: Context, params: WorkerParameters) : CoroutineWorker(ctx, params) {
        override suspend fun doWork(): Result { runCatching { sync(applicationContext) }; return Result.success() }
    }

    class Receiver : BroadcastReceiver() {
        override fun onReceive(ctx: Context, intent: Intent) {
            val title = intent.getStringExtra("title") ?: return
            val channel = intent.getStringExtra("channel") ?: ""
            val start = intent.getLongExtra("start", 0L)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val nm = ctx.getSystemService(NotificationManager::class.java)
                if (nm.getNotificationChannel(CHANNEL) == null)
                    nm.createNotificationChannel(NotificationChannel(CHANNEL, ctx.getString(R.string.reminder_channel), NotificationManager.IMPORTANCE_HIGH))
            }
            val open = PendingIntent.getActivity(ctx, 0,
                Intent(ctx, SplashActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
            val n = NotificationCompat.Builder(ctx, CHANNEL)
                .setSmallIcon(R.drawable.ic_launcher)
                .setContentTitle(ctx.getString(R.string.reminder_notif_title, title))
                .setContentText(ctx.getString(R.string.reminder_notif_text, EpgCache.time(start), channel))
                .setAutoCancel(true)
                .setContentIntent(open)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .build()
            runCatching { NotificationManagerCompat.from(ctx).notify(intent.getStringExtra("id").hashCode(), n) }
        }
    }
}
