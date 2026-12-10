package com.meistro.stagemind.remote

import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.pm.ApplicationInfo
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.HapticFeedbackConstants
import android.view.KeyEvent
import android.view.View
import android.view.WindowInsets
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import java.net.HttpURLConnection
import java.net.URL
import android.widget.Button
import android.widget.EditText
import android.widget.Switch
import android.widget.TextView
import android.widget.Toast

/**
 * StageMind Remote — a native shell around StageMind's own /remote page.
 *
 * The server stays the single source of truth: pairing, the revision check,
 * the STOP latch and every button all live in the web remote that ships with
 * the server. This app adds only what a browser tab can't do well:
 *
 *  - hardware volume keys as Next / Previous (no repeat on hold, never STOP)
 *  - the screen stays on while the remote is showing
 *  - plain-HTTP LAN works without the HTTPS that PWA install would need
 *  - a remembered server address and "forget pairing" that clears the cookie
 *    locally. NOTE: this only forgets the phone. It does not revoke the server
 *    session, so a copied cookie would stay valid until its TTL. The web
 *    Unpair button (POST /api/remote/unpair) is the one that revokes.
 *  - navigation locked to the StageMind host you entered
 */
class MainActivity : Activity() {

    private lateinit var web: WebView
    private lateinit var setup: View
    private lateinit var hostField: EditText
    private lateinit var message: TextView
    private lateinit var volumeSwitch: Switch
    private lateinit var swapSwitch: Switch

    private val prefs by lazy { getSharedPreferences("stagemind", Context.MODE_PRIVATE) }

    /** Normalised base URL, e.g. http://192.168.1.20:3000 — null until set. */
    private var baseUrl: String? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        web = findViewById(R.id.web)
        setup = findViewById(R.id.setup)
        hostField = findViewById(R.id.host)
        message = findViewById(R.id.message)
        volumeSwitch = findViewById(R.id.volumeKeys)
        swapSwitch = findViewById(R.id.swapKeys)

        applyInsets()
        configureWebView()

        volumeSwitch.isChecked = prefs.getBoolean(KEY_VOLUME, true)
        swapSwitch.isChecked = prefs.getBoolean(KEY_SWAP, false)
        volumeSwitch.setOnCheckedChangeListener { _, on -> prefs.edit().putBoolean(KEY_VOLUME, on).apply() }
        swapSwitch.setOnCheckedChangeListener { _, on -> prefs.edit().putBoolean(KEY_SWAP, on).apply() }

        findViewById<Button>(R.id.connect).setOnClickListener { connectFromField() }
        hostField.setOnEditorActionListener { _, actionId, _ ->
            if (actionId == EditorInfo.IME_ACTION_GO) {
                connectFromField(); true
            } else false
        }

