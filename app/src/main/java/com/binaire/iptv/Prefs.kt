package com.binaire.iptv

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/**
 * Réglages, stockés uniquement sur l'appareil.
 * L'abonnement est commun à l'appareil ; tout le reste (favoris, rangement, apparence, lecture)
 * appartient au profil en cours.
 */
class Prefs private constructor(context: Context, profileId: String?) {

    constructor(context: Context) : this(context, null)

    companion object {
        fun forProfile(context: Context, id: String) = Prefs(context, id)

        /** Couleur déjà choisie avant l'arrivée des profils (pour le premier profil). */
        fun legacyAccent(context: Context): Int =
            context.applicationContext.getSharedPreferences("binaire", Context.MODE_PRIVATE).getInt("accent", 0)
    }

    private val dev = context.applicationContext.getSharedPreferences("binaire", Context.MODE_PRIVATE)
    private val sp = context.applicationContext.getSharedPreferences(
        Profiles.prefsFile(profileId ?: Profiles.currentId(context)), Context.MODE_PRIVATE
    )
    private val kid: Boolean =
        (profileId?.let { Profiles.get(context, it) } ?: Profiles.current(context))?.kid == true

    /** Efface les réglages de ce profil (suppression d'un profil). */
    fun wipe() {
        sp.edit().clear().apply()
    }

    // --- Abonnement (commun à l'appareil) ---
    val server: String? get() = dev.getString("server", null)
    val user: String? get() = dev.getString("user", null)
    val pass: String? get() = dev.getString("pass", null)
    val lastServer: String get() = dev.getString("last_server", "") ?: ""
    val lastUser: String get() = dev.getString("last_user", "") ?: ""

    fun hasLogin() = !server.isNullOrBlank() && !user.isNullOrBlank() && !pass.isNullOrBlank()

    fun saveLogin(server: String, user: String, pass: String) {
        dev.edit()
            .putString("server", server).putString("user", user).putString("pass", pass)
            .putString("last_server", server).putString("last_user", user)
            .apply()
    }

    fun clearLogin() {
        dev.edit().remove("server").remove("user").remove("pass").apply()
    }

    // --- Favoris (chaînes) ---
    fun favorites(): Set<String> = HashSet(sp.getStringSet("fav", emptySet()) ?: emptySet())

    fun toggleFavorite(id: String): Boolean {
        val set = favorites().toMutableSet()
        val added = if (set.contains(id)) {
            set.remove(id); false
        } else {
            set.add(id); true
        }
        sp.edit().putStringSet("fav", set).apply()
        return added
    }

    // --- Ordre des chaînes choisi à la main (par catégorie, par profil, partagé entre appareils) ---
    fun channelOrder(cat: String): List<String> =
        sp.getString("chorder_$cat", null)?.split('\n')?.filter { it.isNotEmpty() } ?: emptyList()

    fun setChannelOrder(cat: String, ids: List<String>) {
        sp.edit().putString("chorder_$cat", ids.joinToString("\n")).apply()
    }

    /** Films / séries en mosaïque (petites affiches serrées, titre dans l'en-tête). */
    var mosaic: Boolean
        get() = sp.getBoolean("mosaic", false)
        set(v) = sp.edit().putBoolean("mosaic", v).apply()

    /** Tri de la mosaïque : default, added, az, za, year, rating. */
    var mosaicSort: String
        get() = sp.getString("mosaic_sort", "default") ?: "default"
        set(v) = sp.edit().putString("mosaic_sort", v).apply()

    // --- Apparence ---
    var accentIndex: Int
        get() = sp.getInt("accent", 0)
        set(v) = sp.edit().putInt("accent", v).apply()

    var background: String
        get() = sp.getString("background", BTheme.BG_BINAIRE) ?: BTheme.BG_BINAIRE
        set(v) = sp.edit().putString("background", v).apply()

    var showClock: Boolean
        get() = sp.getBoolean("clock", true)
        set(v) = sp.edit().putBoolean("clock", v).apply()

    // --- Lecture ---
    var autoFallback: Boolean
        get() = sp.getBoolean("fallback", true)
        set(v) = sp.edit().putBoolean("fallback", v).apply()

    /** Résumé du dernier démarrage (durée de chaque étape). */
    var lastStartup: String?
        get() = dev.getString("last_startup", null)
        set(v) = dev.edit().putString("last_startup", v).apply()

    /** Chargement renforcé (Premium) : toujours actif sur les films et séries, au lieu d'automatique. */
    var boostAlways: Boolean
        get() = dev.getBoolean("boost_always", false)
        set(v) = dev.edit().putBoolean("boost_always", v).apply()

    var autoNext: Boolean
        get() = sp.getBoolean("auto_next", true)
        set(v) = sp.edit().putBoolean("auto_next", v).apply()

    var largeBuffer: Boolean
        get() = sp.getBoolean("large_buffer", false)
        set(v) = sp.edit().putBoolean("large_buffer", v).apply()

