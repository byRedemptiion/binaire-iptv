package com.binaire.iptv

import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.View
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/** Base commune : thème, horloge, retour au démarrage si les données ne sont pas chargées. */
abstract class BaseActivity : AppCompatActivity() {

    protected lateinit var prefs: Prefs
    protected lateinit var watch: WatchStore
    protected var accent: Int = 0
    private var themeStamp = ""

    /** false pour les écrans qui n'ont pas besoin des listes chargées (démarrage, connexion). */
    protected open val needsData = true

    private val handler = Handler(Looper.getMainLooper())
    private var clockView: TextView? = null
    private val clockFmt = SimpleDateFormat("HH:mm", Locale.FRANCE)
    private val tick = object : Runnable {
        override fun run() {
            clockView?.text = clockFmt.format(Date())
            handler.postDelayed(this, 15_000)
        }
    }

    protected val client: XtreamClient get() = Session.client!!

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        prefs = Prefs(this)
        watch = WatchStore(this)
        accent = BTheme.accent(this)
        themeStamp = BTheme.stamp(this)
    }

    /** À appeler en tête d'onCreate : renvoie true si l'écran a été fermé. */
    protected fun redirectIfNotReady(): Boolean {
        if (needsData && !Session.demo && (!Session.ready || Session.client == null)) {
            startActivity(
                Intent(this, SplashActivity::class.java)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
            )
            finish()
            return true
        }
        return false
    }

    protected fun applyBackground(root: View) {
        root.background = BTheme.background(this)
    }

    // ---------- Recherche vocale (micro à côté du champ de recherche) ----------
    private var voiceTarget: android.widget.EditText? = null
    private val voiceLauncher = registerForActivityResult(androidx.activity.result.contract.ActivityResultContracts.StartActivityForResult()) { r ->
        val text = r.data?.getStringArrayListExtra(android.speech.RecognizerIntent.EXTRA_RESULTS)?.firstOrNull()
        if (!text.isNullOrBlank()) voiceTarget?.let { it.setText(text); it.setSelection(text.length) }
    }

    protected fun enableVoiceSearch(search: android.widget.EditText) {
        val mic = findViewById<View>(R.id.headerMic) ?: return
        val intent = android.content.Intent(android.speech.RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
            .putExtra(android.speech.RecognizerIntent.EXTRA_LANGUAGE_MODEL, android.speech.RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            .putExtra(android.speech.RecognizerIntent.EXTRA_PROMPT, getString(R.string.voice_search_prompt))
        if (intent.resolveActivity(packageManager) == null) return // pas de reconnaissance vocale sur cet appareil
        voiceTarget = search
        mic.visibility = View.VISIBLE
        mic.background = BTheme.selector(this, 19f, 0x00000000, BTheme.soft(accent), BTheme.WHITE, null, 2f)
        mic.setOnClickListener { runCatching { voiceLauncher.launch(intent) } }
    }

    /** En-tête commun (logo, titre de rubrique, heure) inclus via layout/header.xml. */
    protected fun setupHeader(title: String?, showBack: Boolean = true) {
        val back: TextView? = findViewById(R.id.headerBack)
        back?.let {
            it.visibility = if (showBack) View.VISIBLE else View.GONE
            it.background = BTheme.selector(this, 17f, BTheme.PANEL, accent, BTheme.WHITE, null, 2f)
            val size = dp(16f)
            it.compoundDrawablesRelative[0]?.setBounds(0, 0, size, size)
            it.setCompoundDrawablesRelative(it.compoundDrawablesRelative[0], null, null, null)
            it.setOnClickListener { finish() }
        }
        val titleView: TextView? = findViewById(R.id.headerTitle)
        titleView?.let {
            it.text = title.orEmpty()
            it.visibility = if (title.isNullOrEmpty()) View.GONE else View.VISIBLE
        }
        val divider: View? = findViewById(R.id.headerDivider)
        divider?.visibility = if (title.isNullOrEmpty()) View.GONE else View.VISIBLE
        // Formule du compte à droite du logo, sur toutes les pages (simple badge, non focalisable).
        (findViewById<TextView>(R.id.headerPremium))?.let { chip ->
            val st = Premium.cached(this)
            if (st.kind == "none") chip.visibility = View.GONE
            else styleFormulaChip(chip, st, clickable = false)
        }
        clockView = findViewById(R.id.clock)
        clockView?.visibility = if (prefs.showClock) View.VISIBLE else View.GONE
    }

    /** Fonction Premium : true si Premium, sinon explique et propose de s'abonner. */
    protected fun premiumGate(feature: String, extra: String? = null): Boolean {
        if (Premium.has(this)) return true
        val b = androidx.appcompat.app.AlertDialog.Builder(this)
            .setTitle(R.string.gate_title)
            .setMessage(getString(R.string.gate_msg, feature) + (extra?.let { "\n\n$it" } ?: ""))
            .setNegativeButton(R.string.common_close, null)
        if (StoreBilling.AVAILABLE) b.setPositiveButton(R.string.billing_subscribe) { _, _ -> choosePlayOffer() }
        else b.setPositiveButton(R.string.premium_open_site) { _, _ ->
            runCatching { startActivity(Intent(Intent.ACTION_VIEW, android.net.Uri.parse(Cloud.ACCOUNT_URL))) }
        }
        b.show()
        return false
    }

    /** Version Play Store : choix mensuel / annuel puis fenêtre de paiement Google Play. */
    protected fun choosePlayOffer(after: () -> Unit = {}) {
        StoreBilling.offers(this) { offers ->
            if (isFinishing) return@offers
            if (offers.isEmpty()) { toast(getString(R.string.billing_unavailable)); return@offers }
            androidx.appcompat.app.AlertDialog.Builder(this)
                .setTitle(R.string.billing_choose)
                .setItems(offers.map { it.label }.toTypedArray()) { _, w ->
                    StoreBilling.subscribe(this, offers[w]) { ok, err ->
                        if (ok) { toast(getString(R.string.billing_thanks)); after() }
                        else if (err != null) toast(err)
                    }
                }
                .setNegativeButton(R.string.common_close, null)
                .show()
        }
    }

    /** Texte de la formule : 👑 Fondateur, ⭐ Mensuel, ⭐ Annuel, ⭐ À vie, ⭐ Essai · N j, Gratuit… */
    protected fun formulaLabel(st: Premium.Status): String = when (st.kind) {
        "trial" -> getString(R.string.premium_chip_trial, Premium.daysLeft(st.until))
        "free", "none" -> getString(R.string.premium_chip_free)
        "founder" -> getString(R.string.premium_chip_founder)
        "monthly" -> getString(R.string.premium_chip_monthly)
        "yearly" -> getString(R.string.premium_chip_yearly)
        "lifetime" -> getString(R.string.premium_chip_lifetime)
        else -> getString(R.string.premium_chip_premium)
    }

    protected fun styleFormulaChip(chip: TextView, st: Premium.Status, clickable: Boolean) {
        chip.text = formulaLabel(st)
        chip.setTextColor(if (st.active) 0xFFE8B931.toInt() else BTheme.WHITE)
        chip.background = BTheme.selector(this, 18f, BTheme.PANEL, accent, BTheme.WHITE, null, 2f)
        chip.isFocusable = clickable
        chip.isClickable = clickable
        chip.visibility = View.VISIBLE
    }

    /** Plein écran : pas de barres système (téléphones), comme sur une TV. */
    private fun hideSystemBars() {
        WindowCompat.setDecorFitsSystemWindows(window, false)
        WindowInsetsControllerCompat(window, window.decorView).let {
            it.hide(WindowInsetsCompat.Type.systemBars())
            it.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) hideSystemBars()
    }

    override fun onResume() {
        super.onResume()
        hideSystemBars()
        if (BTheme.stamp(this) != themeStamp) {
            recreate()
            return
        }
        handler.removeCallbacks(tick)
        if (clockView != null) handler.post(tick)
    }

    override fun onPause() {
        super.onPause()
        handler.removeCallbacks(tick)
        Sync.pushLater(this) // envoie favoris, reprises, rangement… au compte Binaire
    }

    /** Reconstruit les listes en affichant une fenêtre avec le pourcentage d'avancement. */
    protected fun rebuildWithProgress(after: () -> Unit = {}) {
        val pad = dp(22f)
        val bar = android.widget.ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 100
            progressTintList = android.content.res.ColorStateList.valueOf(accent)
        }
        val label = TextView(this).apply { text = getString(R.string.splash_organizing, 0); setPadding(0, 0, 0, dp(10f)) }
        val box = android.widget.LinearLayout(this).apply {
            orientation = android.widget.LinearLayout.VERTICAL
            setPadding(pad, pad, pad, pad)
            addView(label)
            addView(bar)
        }
        val dialog = androidx.appcompat.app.AlertDialog.Builder(this).setView(box).setCancelable(false).show()
        lifecycleScope.launch {
            val ok = kotlinx.coroutines.withTimeoutOrNull(90_000) {
                withContext(Dispatchers.Default) {
                    Library.rebuild(Prefs(this@BaseActivity)) { pct ->
                        runOnUiThread {
                            bar.progress = pct
                            label.text = getString(R.string.splash_organizing, pct)
                        }
                    }
                }
                true
            }
            if (ok == null) {
                Library.useRawLists()
                toast(getString(R.string.base_organize_too_long))
            }
            dialog.dismiss()
            after()
        }
    }

    private fun pinField(): android.widget.EditText = android.widget.EditText(this).apply {
        inputType = android.text.InputType.TYPE_CLASS_NUMBER or android.text.InputType.TYPE_NUMBER_VARIATION_PASSWORD
        filters = arrayOf(android.text.InputFilter.LengthFilter(4))
        hint = getString(R.string.pin_4_digits)
        gravity = android.view.Gravity.CENTER
        textSize = 22f
        letterSpacing = 0.4f
    }

    private fun padded(v: View): View = android.widget.FrameLayout(this).apply {
        setPadding(dp(24f), dp(8f), dp(24f), 0)
        addView(v)
    }

    /** Demande un code ; onOk n'est appelé que s'il est correct. */
    protected fun askPin(title: String, expected: String, onOk: () -> Unit) {
        val field = pinField()
        val d = androidx.appcompat.app.AlertDialog.Builder(this)
            .setTitle(title)
            .setView(padded(field))
            .setPositiveButton(getString(R.string.base_validate), null)
            .setNegativeButton(getString(R.string.common_cancel), null)
            .create()
        d.setOnShowListener {
            val check = {
                if (field.text.toString() == expected) {
                    d.dismiss(); onOk()
                } else {
                    field.text.clear(); field.error = getString(R.string.base_wrong_code)
                }
            }
            d.getButton(androidx.appcompat.app.AlertDialog.BUTTON_POSITIVE).setOnClickListener { check() }
            field.setOnEditorActionListener { _, _, _ -> check(); true }
            field.requestFocus()
        }
        d.show()
    }

    /** Choisir un nouveau code (saisi deux fois). */
    protected fun newPin(title: String, onSet: (String) -> Unit) {
        val first = pinField()
        val d = androidx.appcompat.app.AlertDialog.Builder(this)
            .setTitle(title)
            .setMessage(getString(R.string.base_choose_4))
            .setView(padded(first))
            .setPositiveButton(getString(R.string.base_next), null)
            .setNegativeButton(getString(R.string.common_cancel), null)
            .create()
        d.setOnShowListener {
            d.getButton(androidx.appcompat.app.AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                val code = first.text.toString()
                if (code.length != 4) {
                    first.error = getString(R.string.pin_4_digits)
                    return@setOnClickListener
                }
                d.dismiss()
                askPin(getString(R.string.base_confirm_code), code) { onSet(code) }
            }
        }
        d.show()
    }

    protected fun toast(msg: String) = Toast.makeText(this, msg, Toast.LENGTH_SHORT).show()

    protected fun dp(v: Float) = BTheme.dp(this, v)

    /** Écran peu haut (téléphone en paysage) : on simplifie certaines mises en page. */
    protected val isShortScreen: Boolean
        get() = resources.displayMetrics.let { it.heightPixels / it.density < 480f }

    /** Cherche les TV qui partagent sur le réseau, ou adresse saisie à la main. */
    protected fun joinMultiTv() {
        if (!premiumGate(getString(R.string.gate_multitv))) return
        data class Found(val name: String, val host: String, val port: Int)
        val found = mutableListOf<Found>()
        val adapter = android.widget.ArrayAdapter<String>(this, android.R.layout.simple_list_item_1, mutableListOf(getString(R.string.mtv_searching)))
        var finder: MultiTvFinder? = null
        val open = { name: String, host: String, port: Int ->
            finder?.stop()
            startActivity(
                android.content.Intent(this, GuestPlayerActivity::class.java)
                    .putExtra(GuestPlayerActivity.EXTRA_HOST, host)
                    .putExtra(GuestPlayerActivity.EXTRA_PORT, port)
                    .putExtra(GuestPlayerActivity.EXTRA_NAME, name)
            )
        }
        val dialog = androidx.appcompat.app.AlertDialog.Builder(this)
            .setTitle(getString(R.string.mtv_join_title))
            .setAdapter(adapter) { _, w -> found.getOrNull(w)?.let { open(it.name, it.host, it.port) } }
            .setPositiveButton(getString(R.string.mtv_enter_address)) { _, _ ->
                finder?.stop()
                val input = android.widget.EditText(this).apply {
                    hint = getString(R.string.mtv_address_hint)
                    inputType = android.text.InputType.TYPE_CLASS_TEXT
                }
                val pad = dp(22f)
                val box = android.widget.FrameLayout(this).apply { setPadding(pad, dp(8f), pad, 0); addView(input) }
                androidx.appcompat.app.AlertDialog.Builder(this)
                    .setTitle(getString(R.string.mtv_address_title))
                    .setMessage(getString(R.string.mtv_address_msg))
                    .setView(box)
                    .setPositiveButton(getString(R.string.mtv_join)) { _, _ ->
                        val t = input.text.toString().trim()
                        if (t.isNotEmpty()) open(getString(R.string.mtv_main_tv), t.substringBefore(':'), t.substringAfter(':', "").toIntOrNull() ?: MultiTv.DEFAULT_PORT)
                    }
                    .setNegativeButton(getString(R.string.common_cancel), null)
                    .show()
            }
            .setNegativeButton(getString(R.string.common_close)) { _, _ -> finder?.stop() }
            .setOnCancelListener { finder?.stop() }
            .show()
        finder = MultiTvFinder(this) { name, host, port ->
            if (found.any { it.host == host && it.port == port }) return@MultiTvFinder
            if (found.isEmpty()) adapter.clear()
            found.add(Found(name, host, port))
            adapter.add("📺  $name")
            adapter.notifyDataSetChanged()
        }.also { it.start() }
        window.decorView.postDelayed({
            if (dialog.isShowing && found.isEmpty()) {
                adapter.clear()
                adapter.add(getString(R.string.mtv_none_found))
                adapter.notifyDataSetChanged()
            }
        }, 8000)
    }

}
