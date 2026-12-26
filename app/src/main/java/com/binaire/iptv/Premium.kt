package com.binaire.iptv

import android.content.Context

/**
 * Formule Binaire du compte : Gratuit, essai Premium de 7 jours, Premium mensuel/annuel/à vie/offert.
 * La fiche users/{uid} (plan, planUntil, trialUntil) fait foi ; on garde une copie locale pour
 * l'afficher tout de suite au démarrage, même hors ligne.
 */
object Premium {
    const val TRIAL_DAYS = 7
    private const val DAY = 86_400_000L

    data class Status(val kind: String, val until: Long? = null) {
        /** Premium actif (essai compris). */
        val active: Boolean get() = kind != "free" && kind != "none"
    }

    private fun sp(ctx: Context) = ctx.getSharedPreferences("premium", Context.MODE_PRIVATE)

    /** Dernier état connu (sans réseau). "none" = appareil sans compte Binaire. */
    fun cached(ctx: Context): Status {
        if (Cloud.ownerUid(ctx) == null) return Status("none")
        val p = sp(ctx)
        return compute(p.getString("plan", null), p.getLong("planUntil", 0), p.getLong("trialUntil", 0))
    }

    /**
     * Lit la formule du compte (réseau, à appeler hors du fil principal). Démarre l'essai
     * Premium la première fois qu'un compte est utilisé (une seule fois par compte).
     */
    fun refresh(ctx: Context): Status {
        val owner = Cloud.ownerUid(ctx) ?: return Status("none")
        return try {
            val token = Cloud.token(ctx)
            val doc = Cloud.getDoc(token, "users/$owner") ?: return cached(ctx)
            val plan = doc["plan"] as? String
            val planUntil = (doc["planUntil"] as? Number)?.toLong() ?: 0L
            var trialUntil = (doc["trialUntil"] as? Number)?.toLong() ?: 0L
            if (trialUntil == 0L && (plan == null || plan == "free")) {
                val until = System.currentTimeMillis() + TRIAL_DAYS * DAY
                runCatching { Cloud.setDoc(token, "users/$owner", mapOf("trialUntil" to until)) }
                    .onSuccess { trialUntil = until }
            }
            sp(ctx).edit().putString("source", doc["planSource"] as? String).putString("plan", plan).putLong("planUntil", planUntil).putLong("trialUntil", trialUntil).apply()
            compute(plan, planUntil, trialUntil)
        } catch (e: Exception) {
            cached(ctx)
        }
    }

    private fun compute(plan: String?, planUntil: Long, trialUntil: Long): Status {
        val now = System.currentTimeMillis()
        return when {
            plan == "founder" -> Status("founder")
            plan == "lifetime" -> Status("lifetime")
            plan == "gift" || plan == "tester" -> Status("gift")
            (plan == "monthly" || plan == "yearly") && (planUntil == 0L || planUntil > now) -> Status(plan, planUntil.takeIf { it > 0 })
            trialUntil > now -> Status("trial", trialUntil)
            else -> Status("free")
        }
    }

    /** Premium actif (essai, abonnement, offert, fondateur…) : profils, synchro, Multi-TV, reprises, renforcé. */
    fun has(ctx: Context): Boolean = cached(ctx).active

    /** D'où vient l'abonnement payant : "play", "stripe", "admin" ou null. */
    fun source(ctx: Context): String? = sp(ctx).getString("source", null)

    /** Jours restants (arrondi au-dessus) avant [until]. */
    fun daysLeft(until: Long?): Int = if (until == null) 0 else (((until - System.currentTimeMillis()) + DAY - 1) / DAY).toInt().coerceAtLeast(0)
}
