package com.askingmeric.tailmate;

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
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.text.format.Formatter;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

/**
 * Shows progress for incoming Taildrop files. The module starts it with {@link #INCOMING} as a
 * file begins; it follows {@code taildrop-incoming} until nothing is in flight. All state is
 * owned by the main thread; the reader thread only parses lines and posts snapshots.
 */
public final class IncomingService extends Service {
    static final String INCOMING = "com.askingmeric.tailmate.INCOMING";
    static final String CANCEL = "com.askingmeric.tailmate.CANCEL_INCOMING";
    private static final int NOTIFICATION = 3;
    private static final int RESULT = 4;
    private static final long IDLE_LIMIT = 15000;

    /** One run of the stream; a new session starts when the module wakes the service again. */
    private static final class Session {
        volatile Process process;
        volatile long lastLine = SystemClock.elapsedRealtime();
        List<IncomingTransfers.Item> items = new ArrayList<>();
        boolean cancelling;
    }

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final Runnable watchdog = this::checkIdle;
    private Context localized;
    private NotificationManager notifications;
    private PowerManager.WakeLock wake;
    private Session session;
    private String hint;
    private int latestStartId;

    @Override public void onCreate() {
        super.onCreate();
        localized = AppLocale.wrap(this);
        notifications = getSystemService(NotificationManager.class);
        notifications.createNotificationChannel(new NotificationChannel("receiving",
                localized.getString(R.string.incoming_channel), NotificationManager.IMPORTANCE_LOW));
        notifications.createNotificationChannel(new NotificationChannel("results",
                localized.getString(R.string.result_channel), NotificationManager.IMPORTANCE_DEFAULT));
    }

