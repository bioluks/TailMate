package com.askingmeric.tailmate;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

public final class ReceiveReceiver extends BroadcastReceiver {
    static final String RECEIVED = "com.askingmeric.tailmate.RECEIVED";
    /** The module cancelled an incoming file because the device was on mobile data. */
    static final String REFUSED = "com.askingmeric.tailmate.REFUSED";

    @Override public void onReceive(Context base, Intent intent) {
        // Manifest DUMP permission restricts this entry to privileged senders.
        boolean refused = REFUSED.equals(intent.getAction());
        if (!refused && !RECEIVED.equals(intent.getAction())) return;
        String name = intent.getStringExtra("filename");
        if (name == null || name.isEmpty() || name.length() > 255 || name.contains("/")
                || name.contains("\\") || name.matches("(?s).*[\\p{Cntrl}].*")) return;
        Context context = AppLocale.wrap(base);
        if (refused) TransferHistory.add(context, TransferHistory.Kind.CANCELLED, name, null,
                context.getString(R.string.refused_history));
        else TransferHistory.add(context, TransferHistory.Kind.RECEIVED, name, null, null);
        android.content.SharedPreferences preferences = context.getSharedPreferences("companion", Context.MODE_PRIVATE);
        preferences.edit().putLong("transferRevision", preferences.getLong("transferRevision", 0) + 1).apply();
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        manager.createNotificationChannel(new NotificationChannel("received",
                context.getString(R.string.receive_channel), NotificationManager.IMPORTANCE_DEFAULT));
        if (!manager.areNotificationsEnabled()) return;
        PendingIntent open = PendingIntent.getActivity(context, refused ? 1 : 0,
                new Intent(context, refused ? ModuleSettingsActivity.class : MainActivity.class),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        String note = context.getString(refused ? R.string.refused_note : R.string.received_note);
        manager.notify(refused ? "refused" : "received", name.hashCode(), new Notification.Builder(context, "received")
                .setSmallIcon(R.drawable.ic_module)
                .setContentTitle(context.getString(refused ? R.string.refused : R.string.received))
                .setContentText(name).setStyle(new Notification.BigTextStyle().bigText(name + "\n" + note))
                .setContentIntent(open).setAutoCancel(true).setVisibility(Notification.VISIBILITY_PRIVATE).build());
    }
}
