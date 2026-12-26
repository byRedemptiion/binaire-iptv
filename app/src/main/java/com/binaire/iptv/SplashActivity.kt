package com.binaire.iptv

import android.content.Intent
import android.content.res.ColorStateList
import android.os.Bundle
import android.view.View
import android.widget.Button
import android.widget.ProgressBar
import android.widget.TextView
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.util.concurrent.atomic.AtomicInteger

/** Écran de démarrage : connexion à l'abonnement et chargement des chaînes, films et séries. */
class SplashActivity : BaseActivity() {

    override val needsData = false

    private lateinit var progress: ProgressBar
    private lateinit var status: TextView
    private lateinit var errorButtons: View

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Pas d'abonnement et pas de compte : on propose le compte Binaire (QR code).
        if (!prefs.hasLogin() && !Cloud.isLinked(this)) {
            startActivity(Intent(this, ActivateActivity::class.java))
            finish()
            return
        }
        setContentView(R.layout.activity_splash)
        // Notifications de nouveaux épisodes : planifie la vérification + demande l'autorisation (Android 13+).
        SeriesNotifier.schedule(this)
        if (android.os.Build.VERSION.SDK_INT >= 33 && SeriesNotifier.enabled(this) &&
            checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED
        ) {
            runCatching { requestPermissions(arrayOf(android.Manifest.permission.POST_NOTIFICATIONS), 7) }
        }
        progress = findViewById(R.id.progress)
        status = findViewById(R.id.status)
        errorButtons = findViewById(R.id.errorButtons)
        progress.progressTintList = ColorStateList.valueOf(accent)

        val btnRetry: Button = findViewById(R.id.btnRetry)
        val btnChange: Button = findViewById(R.id.btnChange)
        for (b in listOf(btnRetry, btnChange)) {
            b.background = BTheme.selector(this, 20f, BTheme.WHITE18, accent)
        }
        btnRetry.setOnClickListener { load() }
        btnChange.setOnClickListener { openLogin(null) }