    @Override public int onStartCommand(Intent intent, int flags, int id) {
        latestStartId = id;
        String action = intent == null ? null : intent.getAction();
        if (CANCEL.equals(action)) {
            if (session == null) stopSelfResult(id);
            else cancel();
            return START_NOT_STICKY;
        }
        if (!INCOMING.equals(action)) {
            if (session == null) stopSelfResult(id);
            return START_NOT_STICKY;
        }
        String name = intent.getStringExtra("filename");
        if (IncomingTransfers.validName(name)) hint = name;
        // Every start-foreground-service request must be answered with startForeground.
        if (!enterForeground()) { stop(); return START_NOT_STICKY; }
        if (session != null) return START_NOT_STICKY;
        Session current = new Session();
        session = current;
        if (wake == null) wake = getSystemService(PowerManager.class)
                .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "tailmate:receive");
        if (!wake.isHeld()) wake.acquire(6 * 60 * 60 * 1000L);
        mainHandler.postDelayed(watchdog, 1000);
        new Thread(() -> read(current), "taildrop-incoming").start();
        return START_NOT_STICKY;
    }

    private boolean enterForeground() {
        Notification notification = progress();
        try {
            if (Build.VERSION.SDK_INT >= 29)
                startForeground(NOTIFICATION, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            else startForeground(NOTIFICATION, notification);
            return true;
        } catch (RuntimeException e) {
            // Android 15+ refuses after the daily dataSync budget is used up; files still arrive.
            return false;
        }
    }

    private void read(Session current) {
        IncomingTransfers parser = new IncomingTransfers();
        Process process = null;
        try {
            process = RootCommand.incoming();
            current.process = process;
            if (session != current) { process.destroy(); return; }
            try (BufferedReader lines = new BufferedReader(
                    new InputStreamReader(process.getInputStream(), StandardCharsets.UTF_8))) {
                String line;
                while ((line = lines.readLine()) != null) {
                    current.lastLine = SystemClock.elapsedRealtime();
                    int event = parser.feed(line, current.lastLine);
                    if (event == IncomingTransfers.NONE) continue;
                    List<IncomingTransfers.Item> items = parser.items();
                    boolean finished = event == IncomingTransfers.FINISHED;
                    mainHandler.post(() -> snapshot(current, items, finished));
                    if (finished) break;
                }
            }
        } catch (IOException ignored) {
            // Root denied, an older module, or the stream was closed by cancel/stop.
        } finally {
            if (process != null) process.destroy();
            mainHandler.post(() -> { if (session == current && !current.cancelling) stop(); });
        }
    }

    private void snapshot(Session current, List<IncomingTransfers.Item> items, boolean finished) {
        if (session != current || current.cancelling) return;
        if (finished) { stop(); return; }
        current.items = items;
        notifications.notify(NOTIFICATION, progress());
    }

    private void checkIdle() {
        Session current = session;
        if (current == null || current.cancelling) return;
        if (SystemClock.elapsedRealtime() - current.lastLine >= IDLE_LIMIT) { stop(); return; }
        mainHandler.postDelayed(watchdog, 1000);
    }

    private void cancel() {
        Session current = session;
        if (current == null || current.cancelling) return;
        current.cancelling = true;
        mainHandler.removeCallbacks(watchdog);
        List<String> names = IncomingTransfers.inFlight(current.items);
        if (names.isEmpty() && current.items.isEmpty() && hint != null) names.add(hint);
        notifications.notify(NOTIFICATION, progress());
        new Thread(() -> {
            List<String> removed = new ArrayList<>();
            for (String name : names) {
                try { RootCommand.run("taildrop-cancel", name); removed.add(name); }
                catch (Exception ignored) { /* Exit 1: it already finished or never had a partial. */ }
            }
            mainHandler.post(() -> cancelled(current, removed));
        }, "taildrop-cancel").start();
    }

    /** {@code names}: files whose partial was removed; the others finished and are reported as received. */
    private void cancelled(Session current, List<String> names) {
        if (session != current) return;
        String detail = localized.getString(R.string.incoming_history_cancelled);
        for (String name : names) TransferHistory.add(this, TransferHistory.Kind.CANCELLED, name, null, detail);
        SharedPreferences preferences = getSharedPreferences("companion", MODE_PRIVATE);
        preferences.edit().putLong("transferRevision", preferences.getLong("transferRevision", 0) + 1).apply();
        stop();
        String title = localized.getString(names.isEmpty() ? R.string.incoming_cancel_too_late : R.string.cancelled);
        String text = names.isEmpty() ? localized.getString(R.string.incoming_cancel_too_late_detail)
                : String.join("\n", names);
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        notifications.notify(RESULT, new Notification.Builder(localized, "results").setSmallIcon(R.drawable.ic_module)
                .setContentTitle(title).setContentText(text)
                .setStyle(new Notification.BigTextStyle().bigText(text))
                .setContentIntent(open).setAutoCancel(true).setVisibility(Notification.VISIBILITY_PRIVATE).build());
    }

    /** Ends the session and the service; the RECEIVED broadcast still reports saved files. */
    private void stop() {
        Session current = session;
        session = null;
        hint = null;
        mainHandler.removeCallbacks(watchdog);
        if (current != null) destroy(current);
        stopForeground(STOP_FOREGROUND_REMOVE);
        if (wake != null && wake.isHeld()) wake.release();
        stopSelfResult(latestStartId);
    }

    private static void destroy(Session current) {
        Process process = current.process;
        if (process != null) process.destroy();
    }

    private Notification progress() {
        Session current = session;
        List<IncomingTransfers.Item> items = current == null ? new ArrayList<>() : current.items;
        boolean cancelling = current != null && current.cancelling;
        String title, text, expanded;
        int percent = -1;
        if (items.isEmpty()) {
            title = hint == null ? localized.getString(R.string.incoming_title_unnamed)
                    : localized.getString(R.string.incoming_title, hint);
            text = localized.getString(R.string.incoming_waiting);
            expanded = text;
        } else {
            long received = IncomingTransfers.received(items);
            long declared = IncomingTransfers.declared(items);
            percent = IncomingTransfers.percent(received, declared);
            text = sizeDetail(received, declared, IncomingTransfers.bytesPerSecond(items));
            if (items.size() == 1) {
                title = localized.getString(R.string.incoming_title, items.get(0).name);
                expanded = text;
            } else {
                title = localized.getString(R.string.incoming_title_many, items.size());
                StringBuilder lines = new StringBuilder(text);
                for (IncomingTransfers.Item item : items) lines.append('\n').append(fileLine(item));
                expanded = lines.toString();
            }
        }
        if (cancelling) {
            text = localized.getString(R.string.incoming_cancelling);
            expanded = text;
        }
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification.Builder builder = new Notification.Builder(localized, "receiving").setSmallIcon(R.drawable.ic_module)
                .setContentTitle(title).setContentText(text)
                .setStyle(new Notification.BigTextStyle().bigText(expanded))
                .setContentIntent(open)
                .setProgress(100, Math.max(0, percent), percent < 0 || cancelling)
                .setOngoing(true).setOnlyAlertOnce(true).setVisibility(Notification.VISIBILITY_PRIVATE);
        if (!cancelling) {
            PendingIntent cancel = PendingIntent.getService(this, 2, new Intent(this, IncomingService.class)
                    .setAction(CANCEL), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
            builder.addAction(new Notification.Action.Builder(null, localized.getString(R.string.cancel), cancel).build());
        }
        return builder.build();
    }

    private String sizeDetail(long received, long declared, double rate) {
        String speed = localized.getString(rate >= 1000000 ? R.string.transfer_rate_mb : R.string.transfer_rate_kb,
                rate / (rate >= 1000000 ? 1000000 : 1000));
        String got = Formatter.formatShortFileSize(localized, received);
        int percent = IncomingTransfers.percent(received, declared);
        return percent < 0 ? localized.getString(R.string.transfer_unknown_size, got, speed)
                : localized.getString(R.string.incoming_known_size, got,
                        Formatter.formatShortFileSize(localized, declared), percent, speed);
    }

    private String fileLine(IncomingTransfers.Item item) {
        String got = Formatter.formatShortFileSize(localized, item.received);
        if (item.done) return localized.getString(R.string.incoming_file_done, item.name, got);
        int percent = IncomingTransfers.percent(item.received, item.declared);
        return percent < 0 ? localized.getString(R.string.incoming_file_unknown, item.name, got)
                : localized.getString(R.string.incoming_file_known, item.name, got,
                        Formatter.formatShortFileSize(localized, item.declared), percent);
    }

    @Override public void onTimeout(int startId, int type) { stop(); }

    @Override public void onDestroy() {
        mainHandler.removeCallbacksAndMessages(null);
        Session current = session;
        session = null;
        if (current != null) destroy(current);
        if (wake != null && wake.isHeld()) wake.release();
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent intent) { return null; }
}
