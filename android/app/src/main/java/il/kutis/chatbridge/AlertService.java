package il.kutis.chatbridge;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.os.SystemClock;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/**
 * Shows a notification for a new message, also while the screen is closed and on a phone without Google's services.
 * It keeps one quiet connection to the bridge. The bridge says through it that something came, and then the app asks what.
 * With the battery saver on it keeps no connection: it asks every few minutes, and the phone sleeps in between.
 */
public class AlertService extends Service implements Runnable {
    static final int ID = 1;
    private static final String QUIET = "service", LOUD = "messages";
    private static final long EVERY = 5 * 60_000;
    private volatile boolean on, saving;
    private PowerManager.WakeLock awake;
    private volatile HttpURLConnection open;
    private Thread thread;
    private String base, state = "";
    /** Since when the bridge does not answer; 0 while it does. A line that drops for a moment is no news for the owner. */
    private long failing;
    private android.net.ConnectivityManager.NetworkCallback net;

    static void start(Context c) {
        Intent i = new Intent(c, AlertService.class);
        try { if (Build.VERSION.SDK_INT >= 26) c.startForegroundService(i); else c.startService(i); } catch (RuntimeException e) { /* the phone does not allow it right now; the next opening of the app starts it */ }
    }

    @Override public IBinder onBind(Intent i) { return null; }

