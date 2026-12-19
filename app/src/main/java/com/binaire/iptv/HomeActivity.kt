package com.binaire.iptv

import android.content.Intent
import android.content.res.ColorStateList
import android.os.Bundle
import android.view.View
import android.widget.ImageView
import android.widget.TextView
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/** Accueil : les 4 grandes tuiles TV / FILMS / SÉRIES / RÉGLAGES. */
class HomeActivity : BaseActivity() {

    // Retour sur l'accueil : il faut appuyer deux fois pour quitter (évite les sorties par erreur).
    private var lastBack = 0L

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        onBackPressedDispatcher.addCallback(this, object : androidx.activity.OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                val now = System.currentTimeMillis()
                if (now - lastBack < 2500) { finish(); return }
                lastBack = now
                toast(getString(R.string.home_back_again))
            }
        })
        if (redirectIfNotReady()) return
        setContentView(R.layout.activity_home)
        applyBackground(findViewById(R.id.root))
        setupHeader(null, showBack = false)
        findViewById<ImageView>(R.id.headerLogo).layoutParams.height = dp(46f)

        if (!prefs.filtersConfigured) findViewById<View>(R.id.root).post { askFilters() }

        val nLive = Session.items(Kind.LIVE).size
        val nMovies = Session.items(Kind.MOVIE).size
        val nSeries = Session.items(Kind.SERIES).size
        setupTile(R.id.tileTv, R.drawable.ic_tile_tv, getString(R.string.home_tv), getString(R.string.home_tv_sub, nLive)) {
            startActivity(Intent(this, LiveActivity::class.java))
        }
        setupTile(R.id.tileFilms, R.drawable.ic_tile_film, getString(R.string.home_films), getString(R.string.home_films_sub, nMovies)) {
            startActivity(Intent(this, VodActivity::class.java).putExtra(VodActivity.EXTRA_KIND, Kind.MOVIE.name))
        }
        setupTile(R.id.tileSeries, R.drawable.ic_tile_series, getString(R.string.home_series), getString(R.string.home_series_sub, nSeries)) {
            startActivity(Intent(this, VodActivity::class.java).putExtra(VodActivity.EXTRA_KIND, Kind.SERIES.name))
        }
        setupTile(R.id.tileSettings, R.drawable.ic_tile_settings, getString(R.string.home_settings), getString(R.string.home_settings_sub)) {
            val parental = Profiles.parentalPin(this)
            val open = { startActivity(Intent(this, SettingsActivity::class.java)) }
            if (Profiles.current(this).kid && parental != null) askPin(getString(R.string.profiles_parental_code), parental, open) else open()
        }
        setupProfileChip()
        setupMultiTvChip()

        val acc = Session.account
        val tvAccount: TextView = findViewById(R.id.tvAccount)
        tvAccount.text = when {
            Session.demo -> getString(R.string.home_demo_banner)
            acc == null -> ""
            acc.expDate != null && acc.expDate > 0 ->
                getString(
                    R.string.home_sub_expires, statusFr(acc.status),
                    SimpleDateFormat("dd/MM/yyyy", Locale.FRANCE).format(Date(acc.expDate * 1000))
                )
            else -> getString(R.string.home_sub_status, statusFr(acc.status))
        }

        findViewById<View>(R.id.tileTv).requestFocus()
    }

    /** Taille des tuiles adaptée à l'écran (TV, tablette ou téléphone). */
    private val tileSize: Pair<Int, Int> by lazy {
        val dm = resources.displayMetrics
        val wDp = dm.widthPixels / dm.density
        val hDp = dm.heightPixels / dm.density
        val w = ((wDp - 96f - 4 * 20f) / 4f).coerceIn(110f, 180f)
        val h = (w * 1.33f).coerceAtMost((hDp - 170f).coerceAtLeast(140f))
        dp(w) to dp(h)
    }

    /** Bouton Multi-TV en haut : rejoindre une TV de la maison qui partage. */
    private fun setupMultiTvChip() {
        val chip: TextView = findViewById(R.id.headerMultiTv)
        val size = dp(18f)
        chip.compoundDrawablesRelative[0]?.setBounds(0, 0, size, size)
        chip.setCompoundDrawablesRelative(chip.compoundDrawablesRelative[0], null, null, null)
        chip.background = BTheme.selector(this, 18f, BTheme.PANEL, accent, BTheme.WHITE, null, 2f)
        chip.visibility = View.VISIBLE
        chip.setOnClickListener { joinMultiTv() }
    }

    /** Pastille du profil en haut à droite : ouvre « Qui regarde ? ». */
    /** Pastille de formule en haut : Gratuit, Essai (jours restants) ou Premium. */
    private fun setupPremiumChip(st: Premium.Status) {
        val chip: TextView = findViewById(R.id.headerPremium)
        styleFormulaChip(chip, st, clickable = true)
        chip.setOnClickListener { showPremiumInfo(st) }
    }

    private fun showPremiumInfo(st: Premium.Status) {
        val fmt = java.text.DateFormat.getDateInstance(java.text.DateFormat.LONG)
        val title = when (st.kind) {
            "monthly" -> getString(R.string.premium_title_monthly)
            "yearly" -> getString(R.string.premium_title_yearly)
            "founder" -> getString(R.string.premium_title_founder)
            "lifetime" -> getString(R.string.premium_title_lifetime)
            "gift" -> getString(R.string.premium_title_gift)
            "trial" -> getString(R.string.premium_title_trial)
            else -> getString(R.string.premium_title_free)
        }
        val status = when {
            st.kind == "trial" && st.until != null -> getString(R.string.premium_until, fmt.format(Date(st.until)))
            (st.kind == "monthly" || st.kind == "yearly") && st.until != null -> getString(R.string.premium_renews, fmt.format(Date(st.until)))
            st.kind == "none" -> getString(R.string.premium_need_account)
            st.kind == "free" -> getString(R.string.premium_trial_over)
            else -> getString(R.string.premium_thanks)
        }
        val body = buildString {
            append(status).append("\n\n")
            append(getString(R.string.premium_benefits))
            if (!st.active || st.kind == "trial") {
                append("\n\n")
                append(
                    if (st.kind == "none") ""
                    else if (BuildConfig.FLAVOR == "play") getString(R.string.premium_how_play)
                    else getString(R.string.premium_how_site, Cloud.WEB_URL)
                )
            }
        }.trim()
        val b = androidx.appcompat.app.AlertDialog.Builder(this).setTitle(title).setMessage(body)
            .setPositiveButton(android.R.string.ok, null)
        if (st.kind == "none") b.setNeutralButton(R.string.premium_connect) { _, _ -> startActivity(Intent(this, ActivateActivity::class.java)) }
        else if (StoreBilling.AVAILABLE && (!st.active || st.kind == "trial")) {
            b.setNeutralButton(R.string.billing_subscribe) { _, _ -> choosePlayOffer() }
        } else if (!st.active || st.kind == "trial") {
            if (BuildConfig.FLAVOR != "play") b.setNeutralButton(R.string.premium_open_site) { _, _ ->
                runCatching { startActivity(Intent(Intent.ACTION_VIEW, android.net.Uri.parse(Cloud.WEB_URL))) }
            }
        }
        b.show()
    }

    /** Version Play Store : choix mensuel / annuel puis fenêtre de paiement Google Play. */
    private fun choosePlayOffer() {
        StoreBilling.offers(this) { offers ->
            if (isFinishing) return@offers
            if (offers.isEmpty()) { toast(getString(R.string.billing_unavailable)); return@offers }
            androidx.appcompat.app.AlertDialog.Builder(this)
                .setTitle(R.string.billing_choose)
                .setItems(offers.map { it.label }.toTypedArray()) { _, w ->
                    StoreBilling.subscribe(this, offers[w]) { ok, err ->
                        if (ok) {
                            toast(getString(R.string.billing_thanks))
                            setupPremiumChip(Premium.cached(this))
                        } else if (err != null) toast(err)
                    }
                }
                .setNegativeButton(R.string.common_close, null)
                .show()
        }
    }

    private fun setupProfileChip() {
        val chip: TextView = findViewById(R.id.headerProfile)
        val p = Profiles.current(this)
        // Pastille = avatar du profil s'il en a un, sinon rond de couleur + initiale (via ProfileBadge).
        val size = dp(26f)
        val badge = android.graphics.drawable.BitmapDrawable(resources, ProfileBadge.bitmap(this, p, size)).apply {
            setBounds(0, 0, size, size)
        }
        chip.setCompoundDrawablesRelative(badge, null, null, null)
        chip.compoundDrawablePadding = dp(8f)
        chip.text = p.name
        chip.background = BTheme.selector(this, 18f, BTheme.PANEL, accent, BTheme.WHITE, null, 2f)
        chip.visibility = View.VISIBLE
        chip.setOnClickListener { startActivity(Intent(this, ProfilesActivity::class.java)) }
    }

    private fun setupTile(id: Int, icon: Int, label: String, sub: String, onClick: () -> Unit) {
        val tile = findViewById<View>(id)
        tile.layoutParams = tile.layoutParams.apply {
            width = tileSize.first
            height = tileSize.second
        }
        if (tileSize.first < dp(150f)) {
            tile.findViewById<TextView>(R.id.tileLabel).textSize = 17f
            tile.findViewById<ImageView>(R.id.tileIcon).layoutParams.let { it.width = dp(42f); it.height = dp(42f) }
        }
        tile.background = BTheme.selector(this, 20f, BTheme.PANEL, accent, BTheme.WHITE, null, 3f)
        tile.findViewById<ImageView>(R.id.tileIcon).apply {
            setImageResource(icon)
            imageTintList = ColorStateList.valueOf(BTheme.WHITE)
        }
        tile.findViewById<TextView>(R.id.tileLabel).text = label
        tile.findViewById<TextView>(R.id.tileSub).text = sub
        tile.setOnClickListener { onClick() }
        BTheme.zoomOnFocus(tile, 1.08f)
    }

    /** Les nombres changent quand on choisit des pays ou qu'on masque des catégories. */
    private fun refreshCounts() {
        findViewById<View>(R.id.tileTv)?.findViewById<TextView>(R.id.tileSub)?.text = "${Session.items(Kind.LIVE).size} chaînes en direct"
        findViewById<View>(R.id.tileFilms)?.findViewById<TextView>(R.id.tileSub)?.text = "${Session.items(Kind.MOVIE).size} films"
        findViewById<View>(R.id.tileSeries)?.findViewById<TextView>(R.id.tileSub)?.text = "${Session.items(Kind.SERIES).size} séries"
    }

    /**
     * Premier passage sur ce profil : rien n'est filtré d'office, on demande comment afficher les listes
     * (toutes les versions ou doublons regroupés, qualité préférée, catégories adultes).
     */
    private fun askFilters() {
        if (isFinishing) return
        val finish = { merge: Boolean, quality: String, hideAdult: Boolean ->
            prefs.mergeDuplicates = merge
            prefs.preferredQuality = quality
            prefs.hideAdult = hideAdult
            prefs.filtersConfigured = true
            rebuildWithProgress { recreate() }
        }
        val askAdult = { merge: Boolean, quality: String ->
            if (Profiles.current(this)?.kid == true) finish(merge, quality, true)
            else androidx.appcompat.app.AlertDialog.Builder(this)
                .setTitle(R.string.filters_adult_title)
                .setItems(arrayOf(getString(R.string.filters_adult_hide), getString(R.string.filters_adult_show))) { _, w -> finish(merge, quality, w == 0) }
                .setCancelable(false).show()
        }
        androidx.appcompat.app.AlertDialog.Builder(this)
            .setTitle(R.string.filters_title)
            .setItems(arrayOf(getString(R.string.filters_all), getString(R.string.filters_merge))) { _, which ->
                if (which == 0) askAdult(false, "auto")
                else androidx.appcompat.app.AlertDialog.Builder(this)
                    .setTitle(R.string.filters_quality_title)
                    .setItems(Library.qualityChoices.map { it.second }.toTypedArray()) { _, q -> askAdult(true, Library.qualityChoices[q].first) }
                    .setCancelable(false).show()
            }
            .setCancelable(false).show()
    }

    override fun onResume() {
        super.onResume()
        if (isFinishing) return
        refreshCounts()
        setupProfileChip() // avatar/profil peut avoir changé (retour de « Qui regarde ? »)
        setupPremiumChip(Premium.cached(this))
        lifecycleScope.launch {
            val st = withContext(kotlinx.coroutines.Dispatchers.IO) { Premium.refresh(this@HomeActivity) }
            if (!isFinishing) setupPremiumChip(st)
        }
        Cloud.heartbeat(this) // dernière activité (admin), max 1×/heure
        if (!Session.updateChecked && Updater.enabled) {
            Session.updateChecked = true
            lifecycleScope.launch {
                val release = runCatching { Updater.check() }.getOrNull()
                if (release != null && !isFinishing) Updater.offer(this@HomeActivity, lifecycleScope, release)
            }
        }
    }
}
