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
    }
}
