package com.binaire.iptv

import android.content.Intent
import android.os.Bundle
import android.view.View
import android.widget.EditText
import android.widget.ImageView
import android.widget.TextView
import androidx.core.widget.doAfterTextChanged
import androidx.lifecycle.lifecycleScope
import androidx.recyclerview.widget.GridLayoutManager
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import coil.load
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.util.Locale

/** FILMS et SÉRIES : un titre à la une, des filtres et des rangées. */
class VodActivity : BaseActivity() {

    companion object {
        const val EXTRA_KIND = "kind"
        private const val MAX_ROW = 40
        private const val MAX_CATEGORY_ROWS = 40
        private const val MOSAIC_ALL = "__all"
        private const val MOSAIC_EXIT = "__exit"
        private const val MOSAIC_SORT = "__sort"
        private val YEAR = Regex("""(?<!\d)(19[3-9]\d|20[0-4]\d)(?!\d)""")
        private val SORTS = listOf(
            "default" to R.string.sort_default, "added" to R.string.sort_added, "az" to R.string.sort_az,
            "za" to R.string.sort_za, "year" to R.string.sort_year, "rating" to R.string.sort_rating
        )

        /** Infos détaillées déjà récupérées (partagées avec les fiches). */
        val vodInfoCache = HashMap<String, VodInfo>()
        val seriesInfoCache = HashMap<String, SeriesInfo>()
    }

    private lateinit var kind: Kind
    private lateinit var heroBg: ImageView
    private lateinit var heroTag: TextView
    private lateinit var heroTitle: TextView
    private lateinit var heroMeta: TextView
    private lateinit var heroPlot: TextView
    private lateinit var rvChips: RecyclerView
    private lateinit var rvMosaicCats: RecyclerView
    private lateinit var mosaicCatAdapter: CatAdapter
    private var mosaicCat = MOSAIC_ALL
    private var mosaicJob: Job? = null
    private lateinit var rvRows: RecyclerView
    private lateinit var tvEmpty: TextView
    private lateinit var search: EditText

    private lateinit var chipAdapter: ChipAdapter
    private lateinit var rowsAdapter: RowsAdapter
    private lateinit var gridAdapter: CardAdapter
    private lateinit var callbacks: CardCallbacks

    private var chipIds: List<String> = emptyList()
    private var heroJob: Job? = null
    private var searchJob: Job? = null
    private var heroKey: String? = null
    private var firstFocusDone = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (redirectIfNotReady()) return
        kind = if (intent.getStringExtra(EXTRA_KIND) == Kind.SERIES.name) Kind.SERIES else Kind.MOVIE
        setContentView(R.layout.activity_vod)
        applyBackground(findViewById(R.id.root))
        setupHeader(getString(if (kind == Kind.MOVIE) R.string.home_films else R.string.home_series))

        heroBg = findViewById(R.id.heroBg)
        heroTag = findViewById(R.id.heroTag)
        heroTitle = findViewById(R.id.heroTitle)
        heroMeta = findViewById(R.id.heroMeta)
        heroPlot = findViewById(R.id.heroPlot)
        rvChips = findViewById(R.id.rvChips)
        rvMosaicCats = findViewById(R.id.rvMosaicCats)
        rvRows = findViewById(R.id.rvRows)
        tvEmpty = findViewById(R.id.tvEmpty)
        search = findViewById(R.id.headerSearch)
        enableVoiceSearch(search)
        if (isShortScreen) {
            // Téléphone : toute la hauteur pour les rangées.
            findViewById<View>(R.id.heroBox).visibility = View.GONE
            heroBg.layoutParams.height = dp(140f)
        }

        search.visibility = View.VISIBLE
        search.hint = if (kind == Kind.MOVIE) getString(R.string.vod_search_movie) else getString(R.string.vod_search_series)
        search.background = BTheme.selector(this, 19f, BTheme.PANEL, BTheme.PANEL, accent, null, 2f)
        search.doAfterTextChanged {
            searchJob?.cancel()
            searchJob = lifecycleScope.launch {
                delay(300)
                refresh()
            }
        }

        SuggestController(
            accent, kind, search,
            findViewById(R.id.suggestBox), findViewById(R.id.suggestTitle), findViewById(R.id.suggestList),
            items = { Session.items(kind) },
            onPick = { open(cardFor(it)) }
        )

        callbacks = CardCallbacks(
            onFocus = { card -> card.item?.let { scheduleHero(it, card) } },
            onClick = ::open,
            onLongClick = ::toggleList
        )
        rowsAdapter = RowsAdapter(accent, callbacks)
        gridAdapter = CardAdapter(false, accent, callbacks)