    @Override public void onCreate() {
        super.onCreate();
        String home = getString(R.string.launchUrl); base = home.substring(0, home.length() - 2); // without "/m"
        NotificationManager n = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel q = new NotificationChannel(QUIET, "חיבור לגשר", NotificationManager.IMPORTANCE_MIN); q.setShowBadge(false); n.createNotificationChannel(q);
            n.createNotificationChannel(new NotificationChannel(LOUD, "הודעות חדשות", NotificationManager.IMPORTANCE_HIGH));
        }
        try {
            if (Build.VERSION.SDK_INT >= 34) startForeground(ID, status("מתחבר לגשר"), ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING); else startForeground(ID, status("מתחבר לגשר"));
        } catch (RuntimeException e) { stopSelf(); return; }
        awake = ((PowerManager) getSystemService(POWER_SERVICE)).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "kutis:ask"); awake.setReferenceCounted(false);
        on = true; thread = new Thread(this, "alerts"); thread.start();
        try { // the phone has a line again: the bridge is asked now, not at the end of the wait
            android.net.ConnectivityManager m = (android.net.ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
            net = new android.net.ConnectivityManager.NetworkCallback() { @Override public void onAvailable(android.net.Network n) { Thread t = thread; if (t != null && open == null) t.interrupt(); } };
            m.registerDefaultNetworkCallback(net);
        } catch (RuntimeException e) { net = null; }
    }

    /** A new sign-in, a change of the battery switch, or the saver's clock: the bridge is asked at once. */
    @Override public int onStartCommand(Intent i, int flags, int id) {
        boolean want = getSharedPreferences("app", MODE_PRIVATE).getBoolean("saver", false);
        if (want && awake != null) try { awake.acquire(40_000); } catch (RuntimeException e) { /* asks anyway, if the phone stays up */ } // the phone must not fall asleep in the middle of asking
        HttpURLConnection c = open; if (want != saving && c != null) c.disconnect();
        if (thread != null) thread.interrupt();
        return START_STICKY;
    }

    /** Sets the phone's clock to wake the app for the next question, also while the phone rests. */
    private void again() {
        Intent i = new Intent(this, AlertService.class).setAction("ask"); int f = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        PendingIntent p = Build.VERSION.SDK_INT >= 26 ? PendingIntent.getForegroundService(this, 1, i, f) : PendingIntent.getService(this, 1, i, f);
        try { ((AlarmManager) getSystemService(ALARM_SERVICE)).setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + EVERY, p); } catch (RuntimeException e) { /* the wait below ends by itself */ }
    }
    private void rest() { try { if (awake != null && awake.isHeld()) awake.release(); } catch (RuntimeException e) { /* already let go */ } }

    private boolean online() { try { android.net.ConnectivityManager m = (android.net.ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE); return m == null || m.getActiveNetwork() != null; } catch (RuntimeException e) { return true; } }

    @Override public void onDestroy() { if (net != null) try { ((android.net.ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE)).unregisterNetworkCallback(net); } catch (RuntimeException e) { /* never registered */ } on = false; HttpURLConnection c = open; if (c != null) c.disconnect(); if (thread != null) thread.interrupt(); super.onDestroy(); }

    private Notification.Builder builder(String channel) { return Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, channel) : new Notification.Builder(this); }

    private PendingIntent tap(String wa, int code) {
        Intent i = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        if (wa != null) i.putExtra("wa", wa);
        return PendingIntent.getActivity(this, code, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private Notification status(String text) {
        return builder(QUIET).setSmallIcon(R.drawable.ic_notification_icon).setContentTitle(getString(R.string.appName)).setContentText(text).setOngoing(true).setShowWhen(false).setContentIntent(tap(null, 0)).build();
    }

    private void say(String text) {
        if (text.equals(state)) return; state = text;
        try { ((NotificationManager) getSystemService(NOTIFICATION_SERVICE)).notify(ID, status(text)); } catch (RuntimeException e) { /* shown the next time */ }
    }

    private static class SignedOut extends IOException { }

    private HttpURLConnection ask(String path, String cookie, int wait) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(base + path).openConnection();
        c.setRequestProperty("Cookie", cookie); c.setRequestProperty("Cache-Control", "no-store"); c.setConnectTimeout(20_000); c.setReadTimeout(wait); c.setUseCaches(false);
        int code = c.getResponseCode();
        if (code == 401) { c.disconnect(); throw new SignedOut(); }
        if (code != 200) { c.disconnect(); throw new IOException("answer " + code); }
        return c;
    }

    /** Asks the bridge what came since the last message this phone knows, and shows it. */
    private void fetch(String cookie) throws IOException {
        SharedPreferences p = getSharedPreferences("app", MODE_PRIVATE);
        HttpURLConnection c = ask("/api/app/alerts?after=" + p.getLong("last", -1), cookie, 30_000);
        try {
            ByteArrayOutputStream all = new ByteArrayOutputStream(); byte[] part = new byte[8192];
            try (InputStream in = c.getInputStream()) { for (int n; (n = in.read(part)) > 0; ) { all.write(part, 0, n); if (all.size() > 1_000_000) throw new IOException("too long"); } }
            JSONObject j = new JSONObject(new String(all.toByteArray(), StandardCharsets.UTF_8)); JSONArray list = j.optJSONArray("alerts");
            NotificationManager n = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            for (int i = 0; list != null && i < list.length() && !MainActivity.shown; i++) {
                JSONObject a = list.getJSONObject(i); String wa = a.optString("wa"), body = a.optString("body"); int id = wa.hashCode() == ID ? ID + 1 : wa.hashCode();
                Notification.Builder b = builder(LOUD).setSmallIcon(R.drawable.ic_notification_icon).setContentTitle(a.optString("title", "הודעה חדשה")).setContentText(body).setStyle(new Notification.BigTextStyle().bigText(body))
                    .setAutoCancel(true).setContentIntent(tap(wa, id)).setCategory(Notification.CATEGORY_MESSAGE);
                if (Build.VERSION.SDK_INT < 26) b.setPriority(Notification.PRIORITY_HIGH).setDefaults(Notification.DEFAULT_ALL);
                n.notify(id, b.build());
            }
            p.edit().putLong("last", j.optLong("last", -1)).apply();
        } catch (org.json.JSONException e) { throw new IOException(e); } finally { c.disconnect(); }
    }

    /** Stays on the bridge's line of events. Each event means that something changed; the bridge also sends an empty line twice a minute, so a dead line is noticed. */
    private void listen(String cookie) throws IOException {
        HttpURLConnection c = ask("/api/app/events", cookie, 70_000); open = c;
        try (BufferedReader r = new BufferedReader(new InputStreamReader(c.getInputStream(), StandardCharsets.UTF_8))) {
            say("מחכה להודעות חדשות");
            for (String line; on && (line = r.readLine()) != null; ) if (line.startsWith("data:")) fetch(cookie);
        } finally { open = null; c.disconnect(); }
    }

    @Override public void run() {
        long wait = 3_000;
        while (on) {
            SharedPreferences p = getSharedPreferences("app", MODE_PRIVATE); String cookie = p.getString("cookie", ""); saving = p.getBoolean("saver", false);
            try {
                if (!cookie.contains("kbridge=")) { say("כדי לקבל התראות פותחים את האפליקציה ונכנסים"); rest(); Thread.sleep(60_000); continue; }
                fetch(cookie); wait = 3_000; failing = 0;
                if (saving) { say("חיסכון בסוללה: בודקת הודעות כל 5 דקות"); again(); rest(); Thread.sleep(EVERY + 60_000); continue; }
                listen(cookie);
            } catch (SignedOut e) {
                p.edit().remove("cookie").apply();
            } catch (IOException e) {
                if (on && saving == p.getBoolean("saver", false)) { // a line cut by the battery switch is no fault
                    long t = SystemClock.elapsedRealtime(); if (failing == 0) failing = t;
                    if (!online()) say("מחכה לאינטרנט בטלפון"); else if (t - failing > 120_000) say("אין חיבור לגשר, מנסה שוב"); // said only when it lasts
                }
            } catch (InterruptedException e) { continue; }
            if (saving) again();
            rest();
            try { Thread.sleep(saving ? EVERY + 60_000 : wait); } catch (InterruptedException e) { /* asked to try now */ }
            wait = Math.min(wait * 2, 60_000);
        }
        rest();
    }
}
