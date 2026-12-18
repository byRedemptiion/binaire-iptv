package com.binaire.iptv

import android.content.Intent
import android.graphics.Typeface
import android.os.Bundle
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.CheckBox
import android.widget.LinearLayout
import android.widget.TextView
import androidx.appcompat.app.AlertDialog
import androidx.lifecycle.lifecycleScope
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import java.util.concurrent.ConcurrentHashMap

/**
 * Guide des programmes en grille : une ligne par chaîne, une fenêtre de quelques heures
 * qu'on fait avancer / reculer d'une heure. Un programme à venir peut être mis en rappel.
 */
class GuideActivity : BaseActivity() {
    companion object {
        /** Chaînes à afficher (la catégorie ouverte dans « TV »). */
        var channels: List<Item> = emptyList()
        private const val HOUR = 3600L
    }

    private lateinit var rv: RecyclerView
    private lateinit var timeBar: LinearLayout
    private val epg = ConcurrentHashMap<String, List<EpgEntry>>()
    private val loading = HashSet<String>()
    private val gate = Semaphore(4)
    private var winStart = 0L
    private val winHours get() = if (isShortScreen) 2 else 3
    private val nameW get() = dp(if (isShortScreen) 120f else 190f)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (redirectIfNotReady()) return
        setContentView(R.layout.activity_guide)
        applyBackground(findViewById(R.id.root))
        setupHeader(getString(R.string.guide_title))
        rv = findViewById(R.id.rvGuide)
        timeBar = findViewById(R.id.timeBar)
        val now = System.currentTimeMillis() / 1000
        winStart = now - now % 1800 // demi-heure en cours
        rv.layoutManager = LinearLayoutManager(this)
        rv.adapter = Adapter()
        rv.itemAnimator = null
        if (channels.isEmpty()) {
            findViewById<TextView>(R.id.guideEmpty).apply { visibility = View.VISIBLE; text = getString(R.string.guide_empty) }
        }
        buildTimeBar()
    }

    private fun buildTimeBar() {
        timeBar.removeAllViews()
        fun btn(text: String, onClick: () -> Unit) = TextView(this).apply {
            this.text = text
            setTextColor(BTheme.WHITE); textSize = 13f; typeface = Typeface.DEFAULT_BOLD
            gravity = Gravity.CENTER; isFocusable = true; isClickable = true
            setPadding(dp(12f), 0, dp(12f), 0)
            background = BTheme.selector(this@GuideActivity, 16f, BTheme.PANEL, accent, BTheme.WHITE, null, 2f)
            setOnClickListener { onClick() }
        }
        timeBar.addView(btn("◀  −1 h") { shift(-1) }, LinearLayout.LayoutParams(nameW, dp(34f)))
        val labels = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        val slots = winHours * 2
        for (i in 0 until slots) {
            labels.addView(TextView(this).apply {
                text = EpgCache.time(winStart + i * 1800)
                setTextColor(0xFFB8C0CC.toInt()); textSize = 12f
                setPadding(dp(8f), 0, 0, 0)
            }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        }
        timeBar.addView(labels, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        timeBar.addView(btn("+1 h  ▶") { shift(1) }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(34f)))
    }

    private fun shift(h: Int) {
        val now = System.currentTimeMillis() / 1000
        winStart = (winStart + h * HOUR).coerceIn(now - now % 1800 - 2 * HOUR, now + 24 * HOUR)
        buildTimeBar()
        rv.adapter?.notifyDataSetChanged()
    }

    private fun load(item: Item, pos: Int) {
        if (epg.containsKey(item.id) || !loading.add(item.id)) return
        val c = Session.client ?: return
        lifecycleScope.launch {
            val list = gate.withPermit { withContext(Dispatchers.IO) { runCatching { c.shortEpg(item.id, 30) }.getOrDefault(emptyList()) } }
            epg[item.id] = list
            loading.remove(item.id)
            rv.adapter?.notifyItemChanged(pos)
        }
    }

    private inner class Adapter : RecyclerView.Adapter<Adapter.VH>() {
        inner class VH(val row: LinearLayout) : RecyclerView.ViewHolder(row)

        override fun getItemCount() = channels.size

        override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): VH {
            val row = LinearLayout(parent.context).apply {
                orientation = LinearLayout.HORIZONTAL
                layoutParams = RecyclerView.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(56f)).apply { bottomMargin = dp(4f) }
            }
            return VH(row)
        }

        override fun onBindViewHolder(h: VH, pos: Int) {
            val item = channels[pos]
            val row = h.row
            row.removeAllViews()
            row.addView(TextView(this@GuideActivity).apply {
                text = item.name
                setTextColor(BTheme.WHITE); textSize = 13f; typeface = Typeface.DEFAULT_BOLD
                maxLines = 2; ellipsize = TextUtils.TruncateAt.END
                gravity = Gravity.CENTER_VERTICAL
                setPadding(dp(10f), 0, dp(8f), 0)
                isFocusable = true; isClickable = true
                background = BTheme.selector(this@GuideActivity, 10f, BTheme.PANEL, accent, BTheme.WHITE, null, 2f)
                setOnClickListener { watch(item) }
            }, LinearLayout.LayoutParams(nameW, ViewGroup.LayoutParams.MATCH_PARENT).apply { marginEnd = dp(4f) })

            val cells = LinearLayout(this@GuideActivity).apply { orientation = LinearLayout.HORIZONTAL }
            row.addView(cells, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f))
            val list = epg[item.id]
            if (list == null) { load(item, pos); addFiller(cells, winHours * HOUR, getString(R.string.guide_loading)); return }
            val winEnd = winStart + winHours * HOUR
            val now = System.currentTimeMillis() / 1000
            var cursor = winStart
            for (e in list.sortedBy { it.start }) {
                if (e.end <= winStart || e.start >= winEnd || e.end <= e.start) continue
                val s = maxOf(e.start, winStart); val en = minOf(e.end, winEnd)
                if (s > cursor) addFiller(cells, s - cursor, "")
                val live = e.start <= now && now < e.end
                val reminded = Reminders.has(this@GuideActivity, item.id, e.start)
                cells.addView(TextView(this@GuideActivity).apply {
                    text = (if (reminded) "🔔 " else "") + e.title + "\n" + EpgCache.time(e.start) + "–" + EpgCache.time(e.end)
                    setTextColor(if (e.end < now) 0xFF8A93A0.toInt() else BTheme.WHITE)
                    textSize = 12f; maxLines = 2; ellipsize = TextUtils.TruncateAt.END
                    gravity = Gravity.CENTER_VERTICAL
                    setPadding(dp(8f), 0, dp(6f), 0)
                    isFocusable = true; isClickable = true
                    val base = if (live) BTheme.soft(accent) else 0x8C1A1D27.toInt()
                    background = BTheme.selector(this@GuideActivity, 8f, base, accent, BTheme.WHITE, null, 2f)
                    setOnClickListener { program(item, e) }
                }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, (en - s).toFloat()).apply { marginEnd = dp(3f) })
                cursor = en
            }
            if (cursor < winEnd) addFiller(cells, winEnd - cursor, if (cursor == winStart) getString(R.string.guide_no_epg) else "")
        }

        private fun addFiller(cells: LinearLayout, secs: Long, label: String) {
            cells.addView(TextView(this@GuideActivity).apply {
                text = label; setTextColor(0xFF8A93A0.toInt()); textSize = 12f
                gravity = Gravity.CENTER_VERTICAL; setPadding(dp(8f), 0, 0, 0)
            }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, secs.toFloat()))
        }
    }

    private fun watch(item: Item) {
        val c = Session.client ?: return
        Session.playlist = channels.map { Session.livePlayItem(c, it, prefs.autoFallback) }
        Session.playIndex = channels.indexOfFirst { it.id == item.id }.coerceAtLeast(0)
        startActivity(Intent(this, PlayerActivity::class.java))
    }

    private fun program(item: Item, e: EpgEntry) {
        val now = System.currentTimeMillis() / 1000
        val msg = item.name + " · " + EpgCache.time(e.start) + "–" + EpgCache.time(e.end) +
            (if (e.description.isNotBlank()) "\n\n" + e.description else "")
        val b = AlertDialog.Builder(this).setTitle(e.title).setMessage(msg)
        when {
            e.start <= now && now < e.end -> b.setPositiveButton(getString(R.string.guide_watch)) { _, _ -> watch(item) }
            e.start > now && Reminders.has(this, item.id, e.start) ->
                b.setPositiveButton(getString(R.string.guide_remind_cancel)) { _, _ ->
                    Reminders.remove(this, item.id, e.start); toast(getString(R.string.guide_remind_removed)); rv.adapter?.notifyDataSetChanged()
                }
            e.start > now -> {
                val box = CheckBox(this).apply {
                    text = getString(R.string.guide_remind_phone); isChecked = true; setTextColor(BTheme.WHITE)
                    setPadding(dp(8f), dp(4f), 0, dp(4f))
                }
                b.setView(LinearLayout(this).apply { setPadding(dp(20f), dp(6f), dp(20f), 0); addView(box) })
                b.setPositiveButton(getString(R.string.guide_remind)) { _, _ ->
                    Reminders.add(this, item.name, item.id, e, box.isChecked)
                    toast(getString(R.string.guide_remind_added, EpgCache.time(e.start)))
                    rv.adapter?.notifyDataSetChanged()
                    askNotificationPermission()
                }
            }
        }
        b.setNegativeButton(getString(R.string.common_close), null).show()
    }

    private fun askNotificationPermission() {
        if (android.os.Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED)
            runCatching { requestPermissions(arrayOf(android.Manifest.permission.POST_NOTIFICATIONS), 8) }
    }
}