        chipAdapter = ChipAdapter(accent) { i ->
            if (chipIds.getOrNull(i) == "__mosaic") {
                // Entrée en mosaïque : la catégorie choisie dans les puces est reprise à gauche.
                mosaicCat = chipIds.getOrNull(chipAdapter.selected)?.takeIf { it != "__home" } ?: MOSAIC_ALL
                setMosaic(true)
            } else if (i >= 0) {
                chipAdapter.select(i)
                refresh()
            }
        }
        rvChips.layoutManager = LinearLayoutManager(this, LinearLayoutManager.HORIZONTAL, false)
        rvChips.adapter = chipAdapter
        rvChips.itemAnimator = null

        val cats = Session.cats(kind)
        val counts = Session.items(kind).groupingBy { it.categoryId }.eachCount()
        val usedCats = cats.filter { (counts[it.id] ?: 0) > 0 }
        chipIds = listOf("__home", "__mosaic", "__list", "__new") + usedCats.map { it.id }
        catNames = usedCats.map { it.name }
        chipAdapter.submit(chipLabels(), 0)

        mosaicCatAdapter = CatAdapter(
            accent,
            onFocus = { row ->
                if (row.id == MOSAIC_EXIT || row.id == MOSAIC_SORT) return@CatAdapter
                mosaicJob?.cancel()
                mosaicJob = lifecycleScope.launch {
                    delay(350)
                    selectMosaicCat(row.id)
                }
            },
            onClick = { row ->
                mosaicJob?.cancel()
                if (row.id == MOSAIC_EXIT) { setMosaic(false); return@CatAdapter }
                if (row.id == MOSAIC_SORT) { pickSort(); return@CatAdapter }
                selectMosaicCat(row.id)
                rvRows.post { rvRows.getChildAt(0)?.findViewById<View>(R.id.card)?.requestFocus() }
            }
        )
        rvMosaicCats.layoutManager = LinearLayoutManager(this)
        rvMosaicCats.adapter = mosaicCatAdapter
        rvMosaicCats.itemAnimator = null