    /** Sous-titres : dernier choix (activés + langue), réappliqué aux films/épisodes suivants. */
    var subsOn: Boolean
        get() = sp.getBoolean("subs_on", false)
        set(v) = sp.edit().putBoolean("subs_on", v).apply()
    var subsLang: String
        get() = sp.getString("subs_lang", "") ?: ""
        set(v) = sp.edit().putString("subs_lang", v).apply()

    // Style des sous-titres (lecteur) : taille, couleur, fond, contour.
    var subSize: String
        get() = sp.getString("sub_size", "normal") ?: "normal"
        set(v) = sp.edit().putString("sub_size", v).apply()
    var subColor: String
        get() = sp.getString("sub_color", "white") ?: "white"
        set(v) = sp.edit().putString("sub_color", v).apply()
    var subBg: String
        get() = sp.getString("sub_bg", "none") ?: "none"
        set(v) = sp.edit().putString("sub_bg", v).apply()
    var subEdge: String
        get() = sp.getString("sub_edge", "outline") ?: "outline"
        set(v) = sp.edit().putString("sub_edge", v).apply()

    /** Format d'image : fit (ajusté), zoom (recadré), fill (étiré), z115 / z133 (zooms). */
    var resizeMode: String
        get() = sp.getString("resize", "fit") ?: "fit"
        set(v) = sp.edit().putString("resize", v).apply()

    var livePreview: Boolean
        get() = sp.getBoolean("live_preview", true)
        set(v) = sp.edit().putBoolean("live_preview", v).apply()

    fun removeFavorites(ids: Collection<String>) {
        val set = favorites().toMutableSet()
        set.removeAll(ids.toSet())
        sp.edit().putStringSet("fav", set).apply()
    }

    // --- Grand ménage des listes ---
    var countriesConfigured: Boolean
        get() = sp.getBoolean("countries_done", false)
        set(v) = sp.edit().putBoolean("countries_done", v).apply()

    /** Pays affichés (codes). Vide = tous. */
    var allowedCountries: Set<String>
        get() = HashSet(sp.getStringSet("countries", emptySet()) ?: emptySet())
        set(v) = sp.edit().putStringSet("countries", v).apply()

    /** Assistant « comment afficher tes listes » déjà passé pour ce profil. */
    var filtersConfigured: Boolean
        get() = sp.getBoolean("filters_done", false)
        set(v) = sp.edit().putBoolean("filters_done", v).apply()

    var cleanNames: Boolean
        get() = sp.getBoolean("clean_names", true)
        set(v) = sp.edit().putBoolean("clean_names", v).apply()

    var mergeDuplicates: Boolean
        get() = sp.getBoolean("merge_dups", true)
        set(v) = sp.edit().putBoolean("merge_dups", v).apply()

    /** Qualité préférée pour les chaînes en plusieurs versions : auto, 4K, FHD, HD, SD. */
    var preferredQuality: String
        get() = sp.getString("pref_quality", "auto") ?: "auto"
        set(v) = sp.edit().putString("pref_quality", v).apply()

    /** Profil Enfant : contenus adultes et catégories horreur / épouvante masqués. */
    val isKid: Boolean get() = kid

    var hideAdult: Boolean
        get() = kid || sp.getBoolean("hide_adult", true)
        set(v) = sp.edit().putBoolean("hide_adult", v).apply()

    /** Catégories masquées à la main, par type (clés stables, voir Library). */
    fun hiddenCats(kind: Kind): Set<String> = HashSet(sp.getStringSet("hidden_" + kind.name, emptySet()) ?: emptySet())

    fun setCatHidden(kind: Kind, key: String, hidden: Boolean) {
        val set = hiddenCats(kind).toMutableSet()
        if (hidden) set.add(key) else set.remove(key)
        sp.edit().putStringSet("hidden_" + kind.name, set).apply()
    }

    /** Noms personnalisés des catégories : clé → nom. */
    fun catRenames(kind: Kind): Map<String, String> {
        val raw = sp.getString("rename_" + kind.name, null) ?: return emptyMap()
        return try {
            val o = JSONObject(raw)
            o.keys().asSequence().associateWith { o.optString(it) }
        } catch (e: Exception) {
            emptyMap()
        }
    }

    fun setCatRename(kind: Kind, key: String, name: String?) {
        val m = catRenames(kind).toMutableMap()
        if (name.isNullOrBlank()) m.remove(key) else m[key] = name.trim()
        sp.edit().putString("rename_" + kind.name, JSONObject(m as Map<*, *>).toString()).apply()
    }

    /** Ordre personnalisé des catégories (clés). */
    fun catOrder(kind: Kind): List<String> {
        val raw = sp.getString("order_" + kind.name, null) ?: return emptyList()
        return try {
            val a = JSONArray(raw)
            (0 until a.length()).map { a.optString(it) }
        } catch (e: Exception) {
            emptyList()
        }
    }

    fun setCatOrder(kind: Kind, keys: List<String>) {
        sp.edit().putString("order_" + kind.name, JSONArray(keys).toString()).apply()
    }

    fun resetOrganize(kind: Kind) {
        sp.edit().remove("hidden_" + kind.name).remove("rename_" + kind.name).remove("order_" + kind.name).apply()
    }
}
