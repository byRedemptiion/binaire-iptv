package com.binaire.iptv

import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.KeyEvent
import android.view.View
import android.widget.TextView
import androidx.annotation.OptIn
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.lifecycleScope
import androidx.appcompat.app.AlertDialog
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.ui.AspectRatioFrameLayout
import java.util.Locale
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.ui.PlayerView
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.io.File

/** Lecteur plein écran : direct (avec zapping), films et épisodes (avec reprise). */
@OptIn(UnstableApi::class)
class PlayerActivity : AppCompatActivity() {

    private lateinit var prefs: Prefs
    private lateinit var watch: WatchStore
    private lateinit var playerView: PlayerView
    private lateinit var overlay: View
    private lateinit var overlayTitle: TextView
    private lateinit var overlaySub: TextView
    private lateinit var btnOptions: TextView
    private lateinit var btnAudio: TextView
    private lateinit var btnSubs: TextView
    private lateinit var btnFormat: TextView
    private lateinit var btnMultiTv: TextView
    private lateinit var topBar: View
    private lateinit var epBar: View
    private lateinit var btnPrevEp: TextView
    private lateinit var btnNextEp: TextView

    /** Épisode précédent / suivant : seulement pour une série (liste d'épisodes), visible avec les contrôles. */
    private fun updateEpBar(controllerVisibility: Int = if (::playerView.isInitialized && playerView.isControllerFullyVisible) View.VISIBLE else View.GONE) {
        if (!::epBar.isInitialized) return
        val isEpisode = current?.watch?.kind == "episode" && playlist.size > 1
        epBar.visibility = if (isEpisode && controllerVisibility == View.VISIBLE) View.VISIBLE else View.GONE
        // Séries : les boutons « Épisode précédent / suivant » remplacent les flèches ⏮ ⏭ du lecteur (pas de doublon).
        playerView.setShowPreviousButton(!isEpisode)
        playerView.setShowNextButton(!isEpisode)
        btnPrevEp.visibility = if (index > 0) View.VISIBLE else View.GONE
        btnNextEp.visibility = if (index < playlist.size - 1) View.VISIBLE else View.GONE
    }
    private lateinit var multiTvBadge: TextView
    private var tracksDecided = false
    private lateinit var btnBack: View
    private val guard by lazy { PlaybackGuard(this) { name -> kicked(name) } }
    private var takeoverRetries = 0

    // Passage 4G/5G <-> Wi-Fi : l'ancienne connexion reste ouverte chez le fournisseur, qui voit
    // alors 2 connexions et refuse la nouvelle (abonnement à 1 écran). On coupe proprement
    // l'ancienne puis on reprend au même endroit, en réessayant le temps que le fournisseur la libère.
    private var netCallback: android.net.ConnectivityManager.NetworkCallback? = null
    private var currentNetwork: android.net.Network? = null
    private var networkSwitchAt = 0L
    private var networkRetries = 0
    private var resumeAfterSwitch: Long? = null

    private var player: ExoPlayer? = null
    private var index = 0
    private var attempt = 0
    private var epgJob: Job? = null

    private val handler = Handler(Looper.getMainLooper())
    private val hideOverlay = Runnable { overlay.visibility = View.GONE }

    private val playlist: List<PlayItem> get() = Session.playlist
    private val current: PlayItem? get() = playlist.getOrNull(index)

    private val listener = object : Player.Listener {
        override fun onIsPlayingChanged(isPlaying: Boolean) { pushState(); refreshPipParams() }

        override fun onTracksChanged(tracks: androidx.media3.common.Tracks) {
            if (!tracksDecided && !tracks.isEmpty) {
                tracksDecided = true
                applyLanguageDefaults(tracks)
            }
            refreshQuick()
        }

        override fun onPositionDiscontinuity(oldPosition: Player.PositionInfo, newPosition: Player.PositionInfo, reason: Int) {
            if (reason == Player.DISCONTINUITY_REASON_SEEK) lastSeekAt = System.currentTimeMillis()
            pushState()
        }

        override fun onPlayerError(error: PlaybackException) {
            val p = player ?: return
            val item = current ?: return
            // On vient de prendre la main sur un autre appareil : le fournisseur met quelques
            // secondes à libérer la connexion, on réessaie.
            val refused = error.errorCode == PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS ||
                error.errorCode == PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED ||
                error.errorCode == PlaybackException.ERROR_CODE_IO_INVALID_HTTP_CONTENT_TYPE
            if (refused && System.currentTimeMillis() - networkSwitchAt < 60_000 && networkRetries < 12) {
                networkRetries++
                showMessage(getString(R.string.player_network_switch), getString(R.string.player_network_retry, networkRetries))
                val at = if (item.isLive) null else resumeAfterSwitch
                handler.postDelayed({ if (player != null) play(index, attempt, at = at, keepClaim = true) }, 4000)
                return
            }
            if (refused && guard.mayBeBusy && System.currentTimeMillis() - guard.claimedAt < 45_000 && takeoverRetries < 12) {
                takeoverRetries++
                showMessage("Un instant…", getString(R.string.player_takeover, takeoverRetries))
                handler.postDelayed({ if (player != null) play(index, attempt, keepClaim = true) }, 3500)
                return
            }
            if (MultiTvHost.running) {
                if (item.isLive && shareErrors++ < 6) handler.postDelayed({ newLiveEpoch() }, 1000)
                else showMessage(getString(R.string.player_play_failed), getString(R.string.player_shared_stopped, error.errorCodeName))
                return
            }
            if (error.errorCode == PlaybackException.ERROR_CODE_BEHIND_LIVE_WINDOW) {
                p.seekToDefaultPosition()
                p.prepare()
                return
            }
            if (attempt + 1 < item.attempts.size) {
                play(index, attempt + 1) // autre format ou autre version de la chaîne
                return
            }
            showMessage(
                getString(R.string.player_play_failed),
                getString(R.string.player_offline, error.errorCodeName)
            )
        }

        override fun onPlaybackStateChanged(playbackState: Int) {
            if (playbackState == Player.STATE_BUFFERING && wasReady) onStall()
            wasReady = playbackState == Player.STATE_READY || (wasReady && playbackState == Player.STATE_BUFFERING)
            if (playbackState == Player.STATE_READY) {
                takeoverRetries = 0
                networkRetries = 0
                resumeAfterSwitch = null
                if (overlay.visibility == View.VISIBLE && networkSwitchAt > 0) overlay.visibility = View.GONE
            }
            if (playbackState != Player.STATE_ENDED) return
            val item = current ?: return
            if (item.isLive) return
            item.watch?.let { m ->
                if (m.kind == "episode") {
                    m.episodeId?.let(watch::markWatched)
                    // Garde l'épisode (marqué fini) pour proposer le suivant.
                    watch.save(m, item.url, 1, 1)
                } else {
                    watch.remove(m.key)
                }
            }
            if (prefs.autoNext && index < playlist.size - 1) {
                when {
                    item.watch?.kind != "episode" -> play(index + 1, 0)
                    // « ✕ » pendant les 10 dernières secondes : on ne lance rien, on sort.
                    nextCardDismissed -> finish()
                    // Épisode suivant aussitôt, sans attente.
                    else -> { hideNextCard(); play(index + 1, 0) }
                }
            } else finish()
        }
    }

    // ---------- « Épisode suivant » pendant le générique de fin ----------
    private lateinit var nextCard: View
    private lateinit var btnNextCard: TextView
    private lateinit var btnNextCardClose: TextView
    private var nextCardDismissed = false
    private val NEXT_WINDOW = 10_000L

