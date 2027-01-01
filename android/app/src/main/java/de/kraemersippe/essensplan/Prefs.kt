package de.kraemersippe.essensplan

import android.content.Context

/** Merkt sich die Adresse des selbst gehosteten Essensplan-Servers. */
object Prefs {
    private const val FILE = "essensplan"
    private const val KEY_URL = "server_url"

    private fun prefs(ctx: Context) = ctx.getSharedPreferences(FILE, Context.MODE_PRIVATE)

    /** Bis 1.2 ging es unverschluesselt; so eine gemerkte Adresse weicht der eingebauten. */
    fun serverUrl(ctx: Context): String? =
        prefs(ctx).getString(KEY_URL, null)?.takeIf { it.startsWith("https://", true) } ?: BuildConfig.SERVER

    fun setServerUrl(ctx: Context, url: String) {
        prefs(ctx).edit().putString(KEY_URL, url).apply()
    }

    /** "essensplan.example.de" wird zu "https://essensplan.example.de"; Slash am Ende faellt weg. */
    fun normalize(raw: String): String {
        val host = raw.trim().replace(Regex("^https?://", RegexOption.IGNORE_CASE), "").trimEnd('/')
        return if (host.isEmpty()) "" else "https://$host"
    }
}
