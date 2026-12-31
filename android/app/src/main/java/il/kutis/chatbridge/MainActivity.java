package il.kutis.chatbridge;

import android.Manifest;
import android.app.Activity;
import android.app.DownloadManager;
import android.app.NotificationManager;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Typeface;
import android.hardware.biometrics.BiometricManager;
import android.hardware.biometrics.BiometricPrompt;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.os.Environment;
import android.os.PowerManager;
import android.os.SystemClock;
import android.provider.Settings;
import android.service.notification.StatusBarNotification;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.MimeTypeMap;
import android.webkit.PermissionRequest;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

/** The messages screen of the bridge, in a window of the app itself: it needs no browser on the phone. */
public class MainActivity extends Activity {
    /** While the screen is in front, a new message is seen there and needs no notification. */
    static volatile boolean shown;
    private static final int PICK = 1, MIC = 2, BELL = 3;
    private WebView web;
    private ValueCallback<Uri[]> picked;
    private PermissionRequest asked;
    private String host, home;
    /** The finger at the door: a page that covers the messages until the phone knows its owner. */
    private static final long AWAY = 60_000;
    private View door;
    private EditText code;
    private Button go;
    private boolean asking;
    private long left;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        host = getString(R.string.hostName); home = getString(R.string.launchUrl);
        web = new WebView(this); web.setBackgroundColor(0); door = door(); // until the screen is drawn, the window's own page with the logo shows through
        FrameLayout all = new FrameLayout(this); all.addView(web, new FrameLayout.LayoutParams(-1, -1)); all.addView(door, new FrameLayout.LayoutParams(-1, -1)); setContentView(all);
        door.setVisibility(fingerOn() ? View.VISIBLE : View.GONE);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true); s.setDomStorageEnabled(true); s.setMediaPlaybackRequiresUserGesture(false); s.setAllowFileAccess(false);
        s.setUserAgentString(s.getUserAgentString() + " KutisApp/" + BuildConfig.VERSION_NAME); // the screen sees that the app shows the notifications itself
        CookieManager.getInstance().setAcceptCookie(true);
        web.addJavascriptInterface(new Object() { // the screen's switches for the battery and for the finger: nothing else of the phone is open to the page
            /** 0: this phone has no way, 1: no finger is saved in the phone yet, 2: off, 3: on. */
            @JavascriptInterface public int finger() { int c = can(); return c == 0 ? (fingerOn() ? 3 : 2) : c == 11 ? 1 : 0; }
            /** Switching it on asks for the finger once, so that nobody is locked out by a reader that does not work. */
            @JavascriptInterface public void setFinger(boolean on) {
                runOnUiThread(() -> {
                    if (!on) { keepFinger(false); told(false, null); return; }
                    ask(() -> { keepFinger(true); told(true, null); }, why -> told(false, why == null ? "הכניסה באצבע לא הופעלה" : why));
                });
            }
            @JavascriptInterface public boolean saver() { return getSharedPreferences("app", MODE_PRIVATE).getBoolean("saver", false); }
            @JavascriptInterface public void setSaver(boolean on) { getSharedPreferences("app", MODE_PRIVATE).edit().putBoolean("saver", on).apply(); AlertService.start(MainActivity.this); }
        }, "KutisApp");
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                if (ours(r.getUrl())) return false;
                try { startActivity(new Intent(Intent.ACTION_VIEW, r.getUrl())); } catch (ActivityNotFoundException e) { say("אין בטלפון תוכנה שפותחת את הקישור הזה"); }
                return true;
            }
            @Override public void onPageFinished(WebView v, String url) { keepCookie(); }
            @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
                if (!r.isForMainFrame()) return;
                v.loadDataWithBaseURL(null, "<html dir=rtl><meta name=viewport content='width=device-width'><body style='font-family:sans-serif;text-align:center;padding:48px 24px;background:#f4f6f8;color:#1b3a5c'>"
                    + "<img alt='KUTIS' style='width:240px;max-width:80%' src='data:image/webp;base64," + logo() + "'><h2>אין חיבור לגשר</h2><p>בודקים שיש אינטרנט בטלפון. האפליקציה מנסה שוב לבד כל כמה שניות.</p><p><a href='" + home + "' style='display:inline-block;padding:12px 28px;background:#1b3a5c;color:#fff;border-radius:8px;text-decoration:none'>לנסות שוב</a></p>"
                    + "<p style='margin-top:48px;font-size:13px;color:#667'>קותיס מערכות תקשורת</p><script>setTimeout(function(){location.replace('" + home + "')},5000)</script></body></html>", "text/html", "utf-8", null);
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> to, FileChooserParams p) {
                if (picked != null) picked.onReceiveValue(null);
                picked = to;
                try { startActivityForResult(p.createIntent().putExtra(Intent.EXTRA_ALLOW_MULTIPLE, p.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE), PICK); }
                catch (ActivityNotFoundException e) { picked = null; say("אין בטלפון תוכנה לבחירת קבצים"); return false; }
                return true;
            }
            @Override public void onPermissionRequest(PermissionRequest r) {
                boolean mic = false; for (String x : r.getResources()) if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(x)) mic = true;
                if (!mic || !ours(r.getOrigin())) { r.deny(); return; }
                if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) r.grant(new String[] { PermissionRequest.RESOURCE_AUDIO_CAPTURE });
                else { asked = r; requestPermissions(new String[] { Manifest.permission.RECORD_AUDIO }, MIC); }
            }
            @Override public void onPermissionRequestCanceled(PermissionRequest r) { if (asked == r) asked = null; }
        });
        // a file of a message goes to the phone's downloads, with the sign-in of the screen
        web.setDownloadListener((url, agent, disposition, mime, length) -> {
            Uri u = Uri.parse(url); if (!ours(u)) return;
            try {
                DownloadManager.Request r = new DownloadManager.Request(u); String name = nameOf(url, disposition, mime), kind = MimeTypeMap.getSingleton().getMimeTypeFromExtension(MimeTypeMap.getFileExtensionFromUrl(Uri.encode(name)));
                r.addRequestHeader("Cookie", String.valueOf(CookieManager.getInstance().getCookie(url))); r.setTitle(name); r.setMimeType(kind != null ? kind : mime);
                r.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                if (Build.VERSION.SDK_INT >= 29) r.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name); else r.setDestinationInExternalFilesDir(this, Environment.DIRECTORY_DOWNLOADS, name);
                ((DownloadManager) getSystemService(DOWNLOAD_SERVICE)).enqueue(r); say("הקובץ יורד: " + name);
            } catch (RuntimeException e) { say("הקובץ לא ירד"); }
        });
        if (state != null) web.restoreState(state); else open(getIntent());
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) requestPermissions(new String[] { Manifest.permission.POST_NOTIFICATIONS }, BELL);
        else battery();
        AlertService.start(this);
    }

    /** The name the bridge gives the file. It is written in a form that the phone's own helper does not read. */
    private static String nameOf(String url, String disposition, String mime) {
        java.util.regex.Matcher m = java.util.regex.Pattern.compile("filename\\*=(?:UTF-8|utf-8)''([^;\\s]+)").matcher(disposition == null ? "" : disposition);
        if (m.find()) try { String n = java.net.URLDecoder.decode(m.group(1).replace("+", "%2B"), "UTF-8").replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_").trim(); if (!n.isEmpty()) return n; } catch (Exception e) { /* the helper's guess below */ }
        return URLUtil.guessFileName(url, disposition, mime);
    }
    /** The logo as text, for the one page that is drawn with no bridge to bring a picture from. */
    private String logo() {
        try (java.io.InputStream in = getResources().openRawResource(R.drawable.logo)) { java.io.ByteArrayOutputStream b = new java.io.ByteArrayOutputStream(); byte[] part = new byte[8192]; for (int n; (n = in.read(part)) > 0;) b.write(part, 0, n); return android.util.Base64.encodeToString(b.toByteArray(), android.util.Base64.NO_WRAP); }
        catch (Exception e) { return ""; }
    }
    private boolean ours(Uri u) { return u != null && Uri.parse(home).getScheme().equals(u.getScheme()) && host.equalsIgnoreCase(u.getHost()); }
    private void say(String text) { Toast.makeText(this, text, Toast.LENGTH_LONG).show(); }

    /** A notification that was touched opens its chat; a link to the bridge opens here too. */
    private void open(Intent i) {
        String wa = i == null ? null : i.getStringExtra("wa"); Uri link = i == null ? null : i.getData();
        if (wa != null && !wa.isEmpty()) {
            String now = web.getUrl();
            // a screen that is already open moves to the chat by itself, so that Back still leads to the list
            if (now != null && now.startsWith(home)) web.evaluateJavascript("(function(w){if(decodeURIComponent(location.hash.slice(1))!==w)location.hash=encodeURIComponent(w)})(" + org.json.JSONObject.quote(wa) + ")", null);
            else web.loadUrl(home + "#" + Uri.encode(wa));
        }
        else if (ours(link)) web.loadUrl(link.toString());
        else if (web.getUrl() == null) web.loadUrl(home);
    }

    /** The service that watches for new messages works with the sign-in of the screen. */
    private void keepCookie() {
        String c = CookieManager.getInstance().getCookie(home); SharedPreferences p = getSharedPreferences("app", MODE_PRIVATE);
        if (c == null) c = "";
        if (!c.equals(p.getString("cookie", ""))) { p.edit().putString("cookie", c).apply(); AlertService.start(this); }
        CookieManager.getInstance().flush();
    }

    private boolean fingerOn() { return Build.VERSION.SDK_INT >= 28 && getSharedPreferences("app", MODE_PRIVATE).getBoolean("finger", false); }
    private void keepFinger(boolean on) { getSharedPreferences("app", MODE_PRIVATE).edit().putBoolean("finger", on).apply(); }
    private void told(boolean on, String why) { web.evaluateJavascript("window.kutisFinger&&window.kutisFinger(" + on + "," + (why == null ? "null" : org.json.JSONObject.quote(why)) + ")", null); }
    /** What the phone answers when asked whether it can know its owner: 0 yes, 11 nothing is saved yet, anything else no. */
    @SuppressWarnings("deprecation")
    private int can() {
        try {
            if (Build.VERSION.SDK_INT >= 30) return getSystemService(BiometricManager.class).canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_WEAK);
            if (Build.VERSION.SDK_INT == 29) return getSystemService(BiometricManager.class).canAuthenticate();
            if (Build.VERSION.SDK_INT == 28) { android.hardware.fingerprint.FingerprintManager m = (android.hardware.fingerprint.FingerprintManager) getSystemService(FINGERPRINT_SERVICE); return m == null || !m.isHardwareDetected() ? 12 : m.hasEnrolledFingerprints() ? 0 : 11; }
        } catch (RuntimeException e) { /* a phone without the service */ }
        return 12;
    }
    private interface Why { void say(String why); }
    /** The phone's own window for the finger. Where the phone allows it, its screen-lock code opens too, so a cut finger shuts nobody out. */
    @SuppressWarnings("deprecation")
    private void ask(Runnable yes, Why no) {
        if (Build.VERSION.SDK_INT < 28) { no.say(null); return; }
        if (asking) return;
        asking = true;
        try {
            BiometricPrompt.Builder b = new BiometricPrompt.Builder(this).setTitle(getString(R.string.appName)).setSubtitle("כניסה באצבע");
            if (Build.VERSION.SDK_INT >= 30) b.setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_WEAK | BiometricManager.Authenticators.DEVICE_CREDENTIAL);
            else if (Build.VERSION.SDK_INT == 29) b.setDeviceCredentialAllowed(true);
            else b.setNegativeButton("ביטול", getMainExecutor(), (d, w) -> { asking = false; no.say(null); });
            b.build().authenticate(new CancellationSignal(), getMainExecutor(), new BiometricPrompt.AuthenticationCallback() {
                @Override public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult r) { asking = false; yes.run(); }
                @Override public void onAuthenticationError(int code, CharSequence text) {
                    if (!asking) return;
                    asking = false;
                    // 11: no finger is saved any more, 12: no reader, 14: no screen lock. Whoever took those away knew the phone's code
                    if (code == 11 || code == 12 || code == 14) { if (fingerOn()) { keepFinger(false); door.setVisibility(View.GONE); say("בטלפון אין יותר אצבע שמורה, ולכן הכניסה באצבע כבויה"); } no.say("בטלפון לא שמורה אצבע"); }
                    else no.say(code == 10 || code == 5 || code == 13 ? null : String.valueOf(text)); // 5, 10, 13: the owner closed the window
                }
            });
        } catch (RuntimeException e) { asking = false; no.say(null); }
    }
    /** The messages stay covered until the finger is right; a finger that was refused can try again with the button. */
    private void knock() { ask(() -> { door.setVisibility(View.GONE); left = 0; }, why -> { if (why != null && door.getVisibility() == View.VISIBLE) say(why); }); }
    private View door() {
        float d = getResources().getDisplayMetrics().density; int navy = 0xff1b3a5c;
        LinearLayout box = new LinearLayout(this); box.setOrientation(LinearLayout.VERTICAL); box.setGravity(Gravity.CENTER); box.setBackgroundColor(0xfff4f6f8); box.setClickable(true); box.setPadding((int) (24 * d), 0, (int) (24 * d), 0);
        android.widget.ImageView mark = new android.widget.ImageView(this); mark.setImageResource(R.drawable.logo); mark.setAdjustViewBounds(true); mark.setPadding(0, 0, 0, (int) (18 * d));
        TextView name = new TextView(this); name.setText(R.string.appName); name.setTextSize(22); name.setTypeface(Typeface.DEFAULT_BOLD); name.setTextColor(navy); name.setGravity(Gravity.CENTER);
        TextView note = new TextView(this); note.setText("ההודעות נעולות"); note.setTextSize(16); note.setTextColor(0xff445566); note.setGravity(Gravity.CENTER); note.setPadding(0, (int) (12 * d), 0, (int) (28 * d));
        Button in = new Button(this); in.setText("כניסה באצבע"); in.setTextSize(17); in.setAllCaps(false); in.setTextColor(0xffffffff); in.getBackground().setTint(navy); in.setOnClickListener(v -> knock());
        TextView by = new TextView(this); by.setText("קותיס מערכות תקשורת"); by.setTextSize(13); by.setTextColor(0xff667788); by.setGravity(Gravity.CENTER); by.setPadding(0, (int) (48 * d), 0, 0);
        // the other key to the door: the password of the bridge itself, for whoever has no finger at hand and does not want the phone's code
        TextView other = new TextView(this); other.setText("כניסה בסיסמת הגשר"); other.setTextSize(16); other.setTextColor(navy); other.setPaintFlags(other.getPaintFlags() | android.graphics.Paint.UNDERLINE_TEXT_FLAG); other.setGravity(Gravity.CENTER); other.setPadding(0, (int) (20 * d), 0, (int) (12 * d));
        code = new EditText(this); code.setHint("סיסמת הגשר"); code.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD); code.setTextSize(17); code.setImeOptions(EditorInfo.IME_ACTION_GO); code.setGravity(Gravity.CENTER); code.setVisibility(View.GONE);
        code.setOnEditorActionListener((v, a, e) -> { byCode(); return true; });
        go = new Button(this); go.setText("כניסה"); go.setTextSize(17); go.setAllCaps(false); go.setTextColor(0xffffffff); go.getBackground().setTint(navy); go.setVisibility(View.GONE); go.setOnClickListener(v -> byCode());
        other.setOnClickListener(v -> { other.setVisibility(View.GONE); code.setVisibility(View.VISIBLE); go.setVisibility(View.VISIBLE); code.requestFocus(); InputMethodManager k = (InputMethodManager) getSystemService(INPUT_METHOD_SERVICE); if (k != null) k.showSoftInput(code, 0); });
        LinearLayout.LayoutParams wide = new LinearLayout.LayoutParams((int) (220 * d), (int) (56 * d));
        box.addView(mark, new LinearLayout.LayoutParams((int) (240 * d), -2)); box.addView(name); box.addView(note); box.addView(in, wide); box.addView(other); box.addView(code, new LinearLayout.LayoutParams((int) (220 * d), -2)); box.addView(go, new LinearLayout.LayoutParams((int) (220 * d), (int) (56 * d))); box.addView(by);
        return box;
    }
    /** The bridge itself says whether the password is right, as it does at its own sign-in page; the sign-in it gives is kept for the screen. */
    private void byCode() {
        final String p = code.getText().toString(); if (p.isEmpty() || !go.isEnabled()) return;
        go.setEnabled(false); go.setText("בודק…");
        new Thread(() -> {
            String no = null, cookie = null;
            for (int turn = 0; turn < 2; turn++) try { // a first try that found no line gets a second one
                no = null; if (turn > 0) Thread.sleep(1500);
                java.net.HttpURLConnection c = (java.net.HttpURLConnection) new java.net.URL(home.substring(0, home.length() - 2) + "/api/login").openConnection();
                try {
                    c.setConnectTimeout(15_000); c.setReadTimeout(15_000); c.setRequestMethod("POST"); c.setDoOutput(true); c.setRequestProperty("Content-Type", "application/json");
                    try (java.io.OutputStream o = c.getOutputStream()) { o.write(new org.json.JSONObject().put("password", p).toString().getBytes("UTF-8")); }
                    int status = c.getResponseCode();
                    if (status == 200) cookie = c.getHeaderField("Set-Cookie");
                    else {
                        no = status == 401 ? "סיסמה שגויה" : "הגשר לא נתן להיכנס (" + status + ")";
                        try (java.io.InputStream in = c.getErrorStream()) { if (in != null) { java.io.ByteArrayOutputStream b = new java.io.ByteArrayOutputStream(); byte[] buf = new byte[2048]; for (int n; (n = in.read(buf)) > 0 && b.size() < 8192;) b.write(buf, 0, n); String said = new org.json.JSONObject(b.toString("UTF-8")).optString("error"); if (!said.isEmpty()) no = said; } } catch (Exception e) { /* the short words above */ }
                    }
                } finally { c.disconnect(); }
                break;
            } catch (Exception e) { no = "אין חיבור לגשר. בודקים שיש אינטרנט ומנסים שוב (" + e.getClass().getSimpleName() + ")"; }
            final String why = no, mine = cookie;
            runOnUiThread(() -> {
                go.setEnabled(true); go.setText("כניסה"); if (why != null) { say(why); return; }
                code.setText(""); InputMethodManager k = (InputMethodManager) getSystemService(INPUT_METHOD_SERVICE); if (k != null) k.hideSoftInputFromWindow(code.getWindowToken(), 0);
                if (mine != null) { CookieManager.getInstance().setCookie(home, mine); keepCookie(); }
                door.setVisibility(View.GONE); left = 0;
                web.evaluateJavascript("if(document.getElementById('pw'))location.reload()", null); // a screen that was waiting for the password has it now
            });
        }).start();
    }

    /** A phone that saves battery cuts the app off from the network while its screen is dark: asked once to leave this app alone. */
    private void battery() {
        SharedPreferences p = getSharedPreferences("app", MODE_PRIVATE); if (p.getBoolean("battery", false)) return;
        p.edit().putBoolean("battery", true).apply();
        PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE); if (pm == null || pm.isIgnoringBatteryOptimizations(getPackageName())) return;
        try { startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName()))); } catch (RuntimeException e) { /* a phone without this screen */ }
    }

    @Override protected void onNewIntent(Intent i) { super.onNewIntent(i); setIntent(i); open(i); }
    @Override protected void onSaveInstanceState(Bundle out) { super.onSaveInstanceState(out); web.saveState(out); }
    @Override protected void onStart() { super.onStart(); if (fingerOn() && !asking && left != 0 && SystemClock.elapsedRealtime() - left > AWAY) door.setVisibility(View.VISIBLE); }
    @Override protected void onStop() { if (door.getVisibility() != View.VISIBLE && !asking) left = SystemClock.elapsedRealtime(); super.onStop(); }
    @Override protected void onResume() {
        super.onResume(); shown = true; web.onResume(); if (door.getVisibility() == View.VISIBLE) knock();
        AlertService.start(this); // the owner is looking: a watch that lost its line asks the bridge now
        NotificationManager n = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        try { for (StatusBarNotification s : n.getActiveNotifications()) if (s.getId() != AlertService.ID) n.cancel(s.getId()); } catch (RuntimeException e) { /* nothing to clear */ }
    }
    @Override protected void onPause() { shown = false; keepCookie(); super.onPause(); }
    @Override protected void onDestroy() { shown = false; if (picked != null) picked.onReceiveValue(null); web.destroy(); super.onDestroy(); }
    /** Back leaves an open chat for the list, and leaves the list for the phone. The screen is told directly: the browser inside skips pages that were opened without a touch. */
    /** Back closes a small window of the screen first, then the open chat, then the app. */
    @Override public void onBackPressed() {
        if (door.getVisibility() == View.VISIBLE) { moveTaskToBack(true); return; }
        String u = web.getUrl();
        if (u != null && u.startsWith(home)) web.evaluateJavascript("!!(window.kutisBack&&window.kutisBack())", r -> { if (!"true".equals(r)) back(); }); else back();
    }
    private void back() {
        String u = web.getUrl(); int h = u == null ? -1 : u.indexOf('#');
        if (u != null && u.startsWith(home) && h >= 0 && h < u.length() - 1) web.evaluateJavascript("history.replaceState(null,'','/m');window.dispatchEvent(new PopStateEvent('popstate'))", null);
        else if (u != null && !u.startsWith(home) && web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    @Override protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        if (code != PICK || picked == null) return;
        Uri[] files = null;
        if (result == RESULT_OK && data != null) {
            if (data.getClipData() != null) { files = new Uri[data.getClipData().getItemCount()]; for (int i = 0; i < files.length; i++) files[i] = data.getClipData().getItemAt(i).getUri(); }
            else if (data.getData() != null) files = new Uri[] { data.getData() };
        }
        picked.onReceiveValue(files); picked = null;
    }

    @Override public void onRequestPermissionsResult(int code, String[] names, int[] results) {
        super.onRequestPermissionsResult(code, names, results);
        boolean yes = results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED;
        if (code == MIC && asked != null) { if (yes) asked.grant(new String[] { PermissionRequest.RESOURCE_AUDIO_CAPTURE }); else { asked.deny(); say("בלי אישור למיקרופון אי אפשר להקליט"); } asked = null; }
        if (code == BELL) { if (!yes) say("בלי האישור לא יופיעו התראות על הודעות חדשות"); battery(); }
    }
}
