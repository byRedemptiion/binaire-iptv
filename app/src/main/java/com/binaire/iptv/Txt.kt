package com.binaire.iptv

import android.content.res.Configuration
import android.content.res.Resources
import androidx.annotation.StringRes
import androidx.appcompat.app.AppCompatDelegate
import java.util.Locale

/**
 * Textes traduits utilisables hors des écrans (messages d'erreur des abonnements, du compte…),
 * dans la langue choisie dans l'appli (Réglages › Langue) ou, à défaut, celle de l'appareil.
 */
object Txt {
    @Volatile private var cache: Pair<String, Resources>? = null

    private fun resources(): Resources? {
        val app = BinaireApp.instance ?: return null
        val tags = runCatching { AppCompatDelegate.getApplicationLocales().toLanguageTags() }.getOrDefault("")
        cache?.let { if (it.first == tags) return it.second }
        val res = if (tags.isEmpty()) app.resources else {
            val cfg = Configuration(app.resources.configuration)
            cfg.setLocale(Locale.forLanguageTag(tags.substringBefore(',')))
            app.createConfigurationContext(cfg).resources
        }
        cache = tags to res
        return res
    }

    /** Langue des textes affichés (pour les noms de pays, de langues…). */
    fun locale(): Locale {
        val r = resources() ?: return Locale.getDefault()
        return androidx.core.os.ConfigurationCompat.getLocales(r.configuration)[0] ?: Locale.getDefault()
    }

    /** Date courte dans la langue de l'appli (27/12/2026, 12/27/26, 27.12.26…). */
    fun date(epochMs: Long): String =
        java.text.DateFormat.getDateInstance(java.text.DateFormat.SHORT, locale()).format(java.util.Date(epochMs))

    /** Texte traduit ; en tests (pas d'appli démarrée), renvoie un repère neutre. */
    fun get(@StringRes id: Int, vararg args: Any): String {
        val r = resources() ?: return "#$id"
        return if (args.isEmpty()) r.getString(id) else r.getString(id, *args)
    }
}