        load()
    }

    private fun load() {
        errorButtons.visibility = View.GONE
        progress.progress = 0
        status.text = getString(R.string.splash_connecting)
        lifecycleScope.launch {
            val started = System.currentTimeMillis()
            // Formule Binaire (pastille Premium) lue en parallèle du chargement, sans jamais le ralentir :
            // au pire on attend 1 s à la fin, sinon l'accueil met la pastille à jour dès que la réponse arrive.
            val premium = async(Dispatchers.IO) { runCatching { Premium.refresh(this@SplashActivity) } }
            suspend fun awaitPremium() { withTimeoutOrNull(1_000) { premium.await() } }
            val t = StartTimer()
            // Compte Binaire synchronisé EN MÊME TEMPS que le chargement IPTV (avant, il passait d'abord : +1 à 5 s).
            val loginBefore = Triple(prefs.server, prefs.user, prefs.pass)
            val sync = if (Cloud.isLinked(this@SplashActivity)) async(Dispatchers.IO) {
                kotlinx.coroutines.withTimeoutOrNull(12_000) { syncAccount() }.also { t.mark("sync") }
            } else null
            suspend fun awaitSync(): Boolean {
                val ok = sync?.await()
                if (ok == false) toast(getString(R.string.splash_device_removed))
                return Triple(prefs.server, prefs.user, prefs.pass) != loginBefore
            }
            // Aucun abonnement encore sur l'appareil : il faut celui du compte avant de continuer.
            if (!prefs.hasLogin() && sync != null) { status.text = getString(R.string.splash_sync); awaitSync() }
            if (!prefs.hasLogin()) {
                startActivity(Intent(this@SplashActivity, ActivateActivity::class.java))
                finish()
                return@launch
            }
            status.text = getString(R.string.splash_connecting)
            val c = Session.client ?: XtreamClient.create(prefs.server!!, prefs.user!!, prefs.pass!!).also { Session.client = it }

            try {
                Session.account = withContext(Dispatchers.IO) { c.login() }
                t.mark("connexion")
            } catch (e: CancellationException) {
                throw e
            } catch (e: XtreamException) {
                if (e.message?.contains("Identifiants refusés") == true) {
                    openLogin(getString(R.string.splash_bad_credentials))
                    return@launch
                }
                showError(e.message ?: getString(R.string.splash_connect_failed))
                return@launch
            } catch (e: Exception) {
                showError(getString(R.string.splash_connect_failed_detail, e.message ?: ""))
                return@launch
            }

            progress.progress = 10
            val names = mapOf(Kind.LIVE to getString(R.string.word_channels), Kind.MOVIE to getString(R.string.word_movies), Kind.SERIES to getString(R.string.word_series))
            val finished = mutableSetOf<Kind>()
            fun loadingText() = getString(R.string.splash_loading_prefix) + Kind.values().joinToString("  ·  ") { k ->
                names.getValue(k) + if (k in finished) " ✓" else "…"
            }
            status.text = loadingText()
            val done = AtomicInteger(0)
            val failures = mutableListOf<String>()
            // Xtream : les 3 listes en parallèle (le téléchargement est l'étape la plus longue).
            // Portails MAG : une après l'autre (certains refusent les requêtes simultanées).
            suspend fun loadKind(kind: Kind) {
                try {
                    withContext(Dispatchers.IO) {
                        Session.rawCategories[kind] = c.categories(kind)
                        Session.rawStreams[kind] = c.streams(kind)
                    }
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    Session.rawCategories[kind] = emptyList()
                    Session.rawStreams[kind] = emptyList()
                    synchronized(failures) { failures.add(names.getValue(kind)) }
                }
                finished.add(kind)
                progress.progress = 10 + 20 * done.incrementAndGet()
                status.text = loadingText()
            }
            if (c is XtreamClient) Kind.values().map { k -> async { loadKind(k) } }.forEach { it.await() }
            else for (kind in Kind.values()) loadKind(kind)
            t.mark("listes")
            // Abonnement changé depuis le compte (rare) : on recharge avec le bon.
            if (awaitSync()) { Session.client = null; load(); return@launch }

            if (failures.size == 3) {
                showError(getString(R.string.splash_load_failed_all))
                return@launch
            }
            if (failures.isNotEmpty()) toast(getString(R.string.splash_load_incomplete, failures.joinToString(", ")))

            awaitPremium() // formule à jour avant de décider des profils
            if (!Premium.has(this@SplashActivity)) {
                // Gratuit : 1 profil, le principal (les autres restent enregistrés pour plus tard).
                val main = Profiles.all(this@SplashActivity).first()
                if (Profiles.currentId(this@SplashActivity) != main.id) {
                    Profiles.setCurrent(this@SplashActivity, main.id)
                    prefs = Prefs(this@SplashActivity)
                }
            }
            if (Premium.has(this@SplashActivity) && Profiles.all(this@SplashActivity).size > 1 && Profiles.askOnStart(this@SplashActivity)) {
                awaitPremium()
                prefs.lastStartup = t.summary()
                Session.ready = true
                startActivity(Intent(this@SplashActivity, ProfilesActivity::class.java).putExtra(ProfilesActivity.EXTRA_START, true))
                finish()
                return@launch
            }
            status.text = getString(R.string.splash_organizing, 0)
            val finishedInTime = withTimeoutOrNull(60_000) {
                withContext(Dispatchers.Default) {
                    Library.rebuild(prefs) { pct ->
                        runOnUiThread {
                            progress.progress = 70 + pct * 30 / 100
                            status.text = getString(R.string.splash_organizing, pct)
                        }
                    }
                }
                true
            }
            t.mark("rangement")
            if (finishedInTime == null) {
                Library.useRawLists()
                android.widget.Toast.makeText(
                    this@SplashActivity,
                    getString(R.string.splash_organize_slow),
                    android.widget.Toast.LENGTH_LONG
                ).show()
            }
            Session.ready = true
            // Laisse le temps d'apercevoir l'écran de démarrage.
            val elapsed = System.currentTimeMillis() - started
            if (elapsed < 1200) delay(1200 - elapsed)
            awaitPremium()
            prefs.lastStartup = t.summary()
            val needCountries = !prefs.countriesConfigured &&
                Session.countries.count { it.code != Library.UNKNOWN } >= 2
            startActivity(
                if (needCountries) Intent(this@SplashActivity, CountriesActivity::class.java).putExtra(CountriesActivity.EXTRA_FIRST, true)
                else Intent(this@SplashActivity, HomeActivity::class.java)
            )
            finish()
        }
    }

    private fun showError(msg: String) {
        status.text = msg
        errorButtons.visibility = View.VISIBLE
        findViewById<View>(R.id.btnRetry).requestFocus()
    }

    /**
     * Compte Binaire : vérifie l'autorisation, récupère les profils et l'abonnement à jour.
     * Renvoie false si l'appareil a été retiré du compte. Hors ligne, on continue avec l'existant.
     */
    private fun syncAccount(): Boolean {
        if (!Cloud.stillAuthorized(this)) {
            Cloud.setOwner(this, null, null)
            return false
        }
        runCatching { Sync.pull(this) }
        runCatching {
            val subs = Cloud.subs(this)
            if (subs.isEmpty()) {
                // Abonnement saisi dans l'appli avant d'être lié au compte : on le range sur le compte.
                if (prefs.hasLogin()) runCatching { Cloud.registerSub(this, prefs.server!!, prefs.user!!, prefs.pass!!) }
                return true
            }
            val chosen = subs.firstOrNull { it.id == Cloud.subId(this) } ?: if (!prefs.hasLogin()) subs.first() else null
            if (chosen != null) {
                val server = XtreamClient.normalize(chosen.server)
                // Abonnement modifié depuis le téléphone : on prend la nouvelle version.
                if (server != prefs.server || chosen.user != prefs.user || chosen.pass != prefs.pass) {
                    prefs.saveLogin(server, chosen.user, chosen.pass)
                    Session.client = null
                }
                Cloud.setSubId(this, chosen.id)
            }
        }
        return true
    }

    private fun openLogin(error: String?) {
        startActivity(Intent(this, LoginActivity::class.java).putExtra(LoginActivity.EXTRA_ERROR, error))
        finish()
    }
}

/** Durée de chaque étape du démarrage (Réglages › À propos), pour savoir ce qui est lent chez un utilisateur. */
private class StartTimer {
    private val t0 = System.currentTimeMillis()
    private val marks = java.util.Collections.synchronizedList(mutableListOf<Pair<String, Long>>())
    private var last = t0
    @Synchronized fun mark(step: String) {
        val now = System.currentTimeMillis()
        marks.add(step to (if (step == "sync") now - t0 else now - last))
        if (step != "sync") last = now
    }
    fun summary(): String {
        val total = System.currentTimeMillis() - t0
        return (marks.map { "${it.first} ${"%.1f".format(it.second / 1000.0)} s" } + "total ${"%.1f".format(total / 1000.0)} s").joinToString(" · ")
    }
}