        val saved = prefs.getString(KEY_BASE, null)
        if (saved != null) {
            hostField.setText(displayHost(saved))
            open(saved)
        } else {
            showSetup(null)
        }
    }

    // ---------------------------------------------------------------- setup

    private fun connectFromField() {
        val base = normalise(hostField.text.toString())
        if (base == null) {
            showSetup("That doesn't look like an address. Try 192.168.1.20:3000")
            return
        }
        prefs.edit().putString(KEY_BASE, base).apply()
        hideKeyboard()
        open(base)
    }

    private fun showSetup(error: String?) {
        window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        web.visibility = View.GONE
        setup.visibility = View.VISIBLE
        if (error != null) {
            message.text = error
            message.setTextColor(getColor(R.color.warn))
        } else {
            message.text = "Enter the address of the laptop running StageMind (npm run stage:lan)."
            message.setTextColor(getColor(R.color.dim))
        }
        prefs.getString(KEY_BASE, null)?.let { if (hostField.text.isBlank()) hostField.setText(displayHost(it)) }
    }

    private fun open(base: String) {
        baseUrl = base
        setup.visibility = View.GONE
        web.visibility = View.VISIBLE
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        web.loadUrl("$base/remote")
    }

    // -------------------------------------------------------------- webview

    @SuppressLint("SetJavaScriptEnabled")
    private fun configureWebView() {
        val debuggable = (applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0
        WebView.setWebContentsDebuggingEnabled(debuggable)

        CookieManager.getInstance().setAcceptCookie(true)

        web.setBackgroundColor(getColor(R.color.bg))
        web.isHapticFeedbackEnabled = true
        with(web.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            cacheMode = WebSettings.LOAD_DEFAULT
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
            allowFileAccess = false
            allowContentAccess = false
            mediaPlaybackRequiresUserGesture = true
        }
        web.addJavascriptInterface(Bridge(), "StageMindApp")
        web.webChromeClient = WebChromeClient()
        web.webViewClient = object : WebViewClient() {

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                // Stay on the StageMind host. Anything else is refused, not opened.
                return !sameOrigin(request.url)
            }

            override fun onPageFinished(view: WebView, url: String) {
                // The page's Unpair button is NOT intercepted here any more.
                //
                // It used to be, via HOOK_UNPAIR_JS, which replaced the page's
                // own handler with a LOCAL cookie purge. That meant the button
                // and the app menu reached different outcomes for the same
                // request, and the button -- the one labelled "Unpair" -- was
                // the one that only pretended to. The page posts
                // /api/remote/unpair itself and reports the real answer, so the
                // correct action for the app is to leave it alone.
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame) {
                    showSetup("Couldn't reach ${displayHost(baseUrl ?: "")} — ${error.description}.\n" +
                        "Is StageMind running with npm run stage:lan, and is this phone on the same Wi-Fi?")
                }
            }

            override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
                if (request.isForMainFrame && response.statusCode >= 400) {
                    showSetup("${displayHost(baseUrl ?: "")} answered ${response.statusCode}. " +
                        "Is that the StageMind laptop and port?")
                }
            }
        }
    }

    private fun sameOrigin(uri: Uri): Boolean {
        val base = Uri.parse(baseUrl ?: return false)
        return uri.scheme == base.scheme && uri.host == base.host && effectivePort(uri) == effectivePort(base)
    }

    private fun effectivePort(u: Uri): Int =
        if (u.port != -1) u.port else if (u.scheme == "https") 443 else 80

    private inner class Bridge {
        @JavascriptInterface
        fun forgetPairing() {
            runOnUiThread { forgetPairing(reload = false) }
        }
    }

    /**
     * Forget the pairing, and do it on the SERVER.
     *
     * The previous version called removeAllCookies() and nothing else. It told
     * the operator "Pairing forgotten" while the server session stayed valid
     * until its TTL -- so a phone that looked unpaired was still a working
     * director to anything holding that cookie. A local flag was reported as a
     * revoked credential, which is the one kind of lie a security control must
     * never tell.
     *
     * Order matters and is not negotiable:
     *   1. POST /api/remote/unpair and WAIT for the server to say yes;
     *   2. only then clear cookies;
     *   3. only then claim success.
     * If the server refuses or the network fails, we say so, keep the session
     * usable, and do NOT purge the cookie -- purging on a failed revoke would
     * leave a live server session that nobody can reach to revoke, which is
     * strictly worse than not having started.
     */
    private fun forgetPairing(reload: Boolean) {
        val base = prefs.getString(KEY_BASE, null)
        if (base == null) {
            // Nothing configured: what was there to forget? Say that.
            Toast.makeText(this, "No server is configured on this phone.", Toast.LENGTH_SHORT).show()
            return
        }
        Toast.makeText(this, "Unpairing\u2026", Toast.LENGTH_SHORT).show()

        // No third-party HTTP client here on purpose (see build.gradle.kts): the
        // app carries zero dependencies for show night. HttpURLConnection in a
        // worker thread is all this needs.
        Thread {
            var status = -1
            var failure: String? = null
            try {
                val url = URL(base.trimEnd('/') + "/api/remote/unpair")
                val conn = url.openConnection() as HttpURLConnection
                conn.requestMethod = "POST"
                conn.connectTimeout = 8000
                conn.readTimeout = 8000
                conn.doOutput = true
                conn.setRequestProperty("Content-Type", "application/json")
                // The server checks Origin on state-changing routes; a phone has
                // no browser Origin, so we present the server's own origin, the
                // same value a same-origin page would send.
                conn.setRequestProperty("Origin", base.trimEnd('/'))
                conn.outputStream.use { it.write("{}".toByteArray()) }
                status = conn.responseCode
                conn.disconnect()
            } catch (e: Exception) {
                failure = e.message ?: e.javaClass.simpleName
            }

            runOnUiThread {
                if (failure != null) {
                    // Honest failure. The cookie STAYS, because the server session
                    // still exists and this phone is the only thing that can revoke it.
                    Toast.makeText(
                        this,
                        "Could not reach the server, so the pairing was NOT revoked. It is still active.",
                        Toast.LENGTH_LONG,
                    ).show()
                    if (reload) web.reload()
                    return@runOnUiThread
                }
                if (status !in 200..299) {
                    Toast.makeText(
                        this,
                        "The server refused to unpair (HTTP $status). The pairing is still active.",
                        Toast.LENGTH_LONG,
                    ).show()
                    if (reload) web.reload()
                    return@runOnUiThread
                }
                // The server has actually revoked the session. NOW the cookie is
                // dead weight, and clearing it is honest.
                CookieManager.getInstance().removeAllCookies {
                    CookieManager.getInstance().flush()
                    runOnUiThread {
                        Toast.makeText(
                            this,
                            "Unpaired. This phone can no longer drive the stage.",
                            Toast.LENGTH_SHORT,
                        ).show()
                        if (reload) web.reload()
                    }
                }
            }
        }.start()
    }

    // ----------------------------------------------------------- volume keys

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        val code = event.keyCode
        val isVolume = code == KeyEvent.KEYCODE_VOLUME_UP || code == KeyEvent.KEYCODE_VOLUME_DOWN
        if (!isVolume || web.visibility != View.VISIBLE || !volumeSwitch.isChecked) {
            return super.dispatchKeyEvent(event)
        }
        // Consume both down and up so the system volume panel never appears.
        if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) {
            val upIsNext = swapSwitch.isChecked
            val next = (code == KeyEvent.KEYCODE_VOLUME_DOWN) != upIsNext
            press(if (next) "next" else "previous")
        }
        return true
    }

    /** Clicks the page's own button so the revision check and status line all apply. */
    private fun press(which: String) {
        web.evaluateJavascript(pressJs(which)) { raw ->
            when (raw?.trim('"')) {
                "ok" -> haptic(true)
                "nopair" -> {
                    haptic(false)
                    Toast.makeText(this, "Pair this phone first", Toast.LENGTH_SHORT).show()
                }
                "disabled" -> {
                    haptic(false)
                    Toast.makeText(this, if (which == "next") "Next is unavailable right now" else "Already at the first slide, or stage is stopped", Toast.LENGTH_SHORT).show()
                }
                else -> haptic(false)
            }
        }
    }

    private fun haptic(ok: Boolean) {
        val c = if (Build.VERSION.SDK_INT >= 30) {
            if (ok) HapticFeedbackConstants.CONFIRM else HapticFeedbackConstants.REJECT
        } else {
            if (ok) HapticFeedbackConstants.VIRTUAL_KEY else HapticFeedbackConstants.LONG_PRESS
        }
        web.performHapticFeedback(c)
    }

    // ------------------------------------------------------------ back menu

    @Deprecated("Back is the app menu; predictive back is not opted in.")
    override fun onBackPressed() {
        if (web.visibility != View.VISIBLE) {
            @Suppress("DEPRECATION")
            super.onBackPressed()
            return
        }
        val items = arrayOf("Reload", "Change server", "Forget pairing on this phone", "Exit app")
        AlertDialog.Builder(this, android.R.style.Theme_Material_Dialog_Alert)
            .setTitle(displayHost(baseUrl ?: ""))
            .setItems(items) { _, which ->
                when (which) {
                    0 -> web.reload()
                    1 -> showSetup(null)
                    2 -> forgetPairing(reload = true)
                    3 -> finish()
                }
            }
            .setNegativeButton("Cancel", null)
            .show()
    }

    // ------------------------------------------------------------ lifecycle

    override fun onResume() {
        super.onResume()
        web.onResume()
    }

    override fun onPause() {
        CookieManager.getInstance().flush()
        web.onPause()
        super.onPause()
    }

    override fun onDestroy() {
        web.destroy()
        super.onDestroy()
    }

    // ----------------------------------------------------------- helpers

    private fun applyInsets() {
        // targetSdk 35 is edge-to-edge on Android 15+. Pad the content clear of
        // the status/nav bars and the keyboard so nothing hides under them.
        if (Build.VERSION.SDK_INT >= 30) {
            val root = findViewById<View>(R.id.root)
            root.setOnApplyWindowInsetsListener { v, insets ->
                val bars = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.ime() or WindowInsets.Type.displayCutout())
                v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
                WindowInsets.CONSUMED
            }
        }
    }

    private fun hideKeyboard() {
        (getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager)
            .hideSoftInputFromWindow(hostField.windowToken, 0)
    }

    companion object {
        private const val KEY_BASE = "base_url"
        private const val KEY_VOLUME = "volume_keys"
        private const val KEY_SWAP = "swap_keys"
        private const val DEFAULT_PORT = 3000

        /**
         * "192.168.1.20"            -> http://192.168.1.20:3000
         * "192.168.1.20:3001/remote" -> http://192.168.1.20:3001
         * "https://stage.lan"        -> https://stage.lan
         */
        fun normalise(input: String): String? {
            var s = input.trim().trimEnd('/')
            if (s.isEmpty()) return null
            if (s.endsWith("/remote")) s = s.removeSuffix("/remote")
            val hasScheme = s.startsWith("http://", true) || s.startsWith("https://", true)
            if (!hasScheme) s = "http://$s"
            val uri = Uri.parse(s)
            val host = uri.host ?: return null
            if (host.isBlank() || host.contains(' ')) return null
            val scheme = uri.scheme!!.lowercase()
            val port = when {
                uri.port != -1 -> uri.port
                !hasScheme -> DEFAULT_PORT
                else -> -1
            }
            val hostPart = if (host.contains(':')) "[$host]" else host
            return if (port == -1) "$scheme://$hostPart" else "$scheme://$hostPart:$port"
        }

        fun displayHost(base: String): String = base.removePrefix("http://")

        private val NEXT_SEL = """.key[data-cmd='{"type":"next"}']:not([data-alias])"""
        private val PREV_SEL = """.key[data-cmd='{"type":"previous"}']"""

        fun pressJs(which: String): String {
            val sel = if (which == "next") NEXT_SEL else PREV_SEL
            return """
                (function () {
                  var r = document.getElementById('remote');
                  if (!r || r.hidden) return 'nopair';
                  var k = document.querySelector(${jsString(sel)});
                  if (!k) return 'nokey';
                  if (k.disabled) return 'disabled';
                  k.click();
                  return 'ok';
                })();
            """.trimIndent()
        }

        private fun jsString(s: String): String =
            "'" + s.replace("\\", "\\\\").replace("'", "\\'") + "'"

        /**
         * There used to be a HOOK_UNPAIR_JS that listened on the page's #unpair
         * button and called forgetPairing() INSTEAD of the page's own handler.
         * Two handlers on one button meant the menu item and the button could
         * reach different outcomes for the same request. Removed.
         *
         * The app menu still offers "Forget pairing on this phone" as an
         * explicit native route, and it now performs a real server revoke and
         * waits for the answer before clearing cookies or claiming success.
         */
    }
}
