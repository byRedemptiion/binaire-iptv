package com.binaire.iptv

import android.content.Context
import android.util.AttributeSet
import android.view.KeyEvent
import android.view.View
import androidx.recyclerview.widget.GridLayoutManager
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView

/**
 * RecyclerView pour télécommande. Quand on maintient une flèche, l'élément suivant n'est pas encore
 * affiché : Android cherchait alors « le plus proche » ailleurs (catégories, début de la liste…).
 * Ici on intercepte la flèche AVANT Android : tant qu'il reste des éléments dans ce sens, c'est la liste
 * qui choisit l'élément suivant (en le faisant défiler si besoin). On ne sort qu'au vrai bord.
 */
class FocusRecyclerView @JvmOverloads constructor(
    context: Context, attrs: AttributeSet? = null, defStyle: Int = 0
) : RecyclerView(context, attrs, defStyle) {

    private var pendingTarget = -1
    private var tries = 0

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (event.action != KeyEvent.ACTION_DOWN) return super.dispatchKeyEvent(event)
        val dir = when (event.keyCode) {
            KeyEvent.KEYCODE_DPAD_DOWN -> View.FOCUS_DOWN
            KeyEvent.KEYCODE_DPAD_UP -> View.FOCUS_UP
            KeyEvent.KEYCODE_DPAD_RIGHT -> View.FOCUS_RIGHT
            KeyEvent.KEYCODE_DPAD_LEFT -> View.FOCUS_LEFT
            else -> return super.dispatchKeyEvent(event)
        }
        val lm = layoutManager as? LinearLayoutManager ?: return super.dispatchKeyEvent(event)
        val count = adapter?.itemCount ?: 0
        val focused = focusedChild ?: return super.dispatchKeyEvent(event)
        val pos = getChildAdapterPosition(focused)
        if (pos == NO_POSITION || count == 0) return super.dispatchKeyEvent(event)

        val vertical = lm.orientation == RecyclerView.VERTICAL
        val span = (lm as? GridLayoutManager)?.spanCount ?: 1
        val target: Int = when {
            vertical && dir == View.FOCUS_DOWN -> pos + span
            vertical && dir == View.FOCUS_UP -> pos - span
            !vertical && dir == View.FOCUS_RIGHT -> pos + span
            !vertical && dir == View.FOCUS_LEFT -> pos - span
            // Grille : gauche / droite dans la même ligne. Au bord droit, on reste ; au bord gauche, on peut sortir.
            span > 1 && vertical && dir == View.FOCUS_RIGHT ->
                if (pos % span == span - 1 || pos + 1 >= count) return true else pos + 1
            span > 1 && !vertical && dir == View.FOCUS_DOWN ->
                if (pos % span == span - 1 || pos + 1 >= count) return true else pos + 1
            else -> return super.dispatchKeyEvent(event) // perpendiculaire : liste parente / autre menu
        }
        if (target < 0) return super.dispatchKeyEvent(event) // vrai début : on peut sortir (en-tête, catégories)
        val t = if (target >= count) {
            // Dernière ligne incomplète d'une grille : on va au dernier élément, sinon on reste.
            if (span > 1 && pos / span < (count - 1) / span) count - 1 else return true
        } else target

        val holder = findViewHolderForAdapterPosition(t)
        if (holder != null && holder.itemView.isShown && isFullyInside(holder.itemView)) {
            // Élément déjà affiché : navigation normale (garde la colonne la plus proche dans les rangées imbriquées).
            return super.dispatchKeyEvent(event)
        }
        // Pas encore affiché (défilement rapide) : on fait défiler et on donne le focus nous-mêmes.
        pendingTarget = t
        tries = 0
        lm.scrollToPositionWithOffset(t, if (vertical) height / 3 else width / 3)
        post { focusPending() }
        return true
    }

    private fun focusPending() {
        val t = pendingTarget
        if (t < 0) return
        val h = findViewHolderForAdapterPosition(t)
        if (h == null) {
            // Le défilement n'est fait qu'à la prochaine image : on attend une image (16 ms), pas
            // un simple post qui pouvait tout épuiser avant (le focus partait alors au début).
            if (++tries < 30) postDelayed({ focusPending() }, 16) else pendingTarget = -1
            return
        }
        pendingTarget = -1
        h.itemView.requestFocus()
    }

    /**
     * Listes horizontales (catégories, rangées d'affiches) : l'élément choisi reste dans une zone
     * sûre, loin des bords. Sur beaucoup de TV le bord de l'image est rogné (overscan) : un élément
     * « visible » pour Android y était coupé, et la liste ne défilait plus.
     */
    override fun requestChildFocus(child: View?, focused: View?) {
        super.requestChildFocus(child, focused)
        val lm = layoutManager as? LinearLayoutManager ?: return
        if (child == null || lm.orientation != RecyclerView.HORIZONTAL || width == 0) return
        val margin = (width * 0.12f).toInt()
        val dx = when {
            child.right > width - margin -> child.right - (width - margin)
            child.left < margin && canScrollHorizontally(-1) -> child.left - margin
            else -> 0
        }
        if (dx != 0) {
            stopScroll()
            smoothScrollBy(dx, 0)
        }
    }

    private fun isFullyInside(v: View): Boolean =
        v.left >= 0 && v.top >= 0 && v.right <= width && v.bottom <= height
}
