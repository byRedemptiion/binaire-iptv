package com.binaire.iptv

import android.app.Application

class BinaireApp : Application() {
    companion object {
        /** L'appli en cours (textes traduits hors des écrans, voir Txt). */
        @Volatile var instance: BinaireApp? = null
            private set
    }

    override fun onCreate() {
        super.onCreate()
        instance = this
        CrashReporter.install(this)
        CrashReporter.sendPending(this)
        runCatching { Reminders.start(this) }
        runCatching { StoreBilling.sync(this) }
        runCatching { cleanCache() }
    }

    /** Restes de fichiers lourds : APK de mise à jour déjà installé, tampon Multi-TV d'une session coupée. */
    private fun cleanCache() {
        val dayAgo = System.currentTimeMillis() - 24 * 3600_000L
        java.io.File(cacheDir, "updates").listFiles()?.forEach { f ->
            if (f.name == "Binaire-IPTV-${BuildConfig.VERSION_NAME}.apk" || f.lastModified() < dayAgo) f.delete()
        }
        java.io.File(cacheDir, "multitv.bin").takeIf { it.exists() }?.delete()
    }
}
