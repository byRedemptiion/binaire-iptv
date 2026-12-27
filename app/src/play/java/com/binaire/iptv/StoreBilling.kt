package com.binaire.iptv

import android.app.Activity
import android.content.Context
import android.os.Handler
import android.os.Looper
import com.android.billingclient.api.AcknowledgePurchaseParams
import com.android.billingclient.api.BillingClient
import com.android.billingclient.api.BillingClientStateListener
import com.android.billingclient.api.BillingFlowParams
import com.android.billingclient.api.BillingResult
import com.android.billingclient.api.PendingPurchasesParams
import com.android.billingclient.api.ProductDetails
import com.android.billingclient.api.Purchase
import com.android.billingclient.api.QueryProductDetailsParams
import com.android.billingclient.api.QueryPurchasesParams
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject

/**
 * Abonnement Premium via Google Play (version Play Store uniquement).
 * Produit « binaire_premium », offres de base « mensuel » et « annuel ».
 * Chaque achat est vérifié par notre serveur (Google Play Developer API), qui active le Premium du compte.
 */
object StoreBilling {
    const val AVAILABLE = true
    private const val PRODUCT = "binaire_premium"
    private const val VERIFY_URL = "https://binaire-stripe.binaireiptv.workers.dev/play"

    data class Offer(val basePlanId: String, val label: String, internal val details: ProductDetails? = null, internal val token: String = "")

    private var client: BillingClient? = null
    private var pendingDone: ((Boolean, String?) -> Unit)? = null
    private var appCtx: Context? = null
    private val main = Handler(Looper.getMainLooper())

    private fun client(ctx: Context): BillingClient {
        appCtx = ctx.applicationContext
        client?.let { return it }
        return BillingClient.newBuilder(ctx.applicationContext)
            .setListener { r, purchases ->
                val done = pendingDone
                pendingDone = null
                if (r.responseCode == BillingClient.BillingResponseCode.OK && !purchases.isNullOrEmpty()) {
                    handle(purchases) { ok, err -> main.post { done?.invoke(ok, err) } }
                } else if (r.responseCode == BillingClient.BillingResponseCode.USER_CANCELED) {
                    main.post { done?.invoke(false, null) }
                } else {
                    main.post { done?.invoke(false, r.debugMessage.ifBlank { Txt.get(R.string.billing_play_error, r.responseCode) }) }
                }
            }
            .enablePendingPurchases(PendingPurchasesParams.newBuilder().enableOneTimeProducts().build())
            .enableAutoServiceReconnection()
            .build().also { client = it }
    }

    private fun ready(ctx: Context, then: (BillingClient?) -> Unit) {
        val c = client(ctx)
        if (c.isReady) return then(c)
        c.startConnection(object : BillingClientStateListener {
            override fun onBillingSetupFinished(r: BillingResult) {
                main.post { then(if (r.responseCode == BillingClient.BillingResponseCode.OK) c else null) }
            }
            override fun onBillingServiceDisconnected() {}
        })
    }

    /** Offres disponibles (avec le prix affiché par Google Play dans la devise de l'utilisateur). */
    fun offers(activity: Activity, done: (List<Offer>) -> Unit) {
        ready(activity) { c ->
            if (c == null) return@ready done(emptyList())
            val params = QueryProductDetailsParams.newBuilder().setProductList(listOf(
                QueryProductDetailsParams.Product.newBuilder().setProductId(PRODUCT).setProductType(BillingClient.ProductType.SUBS).build()
            )).build()
            c.queryProductDetailsAsync(params) { r, result ->
                val pd = result.productDetailsList.firstOrNull()
                val out = mutableListOf<Offer>()
                if (r.responseCode == BillingClient.BillingResponseCode.OK && pd != null) {
                    // Une offre par plan de base (sans offre promotionnelle).
                    for (o in pd.subscriptionOfferDetails.orEmpty().filter { it.offerId == null }) {
                        val price = o.pricingPhases.pricingPhaseList.lastOrNull()?.formattedPrice ?: ""
                        val label = when (o.basePlanId) {
                            "mensuel" -> activity.getString(R.string.billing_monthly, price)
                            "annuel" -> activity.getString(R.string.billing_yearly, price)
                            else -> "${o.basePlanId} · $price"
                        }
                        out.add(Offer(o.basePlanId, label, pd, o.offerToken))
                    }
                    out.sortBy { if (it.basePlanId == "annuel") 1 else 0 }
                }
                main.post { done(out) }
            }
        }
    }

    fun subscribe(activity: Activity, offer: Offer, done: (Boolean, String?) -> Unit) {
        val uid = Cloud.ownerUid(activity) ?: return done(false, activity.getString(R.string.premium_need_account))
        val pd = offer.details ?: return done(false, null)
        ready(activity) { c ->
            if (c == null) return@ready done(false, activity.getString(R.string.billing_play_unavailable))
            pendingDone = done
            val params = BillingFlowParams.newBuilder()
                .setProductDetailsParamsList(listOf(
                    BillingFlowParams.ProductDetailsParams.newBuilder().setProductDetails(pd).setOfferToken(offer.token).build()
                ))
                .setObfuscatedAccountId(uid)
                .build()
            val r = c.launchBillingFlow(activity, params)
            if (r.responseCode != BillingClient.BillingResponseCode.OK) { pendingDone = null; done(false, r.debugMessage) }
        }
    }

    /** Fait vérifier les achats par le serveur (active / prolonge le Premium), puis les confirme auprès de Google. */
    private fun handle(purchases: List<Purchase>, done: (Boolean, String?) -> Unit) {
        val ctx = appCtx ?: return done(false, null)
        val uid = Cloud.ownerUid(ctx) ?: return done(false, null)
        Thread {
            var ok = false
            var err: String? = null
            for (p in purchases) {
                if (p.purchaseState != Purchase.PurchaseState.PURCHASED) continue
                runCatching {
                    val body = JSONObject().put("uid", uid).put("token", p.purchaseToken).put("product", p.products.firstOrNull() ?: PRODUCT)
                    val req = Request.Builder().url(VERIFY_URL)
                        .post(body.toString().toRequestBody("application/json".toMediaType())).build()
                    XtreamClient.http.newCall(req).execute().use { res ->
                        if (!res.isSuccessful) error(Txt.get(R.string.billing_verify_refused, res.code))
                    }
                    ok = true
                    if (!p.isAcknowledged) client?.acknowledgePurchase(
                        AcknowledgePurchaseParams.newBuilder().setPurchaseToken(p.purchaseToken).build()
                    ) {}
                }.onFailure { err = it.message }
            }
            if (ok) runCatching { Premium.refresh(ctx) }
            done(ok, if (ok) null else err)
        }.start()
    }

    /** Au démarrage : renvoie les abonnements en cours au serveur (renouvellements, réinstallation). */
    fun sync(ctx: Context) {
        if (Cloud.ownerUid(ctx) == null) return
        ready(ctx) { c ->
            c ?: return@ready
            c.queryPurchasesAsync(QueryPurchasesParams.newBuilder().setProductType(BillingClient.ProductType.SUBS).build()) { r, list ->
                if (r.responseCode == BillingClient.BillingResponseCode.OK && list.isNotEmpty()) handle(list) { _, _ -> }
            }
        }
    }
}