    /**
     * 10 dernières secondes d'un épisode : petit bouton discret « Épisode suivant dans X s » en bas à droite.
     * Le compte suit le temps restant réel ; à la fin de l'épisode, le suivant démarre aussitôt (plus d'attente).
     */
    private val endWatcher = object : Runnable {
        override fun run() {
            handler.postDelayed(this, 250)
            val p = player ?: return
            val item = current ?: return
            if (item.isLive || item.watch?.kind != "episode" || !prefs.autoNext || index >= playlist.size - 1) return
            val dur = p.duration
            if (dur <= 0 || dur == androidx.media3.common.C.TIME_UNSET || dur < 60_000L) return
            val left = dur - p.currentPosition
            if (nextCard.visibility == View.VISIBLE) {
                // Retour en arrière : on retire le bouton (il reviendra dans les 10 dernières secondes).
                if (left > NEXT_WINDOW + 2_000) { hideNextCard(); nextCardDismissed = false; return }
                btnNextCard.text = getString(R.string.player_next_in, ((left + 999) / 1000).coerceAtLeast(1).toInt())
                return
            }
            if (!nextCardDismissed && !inPip && left in 1..NEXT_WINDOW) showNextCard(left)
        }
    }

    private fun showNextCard(left: Long) {
        btnNextCard.text = getString(R.string.player_next_in, ((left + 999) / 1000).coerceAtLeast(1).toInt())
        nextCard.visibility = View.VISIBLE
        if (!playerView.isControllerFullyVisible) btnNextCard.requestFocus()
    }

    private fun hideNextCard() {
        if (!::nextCard.isInitialized) return
        nextCard.visibility = View.GONE
    }

