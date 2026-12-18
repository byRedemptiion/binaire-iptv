package com.binaire.iptv

import android.app.Activity
import android.content.Context

/** Version site / Downloader : pas de paiement Google Play (l'abonnement se prend sur le site, via Stripe). */
object StoreBilling {
    const val AVAILABLE = false
    data class Offer(val basePlanId: String, val label: String)
    fun offers(activity: Activity, done: (List<Offer>) -> Unit) = done(emptyList())
    fun subscribe(activity: Activity, offer: Offer, done: (Boolean, String?) -> Unit) = done(false, null)
    fun sync(ctx: Context) {}
}
