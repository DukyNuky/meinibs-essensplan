package de.kraemersippe.essensplan

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import androidx.appcompat.app.AlertDialog
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/**
 * Schaut in den GitHub-Releases des Repos nach einer neuen Version und oeffnet den
 * Download auf Wunsch im Browser. Das Repo ist oeffentlich, es wird kein Token gebraucht.
 *
 * Bewusst ohne eigene Installation: Eine App, die ihren Inhalt als Webseite laedt und
 * zugleich Apps installieren darf, haelt Play Protect fuer schaedlich.
 */
object Updater {

    private const val USER_AGENT = "Essensplan-Android"
    private val main = Handler(Looper.getMainLooper())

    /**
     * @param silent true beim App-Start: nur melden, wenn es wirklich ein Update gibt.
     */
    fun check(activity: Activity, silent: Boolean) {
        val waiting = if (silent) null else infoDialog(activity, activity.getString(R.string.update_checking))

        Thread {
            try {
                val api = "https://api.github.com/repos/${BuildConfig.UPDATE_REPO}/releases/latest"
                val release = JSONObject(httpGetText(api))
                val version = release.optString("tag_name").removePrefix("v").trim()
                val notes = release.optString("body").trim().take(400)
                val apkUrl = findApkAsset(release)

                main.post {
                    waiting?.dismiss()
                    if (activity.isFinishing) return@post
                    when {
                        version.isEmpty() || apkUrl == null ->
                            if (!silent) alert(activity, activity.getString(R.string.update_failed, "kein APK im Release"))
                        isNewer(version, BuildConfig.VERSION_NAME) ->
                            promptDownload(activity, version, notes, apkUrl)
                        !silent ->
                            alert(activity, activity.getString(R.string.update_none, BuildConfig.VERSION_NAME))
                    }
                }
            } catch (e: Exception) {
                main.post {
                    waiting?.dismiss()
                    if (!silent && !activity.isFinishing) {
                        alert(activity, activity.getString(R.string.update_failed, e.message ?: e.javaClass.simpleName))
                    }
                }
            }
        }.start()
    }

    private fun findApkAsset(release: JSONObject): String? {
        val assets = release.optJSONArray("assets") ?: return null
        for (i in 0 until assets.length()) {
            val asset = assets.optJSONObject(i) ?: continue
            if (asset.optString("name").endsWith(".apk", ignoreCase = true)) {
                return asset.optString("browser_download_url").ifEmpty { null }
            }
        }
        return null
    }

    private fun promptDownload(activity: Activity, version: String, notes: String, apkUrl: String) {
        AlertDialog.Builder(activity)
            .setTitle(R.string.update_title)
            .setMessage(activity.getString(R.string.update_body, version, BuildConfig.VERSION_NAME, notes))
            .setPositiveButton(R.string.update_download) { _, _ -> openDownload(activity, apkUrl) }
            .setNegativeButton(R.string.update_later, null)
            .show()
    }

    /** Laden und Installieren uebernimmt der Browser, die App selbst darf nichts installieren. */
    private fun openDownload(activity: Activity, apkUrl: String) {
        try {
            activity.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(apkUrl)))
        } catch (e: ActivityNotFoundException) {
            alert(activity, activity.getString(R.string.update_no_browser))
        }
    }

    private fun httpGetText(url: String): String {
        val conn = (URL(url).openConnection() as HttpURLConnection).apply {
            setRequestProperty("User-Agent", USER_AGENT)
            setRequestProperty("Accept", "application/vnd.github+json")
            connectTimeout = 10000
            readTimeout = 15000
        }
        try {
            if (conn.responseCode !in 200..299) throw IllegalStateException("HTTP ${conn.responseCode}")
            return conn.inputStream.bufferedReader().use { it.readText() }
        } finally {
            conn.disconnect()
        }
    }

    /** Vergleicht "1.2.10" mit "1.2.9" numerisch statt alphabetisch. */
    internal fun isNewer(remote: String, local: String): Boolean {
        val r = parts(remote)
        val l = parts(local)
        for (i in 0 until maxOf(r.size, l.size)) {
            val a = r.getOrElse(i) { 0 }
            val b = l.getOrElse(i) { 0 }
            if (a != b) return a > b
        }
        return false
    }

    private fun parts(version: String): List<Int> =
        version.split('.', '-', '+')
            .mapNotNull { chunk -> chunk.takeWhile { it.isDigit() }.toIntOrNull() }

    private fun infoDialog(activity: Activity, message: String): AlertDialog =
        AlertDialog.Builder(activity)
            .setMessage(message)
            .setCancelable(true)
            .show()

    private fun alert(activity: Activity, message: String) {
        AlertDialog.Builder(activity)
            .setMessage(message)
            .setPositiveButton(R.string.ok, null)
            .show()
    }
}