    /** Fin d'épisode : « Épisode suivant dans 10 s » avec Lire maintenant / Annuler (comme Netflix). */
    private var countdownDialog: AlertDialog? = null
    private fun nextCountdown() {
        val next = playlist.getOrNull(index + 1) ?: return finish()
        var left = 5
        val d = AlertDialog.Builder(this)
            .setTitle(getString(R.string.player_next_in, left))
            .setMessage(next.title)
            .setPositiveButton(getString(R.string.player_play_now)) { _, _ -> countdownDialog = null; play(index + 1, 0) }
            .setNegativeButton(getString(R.string.player_cancel_next)) { _, _ -> countdownDialog = null; finish() }
            .setCancelable(false)
            .create()
        countdownDialog = d
        d.show()
        d.getButton(AlertDialog.BUTTON_POSITIVE)?.requestFocus()
        val tick = object : Runnable {
            override fun run() {
                if (countdownDialog !== d || !d.isShowing) return
                left--
                if (left <= 0) { countdownDialog = null; d.dismiss(); play(index + 1, 0); return }
                d.setTitle(getString(R.string.player_next_in, left))
                handler.postDelayed(this, 1000)
            }
        }
        handler.postDelayed(tick, 1000)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (playlist.isEmpty() || Session.client == null) {
            finish()
            return
        }
        Cloud.heartbeat(this) // dernière activité (admin), max 1×/heure
        setContentView(R.layout.activity_player)
        prefs = Prefs(this)
        watch = WatchStore(this)
        playerView = findViewById(R.id.playerView)
        overlay = findViewById(R.id.overlay)
        overlayTitle = findViewById(R.id.overlayTitle)
        overlaySub = findViewById(R.id.overlaySub)
        btnOptions = findViewById(R.id.btnOptions)
        btnMultiTv = findViewById(R.id.btnMultiTv)
        topBar = findViewById(R.id.topBar)
        multiTvBadge = findViewById(R.id.multiTvBadge)
        val size = (16 * resources.displayMetrics.density).toInt()
        val accent = BTheme.accent(this)
        for (b in listOf(btnOptions, btnMultiTv, multiTvBadge)) {
            b.compoundDrawablesRelative[0]?.setBounds(0, 0, size, size)
            b.setCompoundDrawablesRelative(b.compoundDrawablesRelative[0], null, null, null)
        }
        btnBack = findViewById(R.id.btnBack)
        (btnBack as TextView).let { b ->
            b.compoundDrawablesRelative[0]?.setBounds(0, 0, size, size)
            b.setCompoundDrawablesRelative(b.compoundDrawablesRelative[0], null, null, null)
        }
        btnAudio = findViewById(R.id.btnAudio)
        btnSubs = findViewById(R.id.btnSubs)
        btnFormat = findViewById(R.id.btnFormat)
        btnAudio.setOnClickListener { pickAudio() }
        btnSubs.setOnClickListener { pickSubs() }
        btnFormat.setOnClickListener { cycleFormat() }
        epBar = findViewById(R.id.epBar)
        nextCard = findViewById(R.id.nextCard)
        btnNextCard = findViewById(R.id.btnNextCard)
        btnNextCardClose = findViewById(R.id.btnNextCardClose)
        btnNextCard.setOnClickListener { hideNextCard(); if (index < playlist.size - 1) play(index + 1, 0) }
        btnNextCardClose.setOnClickListener { nextCardDismissed = true; hideNextCard() }
        btnNextCard.background = BTheme.selector(this, 10f, 0x99000000.toInt(), BTheme.soft(accent), BTheme.WHITE, null, 2f)
        btnNextCardClose.background = BTheme.selector(this, 18f, 0x99000000.toInt(), BTheme.soft(accent), BTheme.WHITE, null, 2f)
        BTheme.zoomOnFocus(btnNextCard, 1.04f)
        BTheme.zoomOnFocus(btnNextCardClose, 1.06f)
        btnPrevEp = findViewById(R.id.btnPrevEp)
        btnNextEp = findViewById(R.id.btnNextEp)
        btnPrevEp.setOnClickListener { if (index > 0) play(index - 1, 0) }
        btnNextEp.setOnClickListener { if (index < playlist.size - 1) play(index + 1, 0) }
        for (b in listOf(btnPrevEp, btnNextEp)) {
            b.background = BTheme.selector(this, 12f, 0xCC000000.toInt(), BTheme.soft(accent), BTheme.WHITE, null, 2f)
            BTheme.zoomOnFocus(b, 1.04f)
        }
        for (b in listOf(btnAudio, btnSubs, btnFormat, btnOptions, btnMultiTv, btnBack)) {
            b.background = BTheme.selector(this, 12f, 0xCC000000.toInt(), BTheme.soft(accent), BTheme.WHITE, null, 2f)
            BTheme.zoomOnFocus(b, 1.04f)
        }
        btnBack.setOnClickListener { finish() }
        btnOptions.setOnClickListener { showOptions() }
        btnMultiTv.setOnClickListener { multiTvClicked() }
        playerView.setControllerVisibilityListener(PlayerView.ControllerVisibilityListener { v -> topBar.visibility = v; btnBack.visibility = v; updateEpBar(v) })
        BTheme.stylePlayerControls(playerView, accent)
        applyResizeMode()
        applySubtitleStyle()
        // Le bouton ⚙ en bas du lecteur ouvre le style des sous-titres (l'audio est en haut).
        playerView.findViewById<View>(androidx.media3.ui.R.id.exo_settings)?.setOnClickListener { showSubtitleStyle() }
        // Les commandes disparaissent d'un coup, en même temps que les boutons du haut et « Épisode suivant ».
        playerView.setControllerAnimationEnabled(false)
        // Retour quand les commandes sont affichées : on les masque (un 2e Retour quitte le lecteur).
        onBackPressedDispatcher.addCallback(this, object : androidx.activity.OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (nextCard.visibility == View.VISIBLE) { nextCardDismissed = true; hideNextCard(); return }
                if (!inPip && playerView.isControllerFullyVisible) { playerView.hideController(); return }
                isEnabled = false
                onBackPressedDispatcher.onBackPressed()
                isEnabled = true
            }
        })
        refreshQuick()
        index = Session.playIndex.coerceIn(0, playlist.size - 1)

        WindowCompat.setDecorFitsSystemWindows(window, false)
        WindowInsetsControllerCompat(window, window.decorView).let {
            it.hide(WindowInsetsCompat.Type.systemBars())
            it.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        }
    }

    private fun askKidPin(expected: String, onOk: () -> Unit) {
        val field = android.widget.EditText(this).apply {
            inputType = android.text.InputType.TYPE_CLASS_NUMBER or android.text.InputType.TYPE_NUMBER_VARIATION_PASSWORD
            filters = arrayOf(android.text.InputFilter.LengthFilter(8))
            gravity = android.view.Gravity.CENTER
            textSize = 22f
        }
        val box = android.widget.FrameLayout(this).apply {
            val p = (24 * resources.displayMetrics.density).toInt(); setPadding(p, p / 3, p, 0); addView(field)
        }
        var ok = false
        val d = AlertDialog.Builder(this)
            .setTitle(R.string.kid_pin_title)
            .setView(box)
            .setPositiveButton(R.string.base_validate, null)
            .setNegativeButton(R.string.common_cancel, null)
            .setOnDismissListener { if (!ok) finish() }
            .create()
        d.setOnShowListener {
            val check = {
                if (field.text.toString() == expected) { ok = true; d.dismiss(); onOk() }
                else { field.text.clear(); field.error = getString(R.string.base_wrong_code) }
            }
            d.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener { check() }
            field.setOnEditorActionListener { _, _, _ -> check(); true }
            field.requestFocus()
        }
        d.show()
    }

    /** Profil Enfant : code parental demandé à chaque lecture (films, séries et chaînes). */
    private var kidUnlocked = false
    private var kidAsking = false

    override fun onStart() {
        super.onStart()
        val pin = Profiles.parentalPin(this)
        if (prefs.isKid && pin != null && !kidUnlocked) {
            if (!kidAsking) {
                kidAsking = true
                askKidPin(pin) {
                    kidAsking = false; kidUnlocked = true
                    if (player == null && ::playerView.isInitialized) initPlayer()
                }
            }
        } else if (player == null && ::playerView.isInitialized) initPlayer()
        handler.removeCallbacks(endWatcher)
        handler.postDelayed(endWatcher, 500)
        watchNetwork()
    }

    private fun watchNetwork() {
        if (netCallback != null) return
        val cm = getSystemService(android.net.ConnectivityManager::class.java) ?: return
        currentNetwork = cm.activeNetwork
        val cb = object : android.net.ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: android.net.Network) {
                handler.post {
                    val previous = currentNetwork
                    currentNetwork = network
                    if (previous != null && previous != network) onNetworkSwitched()
                }
            }
        }
        runCatching { cm.registerDefaultNetworkCallback(cb) }.onSuccess { netCallback = cb }
    }

    private fun onNetworkSwitched() {
        val p = player ?: return
        val item = current ?: return
        if (MultiTvHost.running) return
        networkSwitchAt = System.currentTimeMillis()
        networkRetries = 0
        resumeAfterSwitch = if (item.isLive) null else p.currentPosition.takeIf { it > 0 }
        // Ferme tout de suite les connexions de l'ancien réseau pour que le fournisseur les libère.
        p.stop()
        Thread { runCatching { XtreamClient.http.connectionPool.evictAll() } }.start()
        showMessage(getString(R.string.player_network_switch), getString(R.string.player_network_wait))
        handler.postDelayed({ if (player != null) play(index, attempt, at = resumeAfterSwitch, keepClaim = true) }, 2500)
    }

    // ---------- Image dans l'image (téléphone) : la vidéo continue dans une petite fenêtre ----------
    private var inPip = false

    private fun pipSupported(): Boolean {
        if (android.os.Build.VERSION.SDK_INT < android.os.Build.VERSION_CODES.O) return false
        val tv = (resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_TYPE_MASK) ==
            android.content.res.Configuration.UI_MODE_TYPE_TELEVISION
        return !tv && packageManager.hasSystemFeature(android.content.pm.PackageManager.FEATURE_PICTURE_IN_PICTURE)
    }

    @androidx.annotation.RequiresApi(android.os.Build.VERSION_CODES.O)
    private fun pipParams(): android.app.PictureInPictureParams {
        val b = android.app.PictureInPictureParams.Builder().setAspectRatio(android.util.Rational(16, 9))
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.S) {
            b.setAutoEnterEnabled(player?.isPlaying == true)
            b.setSeamlessResizeEnabled(true)
        }
        return b.build()
    }

    /** Bouton Accueil / geste de sortie pendant la lecture : on passe en petite fenêtre. */
    override fun onUserLeaveHint() {
        super.onUserLeaveHint()
        if (!pipSupported() || player?.isPlaying != true || MultiTvHost.running) return
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.S) return // entrée automatique (setAutoEnterEnabled)
        runCatching { enterPictureInPictureMode(pipParams()) }
    }

    private fun refreshPipParams() {
        if (pipSupported() && android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O)
            runCatching { setPictureInPictureParams(pipParams()) }
    }

    override fun onPictureInPictureModeChanged(isInPictureInPictureMode: Boolean, newConfig: android.content.res.Configuration) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig)
        inPip = isInPictureInPictureMode
        if (!::playerView.isInitialized) return
        // En petite fenêtre : la vidéo seule, sans boutons.
        playerView.useController = !isInPictureInPictureMode
        if (isInPictureInPictureMode) {
            playerView.hideController()
            topBar.visibility = View.GONE; btnBack.visibility = View.GONE; epBar.visibility = View.GONE
        }
    }

    override fun onStop() {
        val closingPip = inPip
        super.onStop()
        netCallback?.let { cb -> runCatching { getSystemService(android.net.ConnectivityManager::class.java)?.unregisterNetworkCallback(cb) } }
        netCallback = null
        savePosition()
        if (MultiTvHost.running) stopSharing(false)
        guard.stop()
        releasePlayer()
        Sync.pushLater(this)
        // Petite fenêtre fermée (croix) : on quitte le lecteur.
        if (closingPip) finish()
    }

    override fun onDestroy() {
        super.onDestroy()
        handler.removeCallbacksAndMessages(null)
    }

    // ---------- Chargement renforcé (Premium) ----------
    /** Grosse réserve : jusqu'à 5 min d'avance (≈150 Mo max), reprise seulement avec 30 s en stock. */
    private var boosted = false
    private var boostResumeAt: Long? = null
    private val stalls = ArrayDeque<Long>()
    private var lastSeekAt = 0L
    private var wasReady = false
    private var boostRefusedShown = false

    /** Direct : ~20 s de retard volontaire pour avoir une réserve (le direct arrive au rythme réel). */
    private var boostedLive = false
    private var liveAsked = false

    private fun boostOn(): Boolean {
        val item = current
        val vod = item == null || !item.isLive
        return vod && Premium.cached(this).active && (boosted || prefs.boostAlways)
    }

    private fun liveBoostOn(): Boolean = playlist.getOrNull(index)?.isLive == true && boostedLive && Premium.cached(this).active

    /** Chaîne en direct qui coupe : on explique, et on propose ~20 s de retard en échange de la fluidité. */
    private fun onLiveStalls() {
        if (liveAsked) return
        liveAsked = true
        val b = AlertDialog.Builder(this).setTitle(R.string.player_live_busy_title)
        if (Premium.cached(this).active) {
            b.setMessage(R.string.player_live_busy_msg)
                .setPositiveButton(R.string.player_live_busy_on) { _, _ ->
                    boostedLive = true
                    toast(getString(R.string.player_live_boost_toast))
                    releasePlayer(); initPlayer()
                }
                .setNegativeButton(R.string.player_live_busy_off, null)
        } else {
            b.setMessage(R.string.player_live_busy_free).setPositiveButton(android.R.string.ok, null)
        }
        b.show()
    }

    /** Coupures répétées (3 en 2 min, hors avance / retour) : on relance au même endroit en mode renforcé. */
    private fun onStall() {
        val item = current ?: return
        if (if (item.isLive) boostedLive else boosted) return
        val now = System.currentTimeMillis()
        if (now - lastSeekAt < 4_000) return
        stalls.addLast(now)
        while (stalls.isNotEmpty() && now - stalls.first() > 120_000) stalls.removeFirst()
        if (stalls.size < 3) return
        stalls.clear()
        if (item.isLive) { onLiveStalls(); return }
        if (!Premium.cached(this).active) {
            if (!boostRefusedShown) { boostRefusedShown = true; toast(getString(R.string.player_boost_premium)) }
            return
        }
        val p = player ?: return
        boostResumeAt = p.currentPosition
        boosted = true
        toast(getString(R.string.player_boost_on))
        releasePlayer()
        initPlayer()
    }

    private fun initPlayer() {
        val loadControl = if (liveBoostOn()) {
            DefaultLoadControl.Builder()
                .setBufferDurationsMs(20_000, 40_000, 20_000, 20_000)
                .setPrioritizeTimeOverSizeThresholds(true)
                .build()
        } else if (boostOn()) {
            DefaultLoadControl.Builder()
                .setBufferDurationsMs(60_000, 300_000, 30_000, 30_000)
                .setTargetBufferBytes(150 * 1024 * 1024)
                .setPrioritizeTimeOverSizeThresholds(false)
                .build()
        } else if (prefs.largeBuffer) {
            DefaultLoadControl.Builder().setBufferDurationsMs(30_000, 120_000, 3_000, 6_000).build()
        } else {
            DefaultLoadControl.Builder().build()
        }
        // Décodeur FFmpeg (AC3/DTS/E-AC3…) prioritaire : son sur les téléphones sans décodeur matériel.
        // NextRenderersFactory = DefaultRenderersFactory + décodeurs FFmpeg (AC3/DTS/E-AC3…).
        // Mode ON (et NON "prefer") : le décodage matériel de la TV reste prioritaire pour la
        // vidéo (fluide, pas de lag) ; FFmpeg ne sert qu'en secours, surtout pour l'audio AC3/DTS.
        val renderers = io.github.anilbeesetti.nextlib.media3ext.ffdecoder.NextRenderersFactory(this)
            .setExtensionRendererMode(androidx.media3.exoplayer.DefaultRenderersFactory.EXTENSION_RENDERER_MODE_ON)
        val p = ExoPlayer.Builder(this)
            .setRenderersFactory(renderers)
            .setLoadControl(loadControl)
            .setMediaSourceFactory(DefaultMediaSourceFactory(this).setDataSourceFactory(OkHttpDataSource.Factory(XtreamClient.http)))
            .build()
        // Par défaut : audio en français, sous-titres coupés (sauf sous-titres « forcés »).
        p.trackSelectionParameters = p.trackSelectionParameters.buildUpon()
            .setPreferredAudioLanguages("fr", "fra", "fre")
            .setPreferredTextLanguages()
            .setSelectUndeterminedTextLanguage(false)
            .setIgnoredTextSelectionFlags(C.SELECTION_FLAG_DEFAULT)
            .build()
        p.addListener(listener)
        p.playWhenReady = true
        // Boutons « précédent / suivant » du lecteur : épisode (ou chaîne) précédent / suivant de la liste.
        // Le lecteur ne contient qu'un élément à la fois, ces boutons seraient sinon grisés.
        playerView.player = object : androidx.media3.common.ForwardingPlayer(p) {
            private fun canNext() = index < playlist.size - 1
            private fun canPrev() = index > 0
            override fun getAvailableCommands(): Player.Commands {
                val b = super.getAvailableCommands().buildUpon()
                if (canNext()) b.addAll(Player.COMMAND_SEEK_TO_NEXT, Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM)
                if (canPrev()) b.addAll(Player.COMMAND_SEEK_TO_PREVIOUS, Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM)
                return b.build()
            }
            override fun isCommandAvailable(command: Int): Boolean = when (command) {
                Player.COMMAND_SEEK_TO_NEXT, Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM -> canNext() || super.isCommandAvailable(command)
                Player.COMMAND_SEEK_TO_PREVIOUS, Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM -> canPrev() || super.isCommandAvailable(command)
                else -> super.isCommandAvailable(command)
            }
            override fun hasNextMediaItem() = canNext()
            override fun hasPreviousMediaItem() = canPrev()
            override fun seekToNext() { if (canNext()) play(index + 1, 0) }
            override fun seekToNextMediaItem() { if (canNext()) play(index + 1, 0) }
            override fun seekToPrevious() {
                // Comme partout : au-delà de 5 s, « précédent » revient au début ; sinon élément précédent.
                if (current?.isLive != true && p.currentPosition > 5000) p.seekTo(0) else if (canPrev()) play(index - 1, 0) else p.seekTo(0)
            }
            override fun seekToPreviousMediaItem() { if (canPrev()) play(index - 1, 0) }
        }
        player = p
        val resume = boostResumeAt
        boostResumeAt = null
        if (resume != null) play(index, 0, resume, keepClaim = true) else play(index, 0)
    }

    private fun play(i: Int, tryIndex: Int, at: Long? = null, keepClaim: Boolean = false) {
        val p = player ?: return
        // Changement de chaîne après un mode renforcé direct : retour au vrai direct, réserve normale.
        if (boostedLive && i != index && playlist.getOrNull(i)?.isLive == true) {
            savePosition()
            boostedLive = false; liveAsked = false; stalls.clear()
            index = i
            releasePlayer(); initPlayer()
            return
        }
        // On enregistre la progression de l'élément quitté (épisode précédent…).
        if (i != index) savePosition()
        val item = playlist.getOrNull(i) ?: return
        index = i
        Session.playIndex = i
        attempt = tryIndex
        tracksDecided = false
        hideNextCard()
        nextCardDismissed = false
        // Abonnement à 1 écran : on prend la main, les autres appareils du compte s'arrêtent.
        if (!keepClaim) guard.start(claim = true)
        val url = item.attempts.getOrElse(tryIndex) { item.url }
        val media = MediaItem.Builder()
            .setUri(url)
            .apply { if (url.substringBefore('?').endsWith(".m3u8") || url.contains(".m3u8", true) || url.contains("/hls/", true)) setMimeType(MimeTypes.APPLICATION_M3U8) }
            .build()

        val resumeAt = at ?: item.watch?.let { m ->
            watch.resume(m.key)?.takeIf { it.progress in 0.01f..0.95f }?.position
        } ?: 0L
        if (MultiTvHost.running) {
            openShared(item, if (item.isLive) 0 else resumeAt)
            showOverlay(item, resumeAt)
            return
        }
        if (resumeAt > 0) p.setMediaItem(media, resumeAt) else p.setMediaItem(media)
        p.prepare()
        updateEpBar()
        if (tryIndex == 0) showOverlay(item, resumeAt)
    }

    private fun showOverlay(item: PlayItem, resumeAt: Long) {
        val prefix = if (item.isLive && playlist.size > 1) "${index + 1}/${playlist.size}   " else ""
        overlayTitle.text = prefix + item.title
        overlaySub.visibility = View.GONE
        if (resumeAt > 0) {
            overlaySub.text = getString(R.string.player_resume_at, (resumeAt / 60000).toInt())
            overlaySub.visibility = View.VISIBLE
        }
        overlay.visibility = View.VISIBLE
        handler.removeCallbacks(hideOverlay)
        handler.postDelayed(hideOverlay, 4500)

        epgJob?.cancel()
        val liveId = item.liveId ?: return
        val c = Session.client ?: return
        epgJob = lifecycleScope.launch {
            val epg = EpgCache.get(c, liveId)
            val now = epg.firstOrNull() ?: return@launch
            if (current != item) return@launch
            val next = epg.getOrNull(1)?.let { "\nEnsuite ${EpgCache.time(it.start)}  ${it.title}" }.orEmpty()
            overlaySub.text = "${EpgCache.time(now.start)}–${EpgCache.time(now.end)}  ${now.title}$next"
            overlaySub.visibility = View.VISIBLE
        }
    }

    private fun showMessage(title: String, msg: String) {
        overlayTitle.text = title
        overlaySub.text = msg
        overlaySub.visibility = View.VISIBLE
        overlay.visibility = View.VISIBLE
        handler.removeCallbacks(hideOverlay)
        handler.postDelayed(hideOverlay, 9000)
    }

    // ---------- Options : format d'image, audio, sous-titres ----------
    private fun applyResizeMode() = BTheme.applyImageFormat(playerView, prefs.resizeMode)

    // ---------- Style des sous-titres (bouton ⚙ en bas du lecteur) ----------
    private val subSizes get() = listOf("small" to getString(R.string.sub_size_small), "normal" to getString(R.string.sub_size_normal),
        "large" to getString(R.string.sub_size_large), "xlarge" to getString(R.string.sub_size_xlarge))
    private val subColors get() = listOf("white" to getString(R.string.sub_color_white), "yellow" to getString(R.string.sub_color_yellow),
        "cyan" to getString(R.string.sub_color_cyan), "green" to getString(R.string.sub_color_green))
    private val subBgs get() = listOf("none" to getString(R.string.sub_bg_none), "semi" to getString(R.string.sub_bg_semi), "black" to getString(R.string.sub_bg_black))
    private val subEdges get() = listOf("outline" to getString(R.string.sub_edge_outline), "shadow" to getString(R.string.sub_edge_shadow), "none" to getString(R.string.sub_edge_none))

    private fun applySubtitleStyle() {
        val sv = playerView.subtitleView ?: return
        val fg = when (prefs.subColor) { "yellow" -> 0xFFFFE14D.toInt(); "cyan" -> 0xFF5CE1E6.toInt(); "green" -> 0xFF7CFC8A.toInt(); else -> 0xFFFFFFFF.toInt() }
        val bg = when (prefs.subBg) { "semi" -> 0x99000000.toInt(); "black" -> 0xFF000000.toInt(); else -> 0x00000000 }
        val edge = when (prefs.subEdge) {
            "shadow" -> androidx.media3.ui.CaptionStyleCompat.EDGE_TYPE_DROP_SHADOW
            "none" -> androidx.media3.ui.CaptionStyleCompat.EDGE_TYPE_NONE
            else -> androidx.media3.ui.CaptionStyleCompat.EDGE_TYPE_OUTLINE
        }
        sv.setApplyEmbeddedStyles(false)
        sv.setApplyEmbeddedFontSizes(false)
        sv.setStyle(androidx.media3.ui.CaptionStyleCompat(fg, bg, 0x00000000, edge, 0xFF000000.toInt(), android.graphics.Typeface.DEFAULT_BOLD))
        val scale = when (prefs.subSize) { "small" -> 0.8f; "large" -> 1.3f; "xlarge" -> 1.6f; else -> 1f }
        sv.setFractionalTextSize(androidx.media3.ui.SubtitleView.DEFAULT_TEXT_SIZE_FRACTION * scale)
    }

    private fun showSubtitleStyle() {
        fun label(list: List<Pair<String, String>>, v: String) = list.firstOrNull { it.first == v }?.second ?: list.first().second
        val rows = listOf(
            getString(R.string.sub_style_size, label(subSizes, prefs.subSize)) to Triple(subSizes, prefs.subSize) { v: String -> prefs.subSize = v },
            getString(R.string.sub_style_color, label(subColors, prefs.subColor)) to Triple(subColors, prefs.subColor) { v: String -> prefs.subColor = v },
            getString(R.string.sub_style_bg, label(subBgs, prefs.subBg)) to Triple(subBgs, prefs.subBg) { v: String -> prefs.subBg = v },
            getString(R.string.sub_style_edge, label(subEdges, prefs.subEdge)) to Triple(subEdges, prefs.subEdge) { v: String -> prefs.subEdge = v },
        )
        AlertDialog.Builder(this)
            .setTitle(R.string.sub_style_title)
            .setItems(rows.map { it.first }.toTypedArray()) { _, w ->
                val (choices, cur, set) = rows[w].second
                AlertDialog.Builder(this)
                    .setTitle(rows[w].first.substringBefore(":").trim())
                    .setSingleChoiceItems(choices.map { it.second }.toTypedArray(), choices.indexOfFirst { it.first == cur }) { d, i ->
                        set(choices[i].first); applySubtitleStyle(); d.dismiss(); showSubtitleStyle()
                    }
                    .setNegativeButton(getString(R.string.common_close), null)
                    .show()
            }
            .setNegativeButton(getString(R.string.common_close), null)
            .show()
    }

    private class TrackChoice(val label: String, val apply: () -> Unit)

    private fun languageName(code: String?): String? {
        if (code.isNullOrBlank() || code == "und") return null
        return Locale(code).getDisplayLanguage(Locale.FRANCE).replaceFirstChar { it.titlecase(Locale.FRANCE) }.ifBlank { code }
    }

    private fun trackChoices(type: Int): List<TrackChoice> {
        val p = player ?: return emptyList()
        val out = mutableListOf<TrackChoice>()
        for (group in p.currentTracks.groups) {
            if (group.type != type) continue
            for (i in 0 until group.length) {
                if (!group.isTrackSupported(i)) continue
                val f = group.getTrackFormat(i)
                val name = listOfNotNull(f.label, languageName(f.language)).distinct().joinToString(" · ")
                    .ifBlank { getString(R.string.player_track, out.size + 1) }
                val selected = group.isTrackSelected(i)
                out.add(TrackChoice((if (selected) "✓  " else "     ") + name) {
                    if (type == C.TRACK_TYPE_TEXT) rememberSubs(f)
                    p.trackSelectionParameters = p.trackSelectionParameters.buildUpon()
                        .setTrackTypeDisabled(type, false)
                        .setOverrideForType(TrackSelectionOverride(group.mediaTrackGroup, i))
                        .build()
                })
            }
        }
        return out
    }

    private fun showOptions() {
        val audio = trackChoices(C.TRACK_TYPE_AUDIO)
        val subs = trackChoices(C.TRACK_TYPE_TEXT)
        val entries = mutableListOf<Pair<String, () -> Unit>>()
        val current = BTheme.imageFormatName(prefs.resizeMode)
        entries.add(getString(R.string.player_image_format_toast, current) to { pickResize() })
        if (audio.size > 1) entries.add(getString(R.string.player_audio) to { pickTrack(getString(R.string.player_audio), audio, null) })
        if (subs.isNotEmpty()) entries.add(getString(R.string.player_subtitles) to {
            pickTrack(getString(R.string.player_subtitles), subs) {
                val p = player
                prefs.subsOn = false
                if (p != null) p.trackSelectionParameters = p.trackSelectionParameters.buildUpon()
                    .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true).build()
            }
        })
        AlertDialog.Builder(this)
            .setTitle(getString(R.string.player_play_options))
            .setItems(entries.map { it.first }.toTypedArray()) { _, w -> entries[w].second() }
            .setNegativeButton(getString(R.string.common_close), null)
            .show()
    }

    // ---------- Boutons directs : audio, sous-titres, format (un appui = suivant) ----------
    private class Opt(val group: androidx.media3.common.TrackGroup, val index: Int, val format: androidx.media3.common.Format, val selected: Boolean)

    private fun opts(type: Int): List<Opt> {
        val p = player ?: return emptyList()
        val out = mutableListOf<Opt>()
        for (g in p.currentTracks.groups) {
            if (g.type != type) continue
            for (i in 0 until g.length) if (g.isTrackSupported(i)) out.add(Opt(g.mediaTrackGroup, i, g.getTrackFormat(i), g.isTrackSelected(i)))
        }
        return out
    }

    /** Étiquette courte : VF pour le français, sinon le code langue (EN, DE…). */
    private fun shortLang(f: androidx.media3.common.Format, n: Int): String {
        val lang = f.language?.lowercase().orEmpty()
        val label = f.label?.lowercase().orEmpty()
        if (lang.startsWith("fr") || lang == "fre" || lang == "fra" ||
            Regex("\\b(vf|vff|vfq|vfi|french|fran[cç]ais)\\b").containsMatchIn(label)) return "VF"
        if (lang.isBlank() || lang == "und") return "#$n"
        if (lang.length == 2) return lang.uppercase(Locale.ROOT)
        // Table fixe (instantanée) : surtout ne pas parcourir toutes les langues du système,
        // ce qui bloquait le chargement des films sur les box peu puissantes.
        return (ISO3[lang.take(3)] ?: lang.take(3)).uppercase(Locale.ROOT)
    }

    private companion object {
        val ISO3 = mapOf(
            "eng" to "en", "ger" to "de", "deu" to "de", "spa" to "es", "ita" to "it", "por" to "pt",
            "ara" to "ar", "tur" to "tr", "rus" to "ru", "jpn" to "ja", "kor" to "ko", "chi" to "zh",
            "zho" to "zh", "hin" to "hi", "pol" to "pl", "dut" to "nl", "nld" to "nl", "swe" to "sv",
            "nor" to "no", "nob" to "no", "dan" to "da", "fin" to "fi", "gre" to "el", "ell" to "el",
            "heb" to "he", "hun" to "hu", "cze" to "cs", "ces" to "cs", "rum" to "ro", "ron" to "ro",
            "ukr" to "uk", "vie" to "vi", "tha" to "th", "ind" to "id", "may" to "ms", "msa" to "ms",
            "per" to "fa", "fas" to "fa", "bul" to "bg", "hrv" to "hr", "srp" to "sr", "slv" to "sl",
            "slo" to "sk", "slk" to "sk", "cat" to "ca", "baq" to "eu", "eus" to "eu", "glg" to "gl",
            "alb" to "sq", "sqi" to "sq", "tam" to "ta", "tel" to "te", "ben" to "bn", "urd" to "ur"
        )
    }

    private fun longLang(f: androidx.media3.common.Format, n: Int): String =
        listOfNotNull(f.label, languageName(f.language)).distinct().joinToString(" · ").ifBlank { getString(R.string.player_track, n) }

    private fun formatShort(key: String): String = getString(when (key) {
        "zoom" -> R.string.fmt_zoom; "fill" -> R.string.fmt_fill; "z115" -> R.string.fmt_z115; "z133" -> R.string.fmt_z133
        else -> R.string.fmt_fit
    })

    private var quickToast: android.widget.Toast? = null
    private fun toast(msg: String) {
        quickToast?.cancel() // appuis rapides : on remplace le message au lieu de les empiler
        quickToast = android.widget.Toast.makeText(this, msg, android.widget.Toast.LENGTH_SHORT).also { it.show() }
    }

    private fun refreshQuick() {
        if (!::btnAudio.isInitialized) return
        val audio = opts(C.TRACK_TYPE_AUDIO)
        val selA = audio.indexOfFirst { it.selected }
        btnAudio.visibility = if (audio.size > 1) View.VISIBLE else View.GONE
        if (audio.size > 1) btnAudio.text = getString(R.string.quick_audio) + "  " + (if (selA >= 0) shortLang(audio[selA].format, selA + 1) else "—")
        val subs = opts(C.TRACK_TYPE_TEXT)
        val selS = subs.indexOfFirst { it.selected }
        btnSubs.visibility = if (subs.isNotEmpty()) View.VISIBLE else View.GONE
        btnSubs.text = getString(R.string.quick_subs) + "  " + (if (selS >= 0) shortLang(subs[selS].format, selS + 1) else getString(R.string.quick_off))
        btnFormat.visibility = View.VISIBLE
        btnFormat.text = formatShort(prefs.resizeMode)
    }

    /** Bouton VF/VO : liste complète des pistes audio (langue, format, canaux), la piste en cours cochée. */
    private fun pickAudio() {
        val p = player ?: return
        val audio = opts(C.TRACK_TYPE_AUDIO)
        if (audio.isEmpty()) return
        fun details(f: androidx.media3.common.Format): String {
            val codec = when (f.sampleMimeType) {
                androidx.media3.common.MimeTypes.AUDIO_AC3 -> "AC3"
                androidx.media3.common.MimeTypes.AUDIO_E_AC3, androidx.media3.common.MimeTypes.AUDIO_E_AC3_JOC -> "E-AC3"
                androidx.media3.common.MimeTypes.AUDIO_DTS, androidx.media3.common.MimeTypes.AUDIO_DTS_HD -> "DTS"
                androidx.media3.common.MimeTypes.AUDIO_TRUEHD -> "TrueHD"
                androidx.media3.common.MimeTypes.AUDIO_AAC -> "AAC"
                androidx.media3.common.MimeTypes.AUDIO_MPEG -> "MP3"
                androidx.media3.common.MimeTypes.AUDIO_OPUS -> "Opus"
                else -> null
            }
            val ch = when (f.channelCount) { 1 -> "Mono"; 2 -> "Stéréo"; 6 -> "5.1"; 8 -> "7.1"; androidx.media3.common.Format.NO_VALUE -> null; else -> "${f.channelCount} canaux" }
            return listOfNotNull(codec, ch).joinToString(" · ")
        }
        val labels = audio.mapIndexed { i, o ->
            val d = details(o.format)
            longLang(o.format, i + 1) + if (d.isNotEmpty()) "  ($d)" else ""
        }.toTypedArray()
        AlertDialog.Builder(this)
            .setTitle(getString(R.string.player_audio))
            .setSingleChoiceItems(labels, audio.indexOfFirst { it.selected }) { d, w ->
                val o = audio[w]
                p.trackSelectionParameters = p.trackSelectionParameters.buildUpon()
                    .setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, false)
                    .setOverrideForType(TrackSelectionOverride(o.group, o.index)).build()
                toast(getString(R.string.quick_audio_toast, longLang(o.format, w + 1)))
                d.dismiss()
            }
            .setNegativeButton(getString(R.string.common_close), null)
            .show()
    }

    private fun cycleAudio() {
        val p = player ?: return
        val audio = opts(C.TRACK_TYPE_AUDIO)
        if (audio.size < 2) return
        val next = (audio.indexOfFirst { it.selected } + 1).mod(audio.size)
        val o = audio[next]
        p.trackSelectionParameters = p.trackSelectionParameters.buildUpon()
            .setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, false)
            .setOverrideForType(TrackSelectionOverride(o.group, o.index)).build()
        toast(getString(R.string.quick_audio_toast, longLang(o.format, next + 1)))
        playerView.showController()
    }

    /** Bouton ST : menu avec « Désactivés » + toutes les pistes de sous-titres, la piste en cours cochée. */
    private fun pickSubs() {
        val p = player ?: return
        val subs = opts(C.TRACK_TYPE_TEXT)
        if (subs.isEmpty()) return
        fun kind(f: androidx.media3.common.Format): String? {
            val forced = (f.selectionFlags and C.SELECTION_FLAG_FORCED) != 0
            val sdh = (f.roleFlags and C.ROLE_FLAG_DESCRIBES_MUSIC_AND_SOUND) != 0
            return listOfNotNull(if (forced) getString(R.string.player_subs_forced) else null, if (sdh) getString(R.string.player_subs_sdh) else null)
                .joinToString(" · ").ifBlank { null }
        }
        val labels = (listOf(getString(R.string.player_disabled)) + subs.mapIndexed { i, o ->
            longLang(o.format, i + 1) + (kind(o.format)?.let { "  ($it)" } ?: "")
        }).toTypedArray()
        val cur = subs.indexOfFirst { it.selected } + 1 // 0 = désactivés
        AlertDialog.Builder(this)
            .setTitle(getString(R.string.player_subtitles))
            .setSingleChoiceItems(labels, cur) { d, w ->
                val b = p.trackSelectionParameters.buildUpon()
                if (w == 0) {
                    b.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true)
                    prefs.subsOn = false
                    toast(getString(R.string.quick_subs_toast, getString(R.string.player_disabled)))
                } else {
                    val o = subs[w - 1]
                    b.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false).setOverrideForType(TrackSelectionOverride(o.group, o.index))
                    rememberSubs(o.format)
                    toast(getString(R.string.quick_subs_toast, longLang(o.format, w)))
                }
                p.trackSelectionParameters = b.build()
                d.dismiss()
            }
            .setNegativeButton(getString(R.string.common_close), null)
            .show()
    }

    private fun cycleSubs() {
        val p = player ?: return
        val subs = opts(C.TRACK_TYPE_TEXT)
        if (subs.isEmpty()) return
        val cur = subs.indexOfFirst { it.selected }
        val next = cur + 1 // -1 (aucun) -> 0 -> ... -> dernier -> aucun
        val b = p.trackSelectionParameters.buildUpon()
        if (next >= subs.size) {
            b.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true)
            prefs.subsOn = false
            toast(getString(R.string.quick_subs_toast, getString(R.string.player_disabled)))
        } else {
            val o = subs[next]
            b.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false).setOverrideForType(TrackSelectionOverride(o.group, o.index))
            rememberSubs(o.format)
            toast(getString(R.string.quick_subs_toast, longLang(o.format, next + 1)))
        }
        p.trackSelectionParameters = b.build()
        playerView.showController()
    }

    private fun cycleFormat() {
        val modes = BTheme.imageFormats
        val next = (modes.indexOfFirst { it.first == prefs.resizeMode } + 1).mod(modes.size)
        prefs.resizeMode = modes[next].first
        applyResizeMode()
        refreshQuick()
        toast(getString(R.string.player_image_format_toast, formatShort(prefs.resizeMode)))
        playerView.showController()
    }

    private fun pickResize() {
        val resizeModes = BTheme.imageFormats
        val idx = resizeModes.indexOfFirst { it.first == prefs.resizeMode }.coerceAtLeast(0)
        AlertDialog.Builder(this)
            .setTitle(getString(R.string.set_image_format))
            .setSingleChoiceItems(resizeModes.map { it.second }.toTypedArray(), idx) { d, w ->
                prefs.resizeMode = resizeModes[w].first
                applyResizeMode()
                refreshQuick()
                d.dismiss()
            }
            .setNegativeButton(getString(R.string.common_cancel), null)
            .show()
    }

    private fun pickTrack(title: String, choices: List<TrackChoice>, disable: (() -> Unit)?) {
        val labels = (if (disable != null) listOf(getString(R.string.player_disabled)) else emptyList()) + choices.map { it.label }
        AlertDialog.Builder(this)
            .setTitle(title)
            .setItems(labels.toTypedArray()) { _, w ->
                if (disable != null && w == 0) disable() else choices[if (disable != null) w - 1 else w].apply()
            }
            .setNegativeButton(getString(R.string.common_cancel), null)
            .show()
    }

    /** Zapping : CH+/CH− de la télécommande, ou haut/bas quand les commandes sont masquées. */
    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        val item = current
        // Touche Menu / Réglages de la télécommande : options de lecture.
        if (::playerView.isInitialized && (event.keyCode == KeyEvent.KEYCODE_MENU || event.keyCode == KeyEvent.KEYCODE_SETTINGS)) {
            if (event.action == KeyEvent.ACTION_UP) showOptions()
            return true
        }
        if (event.action == KeyEvent.ACTION_DOWN && item?.isLive == true && playlist.size > 1 && ::playerView.isInitialized) {
            when (event.keyCode) {
                KeyEvent.KEYCODE_CHANNEL_UP -> { zap(1); return true }
                KeyEvent.KEYCODE_CHANNEL_DOWN -> { zap(-1); return true }
                KeyEvent.KEYCODE_DPAD_UP -> if (!playerView.isControllerFullyVisible) { zap(-1); return true }
                KeyEvent.KEYCODE_DPAD_DOWN -> if (!playerView.isControllerFullyVisible) { zap(1); return true }
            }
        }
        return super.dispatchKeyEvent(event)
    }

    private fun zap(delta: Int) {
        val n = playlist.size
        play(((index + delta) % n + n) % n, 0)
    }

    private fun savePosition() {
        val p = player ?: return
        val item = current ?: return
        val m = item.watch ?: return
        val duration = p.duration
        val position = p.currentPosition
        if (duration <= 0 || position < 10_000) return
        if (position > duration * 0.95) {
            if (m.kind == "episode") {
                m.episodeId?.let(watch::markWatched)
                watch.save(m, item.url, duration, duration)
            } else {
                watch.remove(m.key)
            }
        } else {
            // Reprise de lecture : Premium.
            if (!Premium.has(this)) return
            watch.save(m, item.url, position, duration)
        }
    }

    /** Un autre appareil du compte a lancé une lecture : on libère l'abonnement. */
    private fun kicked(name: String) {
        if (isFinishing) return
        savePosition()
        if (MultiTvHost.running) stopSharing(false)
        player?.stop()
        AlertDialog.Builder(this)
            .setTitle(getString(R.string.player_stopped))
            .setMessage(getString(R.string.player_now_watching, name))
            .setCancelable(false)
            .setPositiveButton(getString(R.string.player_resume_here)) { _, _ ->
                val item = current
                play(index, 0, if (item?.isLive == true) 0L else null)
            }
            .setNegativeButton(getString(R.string.player_quit)) { _, _ -> finish() }
            .show()
    }

    // ---------- Multi-TV : cette TV partage ce qu'elle lit ----------
    private var shareErrors = 0

    private val hostListener = object : MultiTvHost.Listener {
        override fun onCommand(action: String, pos: Long) {
            val p = player ?: return
            when (action) {
                "play" -> p.play()
                "pause" -> p.pause()
                "seek" -> if (current?.isLive != true) p.seekTo(pos)
                "resync" -> if (current?.isLive == true) newLiveEpoch()
            }
            pushState()
        }

        override fun onGuestJoined() {
            // En direct, tout le monde repart du même point du flux : les positions deviennent comparables.
            if (current?.isLive == true) newLiveEpoch() else pushState()
        }

        override fun onGuestsChanged(count: Int) = updateBadge()
    }

    private val stateTick = object : Runnable {
        override fun run() {
            if (!MultiTvHost.running) return
            pushState()
            handler.postDelayed(this, 500)
        }
    }

    private fun startSharing() {
        val p = player ?: return
        val item = current ?: return
        val pos = if (item.isLive) 0 else p.currentPosition
        p.stop() // on ferme la connexion directe avant d'ouvrir celle du relais
        MultiTvHost.listener = hostListener
        MultiTvHost.start(this, Cloud.deviceName())
        shareErrors = 0
        openShared(item, pos)
        handler.removeCallbacks(stateTick)
        handler.post(stateTick)
        updateBadge()
    }

    /** Pastille Multi-TV : reste affichée tant que le partage est actif. */
    private fun updateBadge() {
        if (!::multiTvBadge.isInitialized) return
        if (!MultiTvHost.running) {
            multiTvBadge.visibility = View.GONE
            btnMultiTv.text = getString(R.string.header_multitv)
            return
        }
        val n = MultiTvHost.guestCount
        val who = when (n) {
            0 -> getString(R.string.player_multitv_waiting)
            1 -> getString(R.string.player_multitv_1)
            else -> getString(R.string.player_multitv_n, n)
        }
        multiTvBadge.text = "Multi-TV · $who · adresse ${MultiTv.localIp() ?: "?"}"
        multiTvBadge.visibility = View.VISIBLE
        btnMultiTv.text = if (n > 0) "Multi-TV · $n" else getString(R.string.player_multitv_active)
    }

    private fun multiTvClicked() {
        if (!Premium.has(this)) { toast(getString(R.string.gate_msg, getString(R.string.gate_multitv))); return }
        if (!MultiTvHost.running) {
            startSharing()
            return
        }
        AlertDialog.Builder(this)
            .setTitle("Multi-TV actif")
            .setMessage(
                "Sur l'autre TV : accueil → bouton Multi-TV (en haut).\n" +
                    "Adresse si elle n'apparaît pas : ${MultiTv.localIp() ?: "?"}\n\n" +
                    "${MultiTvHost.guestCount} autre(s) TV connectée(s). Pause et avance sont partagées."
            )
            .setPositiveButton("Continuer", null)
            .setNegativeButton("Arrêter le partage") { _, _ -> stopSharing(true) }
            .show()
    }

    /**
     * Langues par défaut : VF si elle existe (sous-titres coupés) ;
     * film sans piste française (VOSTFR) : sous-titres français activés.
     */
    /** Mémorise le choix de sous-titres (langue) pour les lectures suivantes. */
    private fun rememberSubs(f: androidx.media3.common.Format) {
        prefs.subsOn = true
        prefs.subsLang = (f.language ?: f.label ?: "").lowercase().take(20)
    }

    private fun langKey(f: androidx.media3.common.Format) = (f.language ?: f.label ?: "").lowercase()

    private fun applyLanguageDefaults(tracks: androidx.media3.common.Tracks) {
        val p = player ?: return
        fun isFrench(f: androidx.media3.common.Format): Boolean {
            val lang = f.language?.lowercase().orEmpty()
            if (lang.startsWith("fr") || lang == "fre" || lang == "fra") return true
            val label = f.label?.lowercase().orEmpty()
            return Regex("\\b(vf|vff|vfq|vfi|french|fran[cç]ais)\\b").containsMatchIn(label)
        }
        var frAudio: Pair<androidx.media3.common.TrackGroup, Int>? = null
        var audioCount = 0
        var frAudioSelected = false
        var frText: Pair<androidx.media3.common.TrackGroup, Int>? = null
        for (g in tracks.groups) {
            for (i in 0 until g.length) {
                if (!g.isTrackSupported(i)) continue
                val f = g.getTrackFormat(i)
                when (g.type) {
                    C.TRACK_TYPE_AUDIO -> {
                        audioCount++
                        if (isFrench(f)) {
                            if (frAudio == null) frAudio = g.mediaTrackGroup to i
                            if (g.isTrackSelected(i)) frAudioSelected = true
                        }
                    }
                    C.TRACK_TYPE_TEXT -> if (isFrench(f) && frText == null &&
                        (f.selectionFlags and C.SELECTION_FLAG_FORCED) == 0
                    ) frText = g.mediaTrackGroup to i
                }
            }
        }
        val b = p.trackSelectionParameters.buildUpon()
        var changed = false
        val fa = frAudio
        if (fa != null && !frAudioSelected) {
            b.setOverrideForType(TrackSelectionOverride(fa.first, fa.second)); changed = true
        }
        val ft = frText
        if (fa == null && audioCount > 0 && ft != null) {
            // VOSTFR : pas de piste française, on affiche les sous-titres français.
            b.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
            b.setOverrideForType(TrackSelectionOverride(ft.first, ft.second)); changed = true
        }
        // Sous-titres activés lors d'une lecture précédente : même langue si possible.
        if (prefs.subsOn && current?.isLive != true) {
            var match: Pair<androidx.media3.common.TrackGroup, Int>? = null
            var first: Pair<androidx.media3.common.TrackGroup, Int>? = null
            for (g in tracks.groups) {
                if (g.type != C.TRACK_TYPE_TEXT) continue
                for (i in 0 until g.length) {
                    if (!g.isTrackSupported(i)) continue
                    val f = g.getTrackFormat(i)
                    if ((f.selectionFlags and C.SELECTION_FLAG_FORCED) != 0) continue
                    if (first == null) first = g.mediaTrackGroup to i
                    if (match == null && prefs.subsLang.isNotEmpty() && langKey(f).startsWith(prefs.subsLang.take(2))) match = g.mediaTrackGroup to i
                }
            }
            val pick = match ?: ft ?: first
            if (pick != null) {
                b.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
                b.setOverrideForType(TrackSelectionOverride(pick.first, pick.second)); changed = true
            }
        }
        if (changed) p.trackSelectionParameters = b.build()
    }

    private fun stopSharing(resume: Boolean) {
        handler.removeCallbacks(stateTick)
        val p = player
        val pos = p?.currentPosition ?: 0L
        p?.stop()
        MultiTvHost.listener = null
        MultiTvHost.stop()
        updateBadge()
        if (resume && p != null && current != null) {
            play(index, 0, if (current?.isLive == true) 0L else pos)
            showMessage(getString(R.string.header_multitv), "Partage arrêté.")
        }
    }

    private fun loadMsg(item: PlayItem, cache: RelayCache, path: String, pos: Long): JSONObject {
        val p = player
        return JSONObject().put("t", "load").put("id", cache.id).put("live", item.isLive).put("title", item.title)
            .put("path", path).put("pos", pos).put("playing", p?.isPlaying == true)
            .put("pwr", p?.playWhenReady ?: true).put("h", SystemClock.elapsedRealtime())
    }

    private fun openShared(item: PlayItem, pos: Long) {
        val p = player ?: return
        p.stop()
        MultiTvHost.currentCache()?.close() // une seule connexion au fournisseur à la fois
        val cache = RelayCache(File(cacheDir, "multitv.bin"), MultiTv.relayUrl(item), item.isLive)
        val path = "/media?id=${cache.id}&from=${if (item.isLive) cache.head() else 0}"
        MultiTvHost.setMedia(cache, loadMsg(item, cache, path, pos))
        val media = MediaItem.fromUri(MultiTvHost.localUrl(path))
        if (!item.isLive && pos > 0) p.setMediaItem(media, pos) else p.setMediaItem(media)
        p.prepare()
    }

    private fun newLiveEpoch() {
        val p = player ?: return
        val item = current ?: return
        val cache = MultiTvHost.currentCache() ?: return
        val path = "/media?id=${cache.id}&from=${cache.head()}"
        MultiTvHost.setMedia(cache, loadMsg(item, cache, path, 0))
        p.setMediaItem(MediaItem.fromUri(MultiTvHost.localUrl(path)))
        p.prepare()
    }

    private fun pushState() {
        if (!MultiTvHost.running) return
        val p = player ?: return
        val cache = MultiTvHost.currentCache() ?: return
        MultiTvHost.broadcast(
            JSONObject().put("t", "state").put("id", cache.id).put("pos", p.currentPosition)
                .put("playing", p.isPlaying).put("pwr", p.playWhenReady).put("h", SystemClock.elapsedRealtime())
        )
    }

    private fun releasePlayer() {
        player?.let {
            it.removeListener(listener)
            it.release()
            playerView.player = null
        }
        player = null
    }
}