        rvRows.itemAnimator = null
        applyMosaicLayout()
        refresh()
        if (prefs.mosaic) focusMosaicCat()
    }

    // ---------- Mosaïque : catégories à gauche, affiches à droite ----------
    private fun setMosaic(on: Boolean) {
        prefs.mosaic = on
        chipAdapter.submit(chipLabels(), if (on) chipAdapter.selected else 0)
        rvRows.adapter = null // reconstruit les cases à la bonne taille
        applyMosaicLayout()
        refresh()
        if (on) focusMosaicCat()
        else rvChips.post { rvChips.getChildAt(0)?.requestFocus() }
    }

    /** Affiche ou cache la colonne des catégories, les puces et « À la une » selon le mode. */
    private fun applyMosaicLayout() {
        val on = prefs.mosaic
        rvMosaicCats.visibility = if (on) View.VISIBLE else View.GONE
        rvChips.visibility = if (on) View.GONE else View.VISIBLE
        findViewById<View>(R.id.heroBox).visibility = if (on || isShortScreen) View.GONE else View.VISIBLE
        if (on) buildMosaicCats()
    }

    private fun buildMosaicCats() {
        val all = Session.items(kind)
        val counts = all.groupingBy { it.categoryId }.eachCount()
        val rows = mutableListOf(
            CatRow(MOSAIC_EXIT, getString(R.string.mosaic_exit), -1),
            CatRow(MOSAIC_SORT, getString(R.string.sort_label, getString(sortLabel(prefs.mosaicSort))), -1),
            CatRow(MOSAIC_ALL, getString(R.string.mosaic_all), all.size),
            CatRow("__list", getString(R.string.vod_my_list), watch.myListIds(kind).size),
            CatRow("__new", "🆕 " + getString(R.string.vod_recent), all.count { it.added > 0 }.coerceAtMost(300))
        )
        for (c in Session.cats(kind)) {
            val n = counts[c.id] ?: 0
            if (n > 0) rows.add(CatRow(c.id, c.name, n))
        }
        if (rows.none { it.id == mosaicCat }) mosaicCat = MOSAIC_ALL
        mosaicCatAdapter.submit(rows, mosaicCat)
    }

    private fun sortLabel(key: String): Int = SORTS.firstOrNull { it.first == key }?.second ?: R.string.sort_default

    private fun pickSort() {
        val cur = SORTS.indexOfFirst { it.first == prefs.mosaicSort }.coerceAtLeast(0)
        androidx.appcompat.app.AlertDialog.Builder(this)
            .setTitle(R.string.sort_title)
            .setSingleChoiceItems(SORTS.map { getString(it.second) }.toTypedArray(), cur) { d, w ->
                prefs.mosaicSort = SORTS[w].first
                d.dismiss()
                buildMosaicCats()
                refresh()
                focusMosaicCat()
            }
            .show()
    }

    /** Applique le tri choisi à la mosaïque. */
    private fun sorted(list: List<Item>): List<Item> = when (prefs.mosaicSort) {
        "added" -> list.sortedByDescending { it.added }
        "az" -> list.sortedWith(compareBy(java.text.Collator.getInstance(Txt.locale()).apply { strength = java.text.Collator.PRIMARY }) { it.name })
        "za" -> list.sortedWith(compareByDescending(java.text.Collator.getInstance(Txt.locale()).apply { strength = java.text.Collator.PRIMARY }) { it.name })
        "year" -> list.sortedByDescending { yearOf(it.name) }
        "rating" -> list.sortedByDescending { it.rating ?: -1.0 }
        else -> list
    }

    private fun yearOf(name: String): Int =
        YEAR.findAll(name).lastOrNull()?.value?.toIntOrNull() ?: 0

    private fun selectMosaicCat(id: String) {
        if (id == mosaicCat) return
        mosaicCat = id
        mosaicCatAdapter.select(id)
        refresh()
    }

    private fun focusMosaicCat() {
        rvMosaicCats.post {
            val i = mosaicCatAdapter.rows.indexOfFirst { it.id == mosaicCat }.coerceAtLeast(0)
            rvMosaicCats.scrollToPosition(i)
            rvMosaicCats.post { rvMosaicCats.findViewHolderForAdapterPosition(i)?.itemView?.requestFocus() }
        }
    }

    override fun onResume() {
        super.onResume()
        // Retour d'une fiche ou du lecteur : « Reprendre » et « Ma liste » ont pu changer.
        if (::rowsAdapter.isInitialized && firstFocusDone) refresh(keepFocus = true)
    }

    private var catNames: List<String> = emptyList()
    private fun chipLabels() = listOf(getString(R.string.vod_home),
        getString(R.string.vod_mosaic) + if (prefs.mosaic) "  ✓" else "",
        getString(R.string.vod_my_list), "🆕 " + getString(R.string.vod_recent)) + catNames

    private fun currentChip(): String =
        if (prefs.mosaic) (if (mosaicCat == MOSAIC_ALL) "__home" else mosaicCat)
        else chipIds.getOrElse(chipAdapter.selected) { "__home" }

    private fun refresh(keepFocus: Boolean = false) {
        val all = Session.items(kind)
        val q = search.text.toString().trim()
        val chip = currentChip()

        if (q.isNotEmpty() || chip != "__home" || prefs.mosaic) {
            val list = when {
                q.isNotEmpty() -> all.filter { it.name.contains(q, ignoreCase = true) }
                chip == "__list" -> {
                    val ids = watch.myListIds(kind)
                    all.filter { it.id in ids }
                }
                chip == "__new" -> all.filter { it.added > 0 }.sortedByDescending { it.added }.take(300)
                chip == "__home" -> all // Mosaïque : tout le catalogue d'un coup
                else -> all.filter { it.categoryId == chip }
            }
            showGrid((if (prefs.mosaic) sorted(list) else list).map(::cardFor))
            if (list.isEmpty()) {
                tvEmpty.visibility = View.VISIBLE
                tvEmpty.text = if (chip == "__list" && q.isEmpty())
                    getString(R.string.vod_mylist_empty)
                else getString(R.string.vod_no_result)
            } else tvEmpty.visibility = View.GONE
            list.firstOrNull()?.let { if (!keepFocus) scheduleHero(it, null, 0) }
            return
        }

        tvEmpty.visibility = View.GONE
        val rows = buildHomeRows(all)
        if (rvRows.adapter !== rowsAdapter) {
            rvRows.layoutManager = LinearLayoutManager(this)
            rvRows.adapter = rowsAdapter
        }
        rowsAdapter.submit(rows)
        if (!keepFocus) {
            val featured = rows.firstOrNull { !it.wide }?.cards?.firstOrNull()?.item ?: all.firstOrNull()
            if (featured != null) scheduleHero(featured, null, 0)
        }
        if (!firstFocusDone) {
            firstFocusDone = true
            rvRows.post {
                val row = rvRows.findViewHolderForAdapterPosition(0) as? RowsAdapter.VH
                if (row != null) {
                    val list = row.list
                    list.post { list.getChildAt(0)?.findViewById<View>(R.id.card)?.requestFocus() }
                }
            }
        }
    }

    private fun showGrid(cards: List<Card>) {
        if (rvRows.adapter !== gridAdapter) {
            val dm = resources.displayMetrics
            val span = if (prefs.mosaic) (if (dm.widthPixels / dm.density >= 900) 6 else 3)
                else ((dm.widthPixels - dp(64f)) / dp(122f)).coerceIn(3, 10)
            // Nouvel adaptateur : les cases déjà créées gardent leur taille.
            gridAdapter = CardAdapter(false, accent, callbacks).also {
                // Largeur calculée (marge gauche 32 dp + colonne des catégories 190 dp + 12 dp) : la colonne
                // vient d'apparaître, la largeur réelle de la grille n'est pas encore mesurée.
                it.mosaicCell = if (prefs.mosaic) (dm.widthPixels - dp(32f + 190f + 12f + 8f)) / span else 0
            }
            rvRows.layoutManager = GridLayoutManager(this, span)
            rvRows.adapter = gridAdapter
        }
        gridAdapter.submit(cards)
        rvRows.scrollToPosition(0)
    }

    private fun buildHomeRows(all: List<Item>): List<Row> {
        val rows = mutableListOf<Row>()
        val byId = all.associateBy { it.id }

        if (kind == Kind.MOVIE) {
            val resumes = watch.movieResumes().filter { it.progress < 0.95f }
            if (resumes.isNotEmpty()) rows.add(Row(getString(R.string.vod_resume), resumes.mapNotNull { r ->
                val item = byId[r.meta.contentId] ?: return@mapNotNull null
                Card(
                    key = "resume:" + r.meta.key, item = item, title = item.name, image = item.icon,
                    sub = getString(R.string.vod_remaining, formatMinutes(r.remainingMin)), progress = r.progress, payload = r
                )
            }, wide = true))
        } else {
            val resumes = watch.episodeResumes()
            if (resumes.isNotEmpty()) rows.add(Row(getString(R.string.vod_episodes_follow), resumes.mapNotNull { r ->
                val item = byId[r.meta.contentId] ?: return@mapNotNull null
                val label = getString(R.string.ep_short, r.meta.season ?: "?", r.meta.episode ?: "?")
                Card(
                    key = "resume:" + r.meta.key, item = item, title = item.name, image = item.icon,
                    sub = if (r.progress >= 0.95f) getString(R.string.vod_seen_next, label) else getString(R.string.vod_label_remaining, label, formatMinutes(r.remainingMin)),
                    progress = r.progress, payload = r
                )
            }, wide = true))
        }

        val myList = watch.myListIds(kind)
        if (myList.isNotEmpty()) rows.add(Row(getString(R.string.vod_my_list), all.filter { it.id in myList }.take(MAX_ROW).map(::cardFor)))

        val recent = all.filter { it.added > 0 }.sortedByDescending { it.added }.take(MAX_ROW)
        if (recent.isNotEmpty()) rows.add(Row(getString(R.string.vod_recent), recent.map(::cardFor)))

        val top = all.filter { (it.rating ?: 0.0) > 0 }.sortedByDescending { it.rating }.take(MAX_ROW)
        if (top.size >= 5) rows.add(Row(getString(R.string.vod_top_rated), top.map(::cardFor)))

        val byCat = all.groupBy { it.categoryId }
        for (c in Session.cats(kind).take(MAX_CATEGORY_ROWS)) {
            val items = byCat[c.id] ?: continue
            rows.add(Row(c.name, items.take(MAX_ROW).map(::cardFor)))
        }
        return rows
    }

    private fun cardFor(item: Item) = Card(key = item.id, item = item, title = item.name, image = item.icon)

    private fun formatMinutes(min: Long): String = if (min >= 60) "${min / 60} h ${String.format(Locale.ROOT, "%02d", min % 60)}" else "$min min"

    // ---------- À la une ----------
    private fun scheduleHero(item: Item, card: Card?, delayMs: Long = 450) {
        heroJob?.cancel()
        heroJob = lifecycleScope.launch {
            delay(delayMs)
            showHero(item, card)
        }
    }

    private suspend fun showHero(item: Item, card: Card?) {
        val key = item.kind.name + item.id
        val changed = heroKey != key
        heroKey = key
        heroTag.text = when {
            card?.payload is WatchStore.Resume -> getString(R.string.hero_resume)
            item.added > 0 && System.currentTimeMillis() / 1000 - item.added < 14 * 86400 -> getString(R.string.hero_new)
            else -> if (kind == Kind.MOVIE) getString(R.string.hero_movie) else getString(R.string.vod_series_badge)
        }
        heroTitle.text = item.name
        if (changed) {
            heroMeta.text = item.rating?.let { "★ " + formatRating(it) }.orEmpty()
            heroPlot.text = ""
        }

        try {
            if (kind == Kind.MOVIE) {
                val info = vodInfoCache[item.id] ?: withContext(Dispatchers.IO) { client.vodInfo(item.id) }.also { vodInfoCache[item.id] = it }
                if (heroKey != key) return
                heroMeta.text = listOfNotNull(info.year, info.duration?.let(::shortDuration), info.genre?.let(::firstGenres),
                    (info.rating ?: item.rating)?.let { "★ " + formatRating(it) }).joinToString("   ·   ")
                heroPlot.text = info.plot.orEmpty()
                loadBackdrop(info.backdrop ?: info.poster ?: item.icon, changed)
            } else {
                val info = seriesInfoCache[item.id] ?: withContext(Dispatchers.IO) { client.seriesInfo(item.id) }.also { seriesInfoCache[item.id] = it }
                if (heroKey != key) return
                val seasons = info.seasons.size
                heroMeta.text = listOfNotNull(info.year, if (seasons > 0) getString(if (seasons > 1) R.string.season_many else R.string.season_one, seasons) else null,
                    info.genre?.let(::firstGenres), (info.rating ?: item.rating)?.let { "★ " + formatRating(it) }).joinToString("   ·   ")
                heroPlot.text = info.plot.orEmpty()
                loadBackdrop(info.backdrop ?: info.cover ?: item.icon, changed)
            }
        } catch (e: Exception) {
            if (e is kotlinx.coroutines.CancellationException) throw e
            if (heroKey == key) loadBackdrop(item.icon, changed)
        }
    }

    private fun loadBackdrop(url: String?, changed: Boolean) {
        if (!changed && heroBg.drawable != null) return
        heroBg.load(url) { crossfade(300) }
    }

    // ---------- Actions ----------
    private fun open(card: Card) {
        val item = card.item ?: return
        if (kind == Kind.MOVIE) {
            startActivity(Intent(this, MovieDetailActivity::class.java).putExtra(MovieDetailActivity.EXTRA_ID, item.id))
        } else {
            startActivity(Intent(this, SeriesDetailActivity::class.java).putExtra(SeriesDetailActivity.EXTRA_ID, item.id))
        }
    }

    private fun toggleList(card: Card) {
        // Appui long sur une carte « Reprendre » / « Épisodes à suivre » : la retirer de la liste en cours.
        if (card.key.startsWith("resume:")) {
            val metaKey = card.key.removePrefix("resume:")
            androidx.appcompat.app.AlertDialog.Builder(this)
                .setTitle(getString(R.string.vod_remove_resume))
                .setMessage(getString(R.string.vod_remove_resume_q, card.title))
                .setPositiveButton(getString(R.string.common_remove)) { _, _ ->
                    watch.remove(metaKey)
                    toast(getString(R.string.vod_removed_resume))
                    refresh(keepFocus = true)
                }
                .setNegativeButton(getString(R.string.common_cancel), null)
                .show()
            return
        }
        val item = card.item ?: return
        val added = watch.toggleMyList(kind, item.id)
        toast(if (added) getString(R.string.vod_added_list, item.name) else getString(R.string.vod_removed_list, item.name))
        if (currentChip() == "__list") refresh(keepFocus = true)
    }
}

internal fun formatRating(r: Double): String {
    val v = if (r > 10) r / 10 else r
    return String.format(Txt.locale(), "%.1f", v)
}

internal fun firstGenres(g: String): String =
    g.split(',', '/', '|').map { it.trim() }.filter { it.isNotEmpty() }.take(2).joinToString(", ")

/** « 01:52:10 » ou « 112 min » → « 1 h 52 ». */
internal fun shortDuration(d: String): String {
    val parts = d.split(":").mapNotNull { it.trim().toIntOrNull() }
    val minutes = when {
        parts.size >= 2 -> parts[0] * 60 + parts[1]
        else -> d.filter(Char::isDigit).toIntOrNull() ?: return d
    }
    return if (minutes >= 60) "${minutes / 60} h ${String.format(Locale.ROOT, "%02d", minutes % 60)}" else "$minutes min"
}
