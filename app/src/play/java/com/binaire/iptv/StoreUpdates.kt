package com.binaire.iptv

import android.app.Activity
import androidx.appcompat.app.AlertDialog
import com.google.android.play.core.appupdate.AppUpdateManager
import com.google.android.play.core.appupdate.AppUpdateManagerFactory
import com.google.android.play.core.appupdate.AppUpdateOptions
import com.google.android.play.core.install.InstallStateUpdatedListener
import com.google.android.play.core.install.model.AppUpdateType
import com.google.android.play.core.install.model.InstallStatus
import com.google.android.play.core.install.model.UpdateAvailability

/**
 * Version Play Store : mises à jour intégrées de Google (In-App Updates).
 * - Mode flexible : téléchargement en arrière-plan pendant qu'on regarde, puis « Redémarrer » pour installer.
 * - Mode immédiat (écran Google bloquant) seulement si la version installée a 7 jours de retard ou plus.
 */
object StoreUpdates {
    private const val REQUEST = 4721
    private const val FORCE_AFTER_DAYS = 7
    private var manager: AppUpdateManager? = null
    private var listener: InstallStateUpdatedListener? = null
    private var asked = false

    private fun manager(activity: Activity): AppUpdateManager =
        manager ?: AppUpdateManagerFactory.create(activity.applicationContext).also { manager = it }

    /** À chaque retour sur l'accueil : 1re fois, propose la mise à jour si le Play Store en a une ; ensuite [resume]. */
    fun check(activity: Activity) {
        if (asked) { resume(activity); return }
        asked = true
        val m = runCatching { manager(activity) }.getOrNull() ?: return
        m.appUpdateInfo.addOnSuccessListener { info ->
            if (activity.isFinishing) return@addOnSuccessListener
            if (info.installStatus() == InstallStatus.DOWNLOADED) { askRestart(activity, m); return@addOnSuccessListener }
            if (info.updateAvailability() != UpdateAvailability.UPDATE_AVAILABLE) return@addOnSuccessListener
            val stale = info.clientVersionStalenessDays() ?: 0
            val type = when {
                stale >= FORCE_AFTER_DAYS && info.isUpdateTypeAllowed(AppUpdateType.IMMEDIATE) -> AppUpdateType.IMMEDIATE
                info.isUpdateTypeAllowed(AppUpdateType.FLEXIBLE) -> AppUpdateType.FLEXIBLE
                else -> return@addOnSuccessListener
            }
            if (type == AppUpdateType.FLEXIBLE) listen(activity, m)
            start(activity, m, info, type)
        }
    }

    /** Au retour sur l'accueil : mise à jour téléchargée → proposer de redémarrer ; mise à jour forcée interrompue → la reprendre. */
    fun resume(activity: Activity) {
        val m = manager ?: return
        m.appUpdateInfo.addOnSuccessListener { info ->
            if (activity.isFinishing) return@addOnSuccessListener
            when {
                info.installStatus() == InstallStatus.DOWNLOADED -> askRestart(activity, m)
                info.updateAvailability() == UpdateAvailability.DEVELOPER_TRIGGERED_UPDATE_IN_PROGRESS ->
                    start(activity, m, info, AppUpdateType.IMMEDIATE)
            }
        }
    }

    @Suppress("DEPRECATION")
    private fun start(activity: Activity, m: AppUpdateManager, info: com.google.android.play.core.appupdate.AppUpdateInfo, type: Int) {
        runCatching { m.startUpdateFlowForResult(info, activity, AppUpdateOptions.defaultOptions(type), REQUEST) }
    }

    private fun listen(activity: Activity, m: AppUpdateManager) {
        if (listener != null) return
        val l = InstallStateUpdatedListener { state ->
            if (state.installStatus() == InstallStatus.DOWNLOADED) {
                activity.runOnUiThread { if (!activity.isFinishing) askRestart(activity, m) }
            }
        }
        listener = l
        m.registerListener(l)
    }

    private var dialogShown = false
    private fun askRestart(activity: Activity, m: AppUpdateManager) {
        if (dialogShown) return
        dialogShown = true
        AlertDialog.Builder(activity)
            .setTitle(R.string.store_update_ready_title)
            .setMessage(R.string.store_update_ready_msg)
            .setPositiveButton(R.string.store_update_restart) { _, _ ->
                listener?.let { m.unregisterListener(it) }; listener = null
                m.completeUpdate()
            }
            .setNegativeButton(R.string.common_later, null)
            .setOnDismissListener { dialogShown = false }
            .show()
    }
}
