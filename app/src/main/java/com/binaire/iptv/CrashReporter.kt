package com.binaire.iptv

import android.content.Context
import android.os.Build
import java.io.File

/**
 * Remontée des plantages : au crash, le rapport est écrit dans un fichier ;
 * au lancement suivant, il est envoyé dans Firestore (collection « crashes », lisible par l'admin).
 */
object CrashReporter {
    private const val FILE = "last_crash.txt"

    fun install(ctx: Context) {
        val app = ctx.applicationContext
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, e ->
            runCatching {
                val trace = android.util.Log.getStackTraceString(e).take(6000)
                File(app.filesDir, FILE).writeText("${System.currentTimeMillis()}\n${thread.name}\n$trace")
            }
            previous?.uncaughtException(thread, e)
        }
    }

    /** À appeler au démarrage : envoie le rapport du dernier plantage s'il y en a un. */
    fun sendPending(ctx: Context) {
        val app = ctx.applicationContext
        val f = File(app.filesDir, FILE)
        if (!f.exists()) return
        Thread {
            runCatching {
                val lines = f.readText().split("\n", limit = 3)
                val at = lines.getOrNull(0)?.toLongOrNull() ?: System.currentTimeMillis()
                val stack = lines.getOrNull(2).orEmpty()
                val version = runCatching { app.packageManager.getPackageInfo(app.packageName, 0).versionName }.getOrNull() ?: ""
                val id = "c" + at + "_" + (Cloud.deviceUid(app) ?: "x").take(8)
                Cloud.createDoc(Cloud.token(app), "crashes", id, mapOf(
                    "at" to at,
                    "version" to version.take(20),
                    "flavor" to BuildConfig.FLAVOR.take(20),
                    "model" to "${Build.MANUFACTURER} ${Build.MODEL}".take(60),
                    "android" to "${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT})".take(30),
                    "owner" to (Cloud.ownerUid(app) ?: ""),
                    "thread" to lines.getOrNull(1).orEmpty().take(60),
                    "stack" to stack.take(6000),
                ))
            }.onSuccess { f.delete() }
                .onFailure { e -> if (e is Cloud.CloudException && e.code in 400..499) f.delete() }
        }.start()
    }
}
