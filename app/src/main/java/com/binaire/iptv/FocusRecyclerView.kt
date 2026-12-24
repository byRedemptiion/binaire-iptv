package com.binaire.iptv

import android.content.Context
import android.util.AttributeSet
import android.view.View
import androidx.recyclerview.widget.RecyclerView

/**
 * RecyclerView pour télécommande : quand on maintient une flèche pour défiler vite, l'élément suivant
 * n'est pas encore affiché et Android envoyait le focus vers un autre menu (catégories, en-tête…).
 * Ici, tant que la liste peut encore défiler dans ce sens, le focus reste dedans et la liste avance.
 */
class FocusRecyclerView @JvmOverloads constructor(
    context: Context, attrs: AttributeSet? = null, defStyle: Int = 0
) : RecyclerView(context, attrs, defStyle) {

    override fun focusSearch(focused: View?, direction: Int): View? {
        val found = super.focusSearch(focused, direction)
        if (focused == null || (found != null && isInside(found))) return found
        val (dx, dy) = when (direction) {
            View.FOCUS_DOWN -> 0 to 1
            View.FOCUS_UP -> 0 to -1
            View.FOCUS_RIGHT -> 1 to 0
            View.FOCUS_LEFT -> -1 to 0
            else -> return found
        }
        val canMore = if (dy != 0) canScrollVertically(dy) else canScrollHorizontally(dx)
        if (!canMore) return found // vraiment au bout : on peut sortir de la liste
        // L'élément suivant n'est pas encore là : on avance un peu et on garde le focus ici.
        val step = if (dy != 0) focused.height.coerceAtLeast(1) else focused.width.coerceAtLeast(1)
        scrollBy(dx * step, dy * step)
        return focused
    }

    private fun isInside(v: View): Boolean {
        var p: View? = v
        while (p != null) {
            if (p === this) return true
            p = p.parent as? View
        }
        return false
    }
}
