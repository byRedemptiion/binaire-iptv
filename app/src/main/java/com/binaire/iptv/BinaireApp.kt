package com.binaire.iptv

import android.app.Application

class BinaireApp : Application() {
    override fun onCreate() {
        super.onCreate()
        CrashReporter.install(this)
        CrashReporter.sendPending(this)
        runCatching { Reminders.start(this) }
        runCatching { StoreBilling.sync(this) }
    }
}
