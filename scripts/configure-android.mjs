import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';

const root = process.cwd();
const androidDir = path.join(root, 'android');
const appDir = path.join(androidDir, 'app');
const mainDir = path.join(appDir, 'src', 'main');
const manifestPath = path.join(mainDir, 'AndroidManifest.xml');
const resDir = path.join(mainDir, 'res');
const javaPkgDir = path.join(mainDir, 'java', 'com', 'ludostar', 'app');

if (!fs.existsSync(manifestPath)) {
  console.error('Android project not found. Run "npx cap add android" first.');
  process.exit(1);
}

// 1. Ensure required Android permissions, services, and receivers exist in AndroidManifest.xml
let manifest = fs.readFileSync(manifestPath, 'utf-8');
const requiredPermissions = [
  'android.permission.INTERNET',
  'android.permission.ACCESS_NETWORK_STATE',
  'android.permission.CAMERA',
  'android.permission.RECORD_AUDIO',
  'android.permission.MODIFY_AUDIO_SETTINGS',
  'android.permission.VIBRATE',
  'android.permission.POST_NOTIFICATIONS',
  'android.permission.WAKE_LOCK',
  'android.permission.FOREGROUND_SERVICE',
  'android.permission.FOREGROUND_SERVICE_REMOTE_MESSAGING',
  'android.permission.RECEIVE_BOOT_COMPLETED',
  'android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS',
];

const missingPerms = requiredPermissions.filter(
  (perm) => !manifest.includes(`android:name="${perm}"`)
);

if (missingPerms.length > 0) {
  const permTags = missingPerms
    .map((p) => `    <uses-permission android:name="${p}" />`)
    .join('\n');
  manifest = manifest.replace(
    /<application\b/,
    `${permTags}\n\n    <application`
  );
}

if (!manifest.includes('android.permission.WRITE_EXTERNAL_STORAGE')) {
  manifest = manifest.replace(
    /<application\b/,
    `    <uses-permission android:name="android.permission.WRITE_EXTERNAL_STORAGE" android:maxSdkVersion="28" />\n\n    <application`
  );
}

// Allow hardware camera/mic to be optional so devices/emulators without camera can still install
if (!manifest.includes('android.hardware.camera')) {
  manifest = manifest.replace(
    /<application\b/,
    `    <uses-feature android:name="android.hardware.camera" android:required="false" />\n    <uses-feature android:name="android.hardware.microphone" android:required="false" />\n\n    <application`
  );
}

// Ensure hardware acceleration is enabled on <application> for smooth WebView video playback
if (!manifest.includes('android:hardwareAccelerated=')) {
  manifest = manifest.replace(
    /<application\b/,
    '<application\n        android:hardwareAccelerated="true"'
  );
}

// Lock MainActivity to portrait orientation for consistent mobile & camera framing
if (!manifest.includes('android:screenOrientation=')) {
  manifest = manifest.replace(
    /android:name="\.MainActivity"/,
    `android:name=".MainActivity"\n            android:screenOrientation="portrait"`
  );
}

// Ensure WebView resizes cleanly instead of dismissing/covering input when keyboard stays open
if (!manifest.includes('android:windowSoftInputMode=')) {
  manifest = manifest.replace(
    /android:name="\.MainActivity"/,
    `android:name=".MainActivity"\n            android:windowSoftInputMode="adjustResize"`
  );
}

// Add 24/7 Background Notification Service, JobService & BootReceiver inside <application>
const bgServiceDecl = `        <service
            android:name=".LudoStarNotificationService"
            android:enabled="true"
            android:exported="false"
            android:stopWithTask="false"
            android:foregroundServiceType="remoteMessaging" />`;

const jobServiceDecl = `        <service
            android:name=".LudoStarSyncJobService"
            android:enabled="true"
            android:exported="false"
            android:permission="android.permission.BIND_JOB_SERVICE" />`;

const bootReceiverDecl = `        <receiver
            android:name=".BootReceiver"
            android:enabled="true"
            android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.BOOT_COMPLETED" />
                <action android:name="android.intent.action.MY_PACKAGE_REPLACED" />
                <action android:name="com.ludostar.app.RESTART_NOTIF_SERVICE" />
            </intent-filter>
        </receiver>`;

if (!manifest.includes('android:name=".LudoStarNotificationService"')) {
  manifest = manifest.replace('    </application>', `${bgServiceDecl}\n\n    </application>`);
}
if (!manifest.includes('android:name=".LudoStarSyncJobService"')) {
  manifest = manifest.replace('    </application>', `${jobServiceDecl}\n\n    </application>`);
}
if (!manifest.includes('android:name=".BootReceiver"')) {
  manifest = manifest.replace('    </application>', `${bootReceiverDecl}\n\n    </application>`);
}

fs.writeFileSync(manifestPath, manifest, 'utf-8');
console.log('Updated AndroidManifest.xml permissions, 24/7 background services, and portrait orientation.');

// 2. Write crisp monochrome white notification status bar icon (ic_stat_ludo.xml)
const drawableDir = path.join(resDir, 'drawable');
if (!fs.existsSync(drawableDir)) fs.mkdirSync(drawableDir, { recursive: true });
fs.writeFileSync(
  path.join(drawableDir, 'ic_stat_ludo.xml'),
  `<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp"
    android:height="24dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path
        android:fillColor="#FFFFFFFF"
        android:pathData="M12,2L14.8,8.1L21.5,9L16.6,13.6L17.9,20.2L12,17L6.1,20.2L7.4,13.6L2.5,9L9.2,8.1L12,2Z" />
</vector>
`,
  'utf-8'
);

if (!fs.existsSync(javaPkgDir)) {
  fs.mkdirSync(javaPkgDir, { recursive: true });
}

// 3. Write LudoStarNotificationService.java (24/7 Sticky Background Firestore Alert Service)
const notifServiceSource = `package com.ludostar.app;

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
import android.graphics.Color;
import android.os.Build;
import android.os.IBinder;
import android.os.SystemClock;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONArray;
import org.json.JSONObject;

public class LudoStarNotificationService extends Service {
    public static final String PREFS_NAME = "LudoStarPrefs";
    public static final String KEY_CONFIG_JSON = "config_json";
    public static final String CHANNEL_BG_SYNC = "ludo_bg_sync";
    public static final String CHANNEL_ALERTS = "ludo_chat_alerts";
    private static final int FG_NOTIFICATION_ID = 7001;
    private static final long POLL_INTERVAL_MS = 4500L;

    public static volatile boolean isRunning = false;

    private final AtomicBoolean keepPolling = new AtomicBoolean(false);
    private Thread pollThread;
    private static final Map<String, Boolean> memberOnlineCache = new HashMap<>();
    private static final Set<String> notifiedMessageIds = new HashSet<>();

    @Override
    public void onCreate() {
        super.onCreate();
        createNotificationChannels(this);
        startAsForeground();
        isRunning = true;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        createNotificationChannels(this);
        startAsForeground();
        isRunning = true;

        JSONObject cfg = loadConfig(this);
        if (cfg == null || !cfg.optBoolean("enabled", false)) {
            stopSelf();
            return START_NOT_STICKY;
        }

        startPollLoop();
        return START_STICKY;
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        super.onTaskRemoved(rootIntent);
        JSONObject cfg = loadConfig(this);
        if (cfg != null && cfg.optBoolean("enabled", false)) {
            scheduleServiceRestart(getApplicationContext(), 1500L);
            LudoStarSyncJobService.scheduleJob(getApplicationContext());
        }
    }

    @Override
    public void onTimeout(int startId, int fgsType) {
        LudoStarSyncJobService.scheduleJob(getApplicationContext());
        scheduleServiceRestart(getApplicationContext(), 3000L);
        stopSelf();
    }

    @Override
    public void onDestroy() {
        isRunning = false;
        keepPolling.set(false);
        if (pollThread != null) {
            pollThread.interrupt();
            pollThread = null;
        }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void startAsForeground() {
        Intent launchIntent = new Intent(this, MainActivity.class);
        launchIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        JSONObject cfg = loadConfig(this);
        if (cfg != null && cfg.optBoolean("stayInChat", false)) {
            launchIntent.putExtra("open_chat", true);
        }
        PendingIntent pendingIntent = PendingIntent.getActivity(
                this,
                0,
                launchIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        Notification notification = new NotificationCompat.Builder(this, CHANNEL_BG_SYNC)
                .setSmallIcon(R.drawable.ic_stat_ludo)
                .setContentTitle("Ludo Star")
                .setContentText("Live alerts active")
                .setOngoing(true)
                .setSilent(true)
                .setPriority(NotificationCompat.PRIORITY_MIN)
                .setCategory(NotificationCompat.CATEGORY_SERVICE)
                .setContentIntent(pendingIntent)
                .build();

        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(
                    FG_NOTIFICATION_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING
            );
        } else {
            startForeground(FG_NOTIFICATION_ID, notification);
        }
    }

    private synchronized void startPollLoop() {
        if (keepPolling.get() && pollThread != null && pollThread.isAlive()) {
            return;
        }
        keepPolling.set(true);
        pollThread = new Thread(() -> {
            int tick = 0;
            while (keepPolling.get()) {
                try {
                    boolean checkMembers = (tick % 2 == 0);
                    boolean shouldContinue = pollOnce(getApplicationContext(), checkMembers);
                    if (!shouldContinue) {
                        stopSelf();
                        break;
                    }
                } catch (Throwable ignored) {
                    // Keep running gracefully across transient offline periods
                }
                tick++;
                try {
                    Thread.sleep(POLL_INTERVAL_MS);
                } catch (InterruptedException ignored) {
                    if (!keepPolling.get()) break;
                }
            }
        }, "LudoStarNotifPoll");
        pollThread.setDaemon(true);
        pollThread.start();
    }

    public static void scheduleServiceRestart(Context ctx, long delayMs) {
        try {
            Intent intent = new Intent(ctx, BootReceiver.class);
            intent.setAction(BootReceiver.ACTION_RESTART_SERVICE);
            PendingIntent pi = PendingIntent.getBroadcast(
                    ctx,
                    7002,
                    intent,
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
            );
            AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
            if (am != null) {
                am.set(
                        AlarmManager.ELAPSED_REALTIME_WAKEUP,
                        SystemClock.elapsedRealtime() + delayMs,
                        pi
                );
            }
        } catch (Throwable ignored) {
        }
    }

    public static void createNotificationChannels(Context ctx) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        NotificationChannel bgChannel = new NotificationChannel(
                CHANNEL_BG_SYNC,
                "Background Sync",
                NotificationManager.IMPORTANCE_MIN
        );
        bgChannel.setDescription("Keeps live message alerts connected 24/7.");
        bgChannel.setShowBadge(false);
        bgChannel.enableVibration(false);
        bgChannel.setSound(null, null);
        bgChannel.setLockscreenVisibility(Notification.VISIBILITY_SECRET);
        nm.createNotificationChannel(bgChannel);

        NotificationChannel alertChannel = new NotificationChannel(
                CHANNEL_ALERTS,
                "Chat & Match Alerts",
                NotificationManager.IMPORTANCE_HIGH
        );
        alertChannel.setDescription("Pop-up alerts for incoming chat messages and online status.");
        alertChannel.setShowBadge(true);
        alertChannel.enableLights(true);
        alertChannel.setLightColor(Color.rgb(251, 191, 36));
        alertChannel.enableVibration(true);
        alertChannel.setVibrationPattern(new long[]{0L, 180L, 80L, 180L});
        alertChannel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        nm.createNotificationChannel(alertChannel);
    }

    public static void postHeadsUpNotification(
            Context ctx,
            int notifId,
            String title,
            String body,
            boolean vibrate
    ) {
        createNotificationChannels(ctx);
        if (!NotificationManagerCompat.from(ctx).areNotificationsEnabled()) return;

        Intent launchIntent = new Intent(ctx, MainActivity.class);
        launchIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        launchIntent.putExtra("open_chat", true);
        PendingIntent pi = PendingIntent.getActivity(
                ctx,
                notifId,
                launchIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        NotificationCompat.Builder builder = new NotificationCompat.Builder(ctx, CHANNEL_ALERTS)
                .setSmallIcon(R.drawable.ic_stat_ludo)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setAutoCancel(true)
                .setColor(Color.rgb(251, 191, 36))
                .setContentIntent(pi);

        if (vibrate) {
            builder.setDefaults(NotificationCompat.DEFAULT_ALL);
            builder.setVibrate(new long[]{0L, 180L, 80L, 180L});
        } else {
            builder.setDefaults(NotificationCompat.DEFAULT_SOUND | NotificationCompat.DEFAULT_LIGHTS);
        }

        try {
            NotificationManagerCompat.from(ctx).notify(notifId, builder.build());
        } catch (SecurityException ignored) {
        }
    }

    public static JSONObject loadConfig(Context ctx) {
        SharedPreferences prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String raw = prefs.getString(KEY_CONFIG_JSON, null);
        if (raw == null || raw.isEmpty()) return null;
        try {
            return new JSONObject(raw);
        } catch (Exception e) {
            return null;
        }
    }

    public static void seedChannelTimestampIfMissing(Context ctx, String channelCode) {
        if (channelCode == null || channelCode.isEmpty()) return;
        SharedPreferences prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String key = "last_msg_ts_" + channelCode;
        if (!prefs.contains(key)) {
            prefs.edit().putLong(key, System.currentTimeMillis()).apply();
        }
    }

    public static boolean pollOnce(Context ctx, boolean checkMembers) {
        JSONObject cfg = loadConfig(ctx);
        if (cfg == null || !cfg.optBoolean("enabled", false)) {
            return false;
        }

        String projectId = cfg.optString("firebaseProjectId", "");
        String databaseId = cfg.optString("firestoreDatabaseId", "(default)");
        String apiKey = cfg.optString("firebaseApiKey", "");
        String guestId = cfg.optString("guestId", "");
        if (projectId.isEmpty() || apiKey.isEmpty() || guestId.isEmpty()) {
            return true;
        }

        boolean panelNotif = cfg.optBoolean("panelNotification", true);
        boolean chatPreview = cfg.optBoolean("chatPreview", true);
        boolean discreetMode = cfg.optBoolean("discreetMode", false);
        boolean vibration = cfg.optBoolean("vibration", true);
        boolean notifyOnline = cfg.optBoolean("notifyOnline", true);

        List<String> channels = new ArrayList<>();
        String activeCode = cfg.optString("channelCode", "").trim();
        if (!activeCode.isEmpty()) {
            channels.add(activeCode);
        }
        JSONArray savedArr = cfg.optJSONArray("savedChannels");
        if (savedArr != null) {
            for (int i = 0; i < savedArr.length() && channels.size() < 4; i++) {
                String c = savedArr.optString(i, "").trim();
                if (!c.isEmpty() && !channels.contains(c)) {
                    channels.add(c);
                }
            }
        }
        if (channels.isEmpty()) {
            return true;
        }

        SharedPreferences prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        boolean userViewingChatNow = MainActivity.isAppInForeground && MainActivity.isChatScreenVisible;

        for (String channelCode : channels) {
            seedChannelTimestampIfMissing(ctx, channelCode);
            long lastSeenTs = prefs.getLong("last_msg_ts_" + channelCode, System.currentTimeMillis());

            try {
                pollChannelMessages(
                        ctx,
                        prefs,
                        projectId,
                        databaseId,
                        apiKey,
                        channelCode,
                        guestId,
                        lastSeenTs,
                        panelNotif && !userViewingChatNow,
                        chatPreview,
                        discreetMode,
                        vibration
                );
            } catch (Throwable ignored) {
            }

            if (checkMembers && notifyOnline) {
                try {
                    pollChannelMembers(
                            ctx,
                            projectId,
                            databaseId,
                            apiKey,
                            channelCode,
                            guestId,
                            panelNotif && !userViewingChatNow,
                            discreetMode,
                            vibration
                    );
                } catch (Throwable ignored) {
                }
            }
        }

        return true;
    }

    private static void pollChannelMessages(
            Context ctx,
            SharedPreferences prefs,
            String projectId,
            String databaseId,
            String apiKey,
            String channelCode,
            String selfGuestId,
            long lastSeenTs,
            boolean allowSystemPopup,
            boolean chatPreview,
            boolean discreetMode,
            boolean vibration
    ) throws Exception {
        String encodedDb = URLEncoder.encode(databaseId, "UTF-8");
        String encodedCode = URLEncoder.encode(channelCode, "UTF-8");
        String encodedKey = URLEncoder.encode(apiKey, "UTF-8");
        String endpoint = "https://firestore.googleapis.com/v1/projects/"
                + projectId + "/databases/" + encodedDb
                + "/documents/channels/" + encodedCode + ":runQuery?key=" + encodedKey;

        JSONObject queryRoot = new JSONObject();
        JSONObject structuredQuery = new JSONObject();
        JSONArray fromArr = new JSONArray();
        fromArr.put(new JSONObject().put("collectionId", "messages"));
        structuredQuery.put("from", fromArr);
        JSONArray orderArr = new JSONArray();
        orderArr.put(new JSONObject()
                .put("field", new JSONObject().put("fieldPath", "createdAtMs"))
                .put("direction", "DESCENDING"));
        structuredQuery.put("orderBy", orderArr);
        structuredQuery.put("limit", 10);
        queryRoot.put("structuredQuery", structuredQuery);
        String bodyJson = queryRoot.toString();

        String resp = httpRequest("POST", endpoint, bodyJson);
        if (resp == null || resp.isEmpty()) return;

        JSONArray rows = new JSONArray(resp);
        long maxTs = lastSeenTs;
        List<JSONObject> newIncoming = new ArrayList<>();

        String initKey = "init_" + channelCode;
        String seenKey = "seen_ids_" + channelCode;
        boolean initialized = prefs.getBoolean(initKey, false);

        List<String> persistedSeenList = new ArrayList<>();
        Set<String> persistedSeenSet = new HashSet<>();
        String seenRaw = prefs.getString(seenKey, "");
        if (!seenRaw.isEmpty()) {
            for (String token : seenRaw.split(",")) {
                if (!token.isEmpty() && persistedSeenSet.add(token)) {
                    persistedSeenList.add(token);
                }
            }
        }

        boolean seenUpdated = false;
        long skewWindowCutoff = Math.max(0L, lastSeenTs - 300_000L);

        for (int i = 0; i < rows.length(); i++) {
            JSONObject row = rows.optJSONObject(i);
            if (row == null) continue;
            JSONObject doc = row.optJSONObject("document");
            if (doc == null) continue;
            JSONObject fields = doc.optJSONObject("fields");
            if (fields == null) continue;

            long createdAtMs = getIntField(fields, "createdAtMs", 0L);
            String msgId = getStringField(fields, "id", "");
            String senderId = getStringField(fields, "senderId", "");
            String dedupKey = !msgId.isEmpty() ? msgId : (createdAtMs + ":" + senderId);

            if (!initialized && createdAtMs <= lastSeenTs) {
                if (!dedupKey.isEmpty() && persistedSeenSet.add(dedupKey)) {
                    persistedSeenList.add(dedupKey);
                    seenUpdated = true;
                }
                continue;
            }

            if (createdAtMs <= skewWindowCutoff) continue;
            if (!dedupKey.isEmpty() && (persistedSeenSet.contains(dedupKey) || notifiedMessageIds.contains(dedupKey))) {
                continue;
            }

            if (createdAtMs > maxTs) maxTs = createdAtMs;

            if (!dedupKey.isEmpty()) {
                if (notifiedMessageIds.size() > 150) {
                    notifiedMessageIds.clear();
                }
                notifiedMessageIds.add(dedupKey);
                if (persistedSeenSet.add(dedupKey)) {
                    persistedSeenList.add(dedupKey);
                    seenUpdated = true;
                }
            }

            if (senderId.isEmpty() || senderId.equals(selfGuestId)) continue;
            newIncoming.add(fields);
        }

        SharedPreferences.Editor editor = prefs.edit();
        boolean commitPrefs = false;
        if (!initialized) {
            editor.putBoolean(initKey, true);
            commitPrefs = true;
        }
        if (maxTs > lastSeenTs) {
            editor.putLong("last_msg_ts_" + channelCode, maxTs);
            commitPrefs = true;
        }
        if (seenUpdated) {
            if (persistedSeenList.size() > 60) {
                persistedSeenList = new ArrayList<>(
                        persistedSeenList.subList(persistedSeenList.size() - 60, persistedSeenList.size())
                );
            }
            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < persistedSeenList.size(); i++) {
                if (i > 0) sb.append(",");
                sb.append(persistedSeenList.get(i));
            }
            editor.putString(seenKey, sb.toString());
            commitPrefs = true;
        }
        if (commitPrefs) {
            editor.apply();
        }

        if (!allowSystemPopup || newIncoming.isEmpty()) {
            return;
        }

        // Notify in chronological order (oldest unseen first)
        for (int i = newIncoming.size() - 1; i >= 0; i--) {
            JSONObject fields = newIncoming.get(i);
            String senderName = getStringField(fields, "senderName", "New Message");
            String msgType = getStringField(fields, "type", "text");
            String msgText = getStringField(fields, "text", "");
            String caption = getStringField(fields, "caption", "");
            String msgId = getStringField(fields, "id", String.valueOf(i));

            String title;
            String body;
            if (discreetMode) {
                title = "Ludo Star";
                body = "Your bonus turn is ready! Tap to roll the dice.";
            } else if (!chatPreview) {
                title = senderName;
                if ("photo".equals(msgType)) body = "Sent a photo";
                else if ("video".equals(msgType)) body = "Sent a video";
                else if ("voice".equals(msgType)) body = "Sent a voice message";
                else body = "Sent a new message";
            } else {
                if ("photo".equals(msgType)) {
                    title = senderName + " sent a photo";
                    body = caption.isEmpty() ? "Tap to view photo" : caption;
                } else if ("video".equals(msgType)) {
                    title = senderName + " sent a video";
                    body = caption.isEmpty() ? "Tap to watch video" : caption;
                } else if ("voice".equals(msgType)) {
                    title = senderName + " sent a voice message";
                    body = "Tap to listen";
                } else {
                    title = senderName;
                    body = msgText.isEmpty() ? "Sent a new message" : msgText;
                }
            }

            int notifId = 8000 + Math.abs((channelCode + ":" + msgId).hashCode() % 10000);
            postHeadsUpNotification(ctx, notifId, title, body, vibration);
        }
    }

    private static void pollChannelMembers(
            Context ctx,
            String projectId,
            String databaseId,
            String apiKey,
            String channelCode,
            String selfGuestId,
            boolean allowSystemPopup,
            boolean discreetMode,
            boolean vibration
    ) throws Exception {
        String encodedDb = URLEncoder.encode(databaseId, "UTF-8");
        String encodedCode = URLEncoder.encode(channelCode, "UTF-8");
        String encodedKey = URLEncoder.encode(apiKey, "UTF-8");
        String endpoint = "https://firestore.googleapis.com/v1/projects/"
                + projectId + "/databases/" + encodedDb
                + "/documents/channels/" + encodedCode + "/members?pageSize=10&key=" + encodedKey;

        String resp = httpRequest("GET", endpoint, null);
        if (resp == null || resp.isEmpty()) return;

        JSONObject root = new JSONObject(resp);
        JSONArray docs = root.optJSONArray("documents");
        if (docs == null) return;

        for (int i = 0; i < docs.length(); i++) {
            JSONObject doc = docs.optJSONObject(i);
            if (doc == null) continue;
            JSONObject fields = doc.optJSONObject("fields");
            if (fields == null) continue;

            String memberId = getStringField(fields, "id", "");
            if (memberId.isEmpty() || memberId.equals(selfGuestId)) continue;

            String memberName = getStringField(fields, "guestName", "Partner");
            boolean online = getBoolField(fields, "online", false);
            String cacheKey = channelCode + ":" + memberId;

            Boolean prev = memberOnlineCache.get(cacheKey);
            memberOnlineCache.put(cacheKey, online);

            if (prev != null && !prev && online && allowSystemPopup) {
                String title = discreetMode ? "Ludo Star" : memberName + " is online";
                String body = discreetMode
                        ? "A friend joined the match table!"
                        : "Came online in chat";
                int notifId = 19000 + Math.abs(cacheKey.hashCode() % 1000);
                postHeadsUpNotification(ctx, notifId, title, body, vibration);
            }
        }
    }

    private static String httpRequest(String method, String endpoint, String jsonBody) throws Exception {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(endpoint);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod(method);
            conn.setConnectTimeout(8000);
            conn.setReadTimeout(8000);
            conn.setRequestProperty("Accept", "application/json");
            if (jsonBody != null) {
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", "application/json; charset=UTF-8");
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(jsonBody.getBytes(StandardCharsets.UTF_8));
                }
            }

            int status = conn.getResponseCode();
            if (status < 200 || status >= 300) {
                return null;
            }

            InputStream is = conn.getInputStream();
            StringBuilder sb = new StringBuilder();
            try (BufferedReader br = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8))) {
                String line;
                while ((line = br.readLine()) != null) {
                    sb.append(line);
                }
            }
            return sb.toString();
        } finally {
            if (conn != null) {
                conn.disconnect();
            }
        }
    }

    private static String getStringField(JSONObject fields, String key, String fallback) {
        JSONObject obj = fields.optJSONObject(key);
        if (obj == null) return fallback;
        return obj.optString("stringValue", fallback);
    }

    private static long getIntField(JSONObject fields, String key, long fallback) {
        JSONObject obj = fields.optJSONObject(key);
        if (obj == null) return fallback;
        String val = obj.optString("integerValue", "");
        if (!val.isEmpty()) {
            try {
                return Long.parseLong(val);
            } catch (NumberFormatException ignored) {
            }
        }
        return obj.optLong("integerValue", fallback);
    }

    private static boolean getBoolField(JSONObject fields, String key, boolean fallback) {
        JSONObject obj = fields.optJSONObject(key);
        if (obj == null) return fallback;
        return obj.optBoolean("booleanValue", fallback);
    }
}
`;
fs.writeFileSync(path.join(javaPkgDir, 'LudoStarNotificationService.java'), notifServiceSource, 'utf-8');

// 4. Write LudoStarSyncJobService.java (Resilient JobScheduler fallback for Android Doze / Boot)
const jobServiceSource = `package com.ludostar.app;

import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import androidx.core.content.ContextCompat;
import org.json.JSONObject;

public class LudoStarSyncJobService extends JobService {
    private static final int JOB_ID = 7101;

    public static void scheduleJob(Context ctx) {
        try {
            JobScheduler scheduler = (JobScheduler) ctx.getSystemService(Context.JOB_SCHEDULER_SERVICE);
            if (scheduler == null) return;
            ComponentName component = new ComponentName(ctx, LudoStarSyncJobService.class);
            JobInfo.Builder builder = new JobInfo.Builder(JOB_ID, component)
                    .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                    .setPersisted(true);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                builder.setPeriodic(15 * 60 * 1000L, 5 * 60 * 1000L);
            } else {
                builder.setPeriodic(15 * 60 * 1000L);
            }
            scheduler.schedule(builder.build());
        } catch (Throwable ignored) {
        }
    }

    public static void cancelJob(Context ctx) {
        try {
            JobScheduler scheduler = (JobScheduler) ctx.getSystemService(Context.JOB_SCHEDULER_SERVICE);
            if (scheduler != null) {
                scheduler.cancel(JOB_ID);
            }
        } catch (Throwable ignored) {
        }
    }

    @Override
    public boolean onStartJob(final JobParameters params) {
        new Thread(() -> {
            try {
                JSONObject cfg = LudoStarNotificationService.loadConfig(getApplicationContext());
                if (cfg != null && cfg.optBoolean("enabled", false)) {
                    LudoStarNotificationService.pollOnce(getApplicationContext(), true);
                    if (!LudoStarNotificationService.isRunning) {
                        try {
                            ContextCompat.startForegroundService(
                                    getApplicationContext(),
                                    new Intent(getApplicationContext(), LudoStarNotificationService.class)
                            );
                        } catch (Throwable ignored) {
                        }
                    }
                }
            } finally {
                jobFinished(params, false);
            }
        }, "LudoStarSyncJob").start();
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        return true;
    }
}
`;
fs.writeFileSync(path.join(javaPkgDir, 'LudoStarSyncJobService.java'), jobServiceSource, 'utf-8');

// 5. Write BootReceiver.java (Auto-resumes 24/7 alerts on boot, app update, or task swipe restart)
const bootReceiverSource = `package com.ludostar.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import androidx.core.content.ContextCompat;
import org.json.JSONObject;

public class BootReceiver extends BroadcastReceiver {
    public static final String ACTION_RESTART_SERVICE = "com.ludostar.app.RESTART_NOTIF_SERVICE";

    @Override
    public void onReceive(Context context, Intent intent) {
        JSONObject cfg = LudoStarNotificationService.loadConfig(context);
        if (cfg == null || !cfg.optBoolean("enabled", false)) {
            return;
        }
        LudoStarSyncJobService.scheduleJob(context);
        try {
            Intent serviceIntent = new Intent(context, LudoStarNotificationService.class);
            ContextCompat.startForegroundService(context, serviceIntent);
        } catch (Throwable ignored) {
            // Android 15 background FGS restriction fallback handled by LudoStarSyncJobService
        }
    }
}
`;
fs.writeFileSync(path.join(javaPkgDir, 'BootReceiver.java'), bootReceiverSource, 'utf-8');

// 6. Configure MainActivity.java for WebView camera/audio, portrait lock, and LudoNative Notification Bridge
const mainActivityPath = path.join(javaPkgDir, 'MainActivity.java');
const mainActivitySource = `package com.ludostar.app;

import android.Manifest;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.PowerManager;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Base64;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import androidx.annotation.NonNull;
import androidx.core.app.ActivityCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;
import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
    private static final int NOTIFICATION_PERMISSION_REQUEST_CODE = 1001;
    private static final int MEDIA_PERMISSION_REQUEST_CODE = 1002;
    private static final String KEY_ASKED_NOTIF_PERM = "asked_notif_perm";
    private static final String KEY_ASKED_BATTERY_OPT = "asked_battery_opt";
    private PermissionRequest pendingWebPermissionRequest;
    private boolean startupPromptTriggered = false;
    private volatile boolean pendingOpenChat = false;

    public static volatile boolean isAppInForeground = false;
    public static volatile boolean isChatScreenVisible = false;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_PORTRAIT);
        LudoStarNotificationService.createNotificationChannels(this);

        if (this.bridge != null && this.bridge.getWebView() != null) {
            WebView webView = this.bridge.getWebView();
            configureWebViewSettings(webView);
            webView.addJavascriptInterface(new LudoNativeBridge(), "LudoNative");
            webView.setWebChromeClient(new BridgeWebChromeClient(this.bridge) {
                @Override
                public void onPermissionRequest(final PermissionRequest request) {
                    handleWebPermissionRequest(request);
                }

                @Override
                public Bitmap getDefaultVideoPoster() {
                    return Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888);
                }
            });
            webView.postDelayed(this::promptStartupPermissionsIfNeeded, 750);
        }

        handleIncomingIntent(getIntent());
    }

    @Override
    public void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIncomingIntent(intent);
    }

    private void handleIncomingIntent(Intent intent) {
        if (intent == null || !intent.getBooleanExtra("open_chat", false)) {
            return;
        }
        intent.removeExtra("open_chat");
        JSONObject cfg = LudoStarNotificationService.loadConfig(this);
        if (cfg != null && cfg.optBoolean("stayInChat", false)) {
            pendingOpenChat = true;
            if (this.bridge != null && this.bridge.getWebView() != null) {
                final WebView webView = this.bridge.getWebView();
                runOnUiThread(() -> webView.evaluateJavascript(
                        "window.dispatchEvent(new CustomEvent('ludostar:open-chat-from-notification'));",
                        null
                ));
            }
        }
    }

    private void setWebVisibilityGuard(boolean active) {
        if (this.bridge == null || this.bridge.getWebView() == null) return;
        final WebView webView = this.bridge.getWebView();
        runOnUiThread(() -> webView.evaluateJavascript(
                "window.__ludostarPickingMedia = " + (active ? "true" : "false") + ";",
                null
        ));
    }

    private void promptStartupPermissionsIfNeeded() {
        if (startupPromptTriggered || isFinishing() || isDestroyed()) return;
        startupPromptTriggered = true;

        SharedPreferences prefs = getSharedPreferences(
                LudoStarNotificationService.PREFS_NAME,
                Context.MODE_PRIVATE
        );

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            boolean notifGranted = ContextCompat.checkSelfPermission(
                    this,
                    Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED;

            if (!notifGranted) {
                boolean askedBefore = prefs.getBoolean(KEY_ASKED_NOTIF_PERM, false);
                boolean canShowRationale = ActivityCompat.shouldShowRequestPermissionRationale(
                        this,
                        Manifest.permission.POST_NOTIFICATIONS
                );
                if (!askedBefore || canShowRationale) {
                    prefs.edit().putBoolean(KEY_ASKED_NOTIF_PERM, true).apply();
                    setWebVisibilityGuard(true);
                    ActivityCompat.requestPermissions(
                            this,
                            new String[]{Manifest.permission.POST_NOTIFICATIONS},
                            NOTIFICATION_PERMISSION_REQUEST_CODE
                    );
                    return;
                }
            }
        }

        promptBatteryOptimizationIfNeeded();
    }

    private void promptBatteryOptimizationIfNeeded() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M || isFinishing() || isDestroyed()) return;
        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        if (pm != null && pm.isIgnoringBatteryOptimizations(getPackageName())) return;

        SharedPreferences prefs = getSharedPreferences(
                LudoStarNotificationService.PREFS_NAME,
                Context.MODE_PRIVATE
        );
        if (prefs.getBoolean(KEY_ASKED_BATTERY_OPT, false)) return;
        prefs.edit().putBoolean(KEY_ASKED_BATTERY_OPT, true).apply();

        try {
            setWebVisibilityGuard(true);
            Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
            intent.setData(Uri.parse("package:" + getPackageName()));
            startActivity(intent);
        } catch (Throwable ignored) {
            setWebVisibilityGuard(false);
        }
    }

    private void configureWebViewSettings(WebView webView) {
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(true);
        settings.setJavaScriptCanOpenWindowsAutomatically(true);
        webView.setLayerType(View.LAYER_TYPE_HARDWARE, null);
    }

    private String resolveNotificationPermissionState() {
        boolean systemEnabled = NotificationManagerCompat.from(this).areNotificationsEnabled();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            boolean granted = ContextCompat.checkSelfPermission(
                    this,
                    Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED;
            if (granted && systemEnabled) {
                return "granted";
            }
            if (!granted) {
                SharedPreferences prefs = getSharedPreferences(
                        LudoStarNotificationService.PREFS_NAME,
                        Context.MODE_PRIVATE
                );
                boolean askedBefore = prefs.getBoolean(KEY_ASKED_NOTIF_PERM, false);
                boolean canShowRationale = ActivityCompat.shouldShowRequestPermissionRationale(
                        this,
                        Manifest.permission.POST_NOTIFICATIONS
                );
                return (askedBefore && !canShowRationale) ? "denied" : "default";
            }
            return "denied";
        }
        return systemEnabled ? "granted" : "denied";
    }

    private void notifyWebPermissionResult(final String state) {
        if (this.bridge == null || this.bridge.getWebView() == null) return;
        final WebView webView = this.bridge.getWebView();
        runOnUiThread(() -> webView.evaluateJavascript(
                "window.__onLudoNativePermissionResult && window.__onLudoNativePermissionResult('"
                        + state + "'); window.dispatchEvent(new CustomEvent('ludostar:native-permission', { detail: '"
                        + state + "' }));",
                null
        ));
    }

    private void startNotifServiceIfEnabled() {
        JSONObject cfg = LudoStarNotificationService.loadConfig(this);
        if (cfg != null
                && cfg.optBoolean("enabled", false)
                && "granted".equals(resolveNotificationPermissionState())) {
            LudoStarSyncJobService.scheduleJob(this);
            try {
                ContextCompat.startForegroundService(
                        this,
                        new Intent(this, LudoStarNotificationService.class)
                );
            } catch (Throwable ignored) {
            }
        }
    }

    public class LudoNativeBridge {
        @JavascriptInterface
        public boolean isNativeAndroid() {
            return true;
        }

        @JavascriptInterface
        public String getNotificationPermissionState() {
            return resolveNotificationPermissionState();
        }

        @JavascriptInterface
        public void requestNotificationPermission() {
            runOnUiThread(() -> {
                String current = resolveNotificationPermissionState();
                if ("granted".equals(current)) {
                    startNotifServiceIfEnabled();
                    notifyWebPermissionResult("granted");
                    return;
                }

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                        && ContextCompat.checkSelfPermission(
                                MainActivity.this,
                                Manifest.permission.POST_NOTIFICATIONS
                        ) != PackageManager.PERMISSION_GRANTED) {
                    SharedPreferences prefs = getSharedPreferences(
                            LudoStarNotificationService.PREFS_NAME,
                            Context.MODE_PRIVATE
                    );
                    boolean askedBefore = prefs.getBoolean(KEY_ASKED_NOTIF_PERM, false);
                    boolean canShowRationale = ActivityCompat.shouldShowRequestPermissionRationale(
                            MainActivity.this,
                            Manifest.permission.POST_NOTIFICATIONS
                    );
                    if (!askedBefore || canShowRationale) {
                        prefs.edit().putBoolean(KEY_ASKED_NOTIF_PERM, true).apply();
                        setWebVisibilityGuard(true);
                        ActivityCompat.requestPermissions(
                                MainActivity.this,
                                new String[]{Manifest.permission.POST_NOTIFICATIONS},
                                NOTIFICATION_PERMISSION_REQUEST_CODE
                        );
                        return;
                    }
                }

                openNotificationSettings();
            });
        }

        @JavascriptInterface
        public void openNotificationSettings() {
            runOnUiThread(() -> {
                setWebVisibilityGuard(true);
                try {
                    Intent intent = new Intent();
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        intent.setAction(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
                        intent.putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName());
                    } else {
                        intent.setAction(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                        intent.setData(Uri.parse("package:" + getPackageName()));
                    }
                    startActivity(intent);
                } catch (Throwable t) {
                    openAppDetailsSettings();
                }
            });
        }

        @JavascriptInterface
        public void openNotificationChannelSettings() {
            runOnUiThread(() -> {
                LudoStarNotificationService.createNotificationChannels(MainActivity.this);
                setWebVisibilityGuard(true);
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        Intent intent = new Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS);
                        intent.putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName());
                        intent.putExtra(
                                Settings.EXTRA_CHANNEL_ID,
                                LudoStarNotificationService.CHANNEL_ALERTS
                        );
                        startActivity(intent);
                        return;
                    }
                } catch (Throwable ignored) {
                }
                openNotificationSettings();
            });
        }

        @JavascriptInterface
        public boolean isIgnoringBatteryOptimizations() {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true;
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            return pm != null && pm.isIgnoringBatteryOptimizations(getPackageName());
        }

        @JavascriptInterface
        public void requestIgnoreBatteryOptimizations() {
            runOnUiThread(() -> {
                if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return;
                setWebVisibilityGuard(true);
                try {
                    Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
                    intent.setData(Uri.parse("package:" + getPackageName()));
                    startActivity(intent);
                } catch (Throwable t) {
                    try {
                        startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
                    } catch (Throwable ignored) {
                        openAppDetailsSettings();
                    }
                }
            });
        }

        @JavascriptInterface
        public void openAppDetailsSettings() {
            runOnUiThread(() -> {
                setWebVisibilityGuard(true);
                try {
                    Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                    intent.setData(Uri.parse("package:" + getPackageName()));
                    startActivity(intent);
                } catch (Throwable ignored) {
                    setWebVisibilityGuard(false);
                }
            });
        }

        @JavascriptInterface
        public boolean isBackgroundServiceRunning() {
            return LudoStarNotificationService.isRunning;
        }

        @JavascriptInterface
        public void setChatScreenActive(boolean active) {
            isChatScreenVisible = active;
        }

        @JavascriptInterface
        public boolean consumePendingOpenChat() {
            boolean current = pendingOpenChat;
            pendingOpenChat = false;
            return current;
        }

        @JavascriptInterface
        public void updateNotificationConfig(String jsonConfig) {
            if (jsonConfig == null || jsonConfig.isEmpty()) return;
            SharedPreferences prefs = getSharedPreferences(
                    LudoStarNotificationService.PREFS_NAME,
                    Context.MODE_PRIVATE
            );
            prefs.edit().putString(LudoStarNotificationService.KEY_CONFIG_JSON, jsonConfig).apply();

            try {
                JSONObject cfg = new JSONObject(jsonConfig);
                String activeCode = cfg.optString("channelCode", "").trim();
                if (!activeCode.isEmpty()) {
                    LudoStarNotificationService.seedChannelTimestampIfMissing(
                            MainActivity.this,
                            activeCode
                    );
                }
                JSONArray savedArr = cfg.optJSONArray("savedChannels");
                if (savedArr != null) {
                    for (int i = 0; i < savedArr.length(); i++) {
                        String c = savedArr.optString(i, "").trim();
                        if (!c.isEmpty()) {
                            LudoStarNotificationService.seedChannelTimestampIfMissing(
                                    MainActivity.this,
                                    c
                            );
                        }
                    }
                }

                boolean enabled = cfg.optBoolean("enabled", false);
                runOnUiThread(() -> {
                    if (enabled && "granted".equals(resolveNotificationPermissionState())) {
                        startNotifServiceIfEnabled();
                    } else if (!enabled) {
                        LudoStarSyncJobService.cancelJob(MainActivity.this);
                        stopService(new Intent(MainActivity.this, LudoStarNotificationService.class));
                    }
                });
            } catch (Throwable ignored) {
            }
        }

        @JavascriptInterface
        public void sendTestNotification(String title, String body, boolean vibrate) {
            LudoStarNotificationService.postHeadsUpNotification(
                    MainActivity.this,
                    9001,
                    (title == null || title.isEmpty()) ? "Ludo Star" : title,
                    (body == null || body.isEmpty()) ? "Chat notifications active 24/7" : body,
                    vibrate
            );
        }

        @JavascriptInterface
        public boolean saveMediaToDownloads(String dataUrl, String fileName, String mimeType) {
            if (dataUrl == null || dataUrl.isEmpty()) return false;
            try {
                String base64Part = dataUrl;
                int commaIdx = dataUrl.indexOf(',');
                if (commaIdx >= 0) {
                    base64Part = dataUrl.substring(commaIdx + 1);
                }
                byte[] bytes = Base64.decode(base64Part, Base64.DEFAULT);
                if (bytes == null || bytes.length == 0) return false;

                String safeName = (fileName == null || fileName.trim().isEmpty())
                        ? ("LudoStar_" + System.currentTimeMillis() + ".jpg")
                        : fileName.replaceAll("[^a-zA-Z0-9._-]", "_");
                String safeMime = (mimeType == null || mimeType.trim().isEmpty())
                        ? "application/octet-stream"
                        : mimeType.split(";")[0].trim();

                boolean isImage = safeMime.startsWith("image/");
                boolean isVideo = safeMime.startsWith("video/");
                boolean isAudio = safeMime.startsWith("audio/");

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ContentResolver resolver = getContentResolver();
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.MediaColumns.DISPLAY_NAME, safeName);
                    values.put(MediaStore.MediaColumns.MIME_TYPE, safeMime);
                    String relDir = isImage
                            ? (Environment.DIRECTORY_PICTURES + "/LudoStar")
                            : isVideo
                            ? (Environment.DIRECTORY_MOVIES + "/LudoStar")
                            : isAudio
                            ? (Environment.DIRECTORY_MUSIC + "/LudoStar")
                            : (Environment.DIRECTORY_DOWNLOADS + "/LudoStar");
                    values.put(MediaStore.MediaColumns.RELATIVE_PATH, relDir);
                    values.put(MediaStore.MediaColumns.IS_PENDING, 1);

                    Uri collection = isImage
                            ? MediaStore.Images.Media.EXTERNAL_CONTENT_URI
                            : isVideo
                            ? MediaStore.Video.Media.EXTERNAL_CONTENT_URI
                            : isAudio
                            ? MediaStore.Audio.Media.EXTERNAL_CONTENT_URI
                            : MediaStore.Downloads.EXTERNAL_CONTENT_URI;

                    Uri itemUri = resolver.insert(collection, values);
                    if (itemUri == null) return false;

                    try (OutputStream os = resolver.openOutputStream(itemUri)) {
                        if (os == null) {
                            resolver.delete(itemUri, null, null);
                            return false;
                        }
                        os.write(bytes);
                        os.flush();
                    } catch (Throwable writeErr) {
                        resolver.delete(itemUri, null, null);
                        return false;
                    }

                    ContentValues completed = new ContentValues();
                    completed.put(MediaStore.MediaColumns.IS_PENDING, 0);
                    resolver.update(itemUri, completed, null, null);
                    return true;
                }

                String dirType = isImage
                        ? Environment.DIRECTORY_PICTURES
                        : isVideo
                        ? Environment.DIRECTORY_MOVIES
                        : Environment.DIRECTORY_DOWNLOADS;
                boolean hasLegacyWritePerm = ContextCompat.checkSelfPermission(
                        MainActivity.this,
                        Manifest.permission.WRITE_EXTERNAL_STORAGE
                ) == PackageManager.PERMISSION_GRANTED;

                File baseDir = hasLegacyWritePerm
                        ? Environment.getExternalStoragePublicDirectory(dirType)
                        : getExternalFilesDir(dirType);
                if (baseDir == null) return false;

                File targetDir = new File(baseDir, "LudoStar");
                if (!targetDir.exists() && !targetDir.mkdirs()) {
                    return false;
                }

                File outFile = new File(targetDir, safeName);
                try (FileOutputStream fos = new FileOutputStream(outFile)) {
                    fos.write(bytes);
                    fos.flush();
                }

                MediaScannerConnection.scanFile(
                        MainActivity.this,
                        new String[]{outFile.getAbsolutePath()},
                        new String[]{safeMime},
                        null
                );
                return true;
            } catch (Throwable ignored) {
                return false;
            }
        }

        @JavascriptInterface
        public String cacheVideoFile(String dataUrl, String fileName) {
            if (dataUrl == null || dataUrl.isEmpty()) return null;
            try {
                String base64Part = dataUrl;
                int commaIdx = dataUrl.indexOf(',');
                if (commaIdx >= 0) {
                    base64Part = dataUrl.substring(commaIdx + 1);
                }
                byte[] bytes = Base64.decode(base64Part, Base64.DEFAULT);
                if (bytes == null || bytes.length == 0) return null;

                File cacheDir = new File(getCacheDir(), "chat_media");
                if (!cacheDir.exists() && !cacheDir.mkdirs()) {
                    return null;
                }

                File[] existing = cacheDir.listFiles();
                if (existing != null && existing.length > 6) {
                    Arrays.sort(existing, (a, b) -> Long.compare(a.lastModified(), b.lastModified()));
                    for (int i = 0; i < existing.length - 6; i++) {
                        try {
                            existing[i].delete();
                        } catch (Throwable ignored) {
                        }
                    }
                }

                String rawName = (fileName == null || fileName.trim().isEmpty())
                        ? ("snap_" + System.currentTimeMillis() + ".mp4")
                        : fileName.replaceAll("[^a-zA-Z0-9._-]", "_");
                String lower = rawName.toLowerCase();
                if (!lower.endsWith(".mp4")
                        && !lower.endsWith(".webm")
                        && !lower.endsWith(".mov")
                        && !lower.endsWith(".m4v")
                        && !lower.endsWith(".3gp")
                        && !lower.endsWith(".mkv")) {
                    rawName = rawName + ".mp4";
                }

                File outFile = new File(cacheDir, rawName);
                try (FileOutputStream fos = new FileOutputStream(outFile)) {
                    fos.write(bytes);
                    fos.flush();
                }

                return "/_capacitor_file_" + outFile.getAbsolutePath();
            } catch (Throwable ignored) {
                return null;
            }
        }
    }

    private void handleWebPermissionRequest(final PermissionRequest request) {
        List<String> requestedResources = Arrays.asList(request.getResources());
        boolean wantsVideo = requestedResources.contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE);
        boolean wantsAudio = requestedResources.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE);

        List<String> missingAndroidPermissions = new ArrayList<>();
        if (wantsVideo && ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA)
                != PackageManager.PERMISSION_GRANTED) {
            missingAndroidPermissions.add(Manifest.permission.CAMERA);
        }
        if (wantsAudio && ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
                != PackageManager.PERMISSION_GRANTED) {
            missingAndroidPermissions.add(Manifest.permission.RECORD_AUDIO);
        }

        if (missingAndroidPermissions.isEmpty()) {
            runOnUiThread(() -> request.grant(request.getResources()));
            return;
        }

        if (pendingWebPermissionRequest != null) {
            pendingWebPermissionRequest.deny();
            pendingWebPermissionRequest = null;
        }

        pendingWebPermissionRequest = request;
        setWebVisibilityGuard(true);
        ActivityCompat.requestPermissions(
                this,
                missingAndroidPermissions.toArray(new String[0]),
                MEDIA_PERMISSION_REQUEST_CODE
        );
    }

    @Override
    public void onRequestPermissionsResult(
            int requestCode,
            @NonNull String[] permissions,
            @NonNull int[] grantResults
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == NOTIFICATION_PERMISSION_REQUEST_CODE) {
            String state = resolveNotificationPermissionState();
            if ("granted".equals(state)) {
                startNotifServiceIfEnabled();
                if (this.bridge != null && this.bridge.getWebView() != null) {
                    this.bridge.getWebView().postDelayed(this::promptBatteryOptimizationIfNeeded, 350);
                }
            }
            if (this.bridge != null && this.bridge.getWebView() != null) {
                this.bridge.getWebView().postDelayed(() -> setWebVisibilityGuard(false), 600);
            } else {
                setWebVisibilityGuard(false);
            }
            notifyWebPermissionResult(state);
            return;
        }

        if (requestCode == MEDIA_PERMISSION_REQUEST_CODE) {
            if (this.bridge != null && this.bridge.getWebView() != null) {
                this.bridge.getWebView().postDelayed(() -> setWebVisibilityGuard(false), 600);
            } else {
                setWebVisibilityGuard(false);
            }
            if (pendingWebPermissionRequest == null) {
                return;
            }
            PermissionRequest request = pendingWebPermissionRequest;
            pendingWebPermissionRequest = null;

            List<String> requested = Arrays.asList(request.getResources());
            List<String> grantedResources = new ArrayList<>();

            for (String res : requested) {
                if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(res)) {
                    if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA)
                            == PackageManager.PERMISSION_GRANTED) {
                        grantedResources.add(res);
                    }
                } else if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(res)) {
                    if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
                            == PackageManager.PERMISSION_GRANTED) {
                        grantedResources.add(res);
                    }
                } else {
                    grantedResources.add(res);
                }
            }

            if (!grantedResources.isEmpty()) {
                runOnUiThread(() -> request.grant(grantedResources.toArray(new String[0])));
            } else {
                runOnUiThread(request::deny);
            }
        }
    }

    @Override
    public void onStart() {
        super.onStart();
        if (this.bridge != null && this.bridge.getWebView() != null) {
            configureWebViewSettings(this.bridge.getWebView());
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        isAppInForeground = true;
        startNotifServiceIfEnabled();
        if (this.bridge != null && this.bridge.getWebView() != null) {
            final WebView webView = this.bridge.getWebView();
            webView.postDelayed(() -> setWebVisibilityGuard(false), 600);
            webView.evaluateJavascript(
                    "window.dispatchEvent(new CustomEvent('ludostar:native-resume'));",
                    null
            );
        }
    }

    @Override
    public void onPause() {
        isAppInForeground = false;
        super.onPause();
    }

    @Override
    public void onDestroy() {
        isAppInForeground = false;
        isChatScreenVisible = false;
        if (pendingWebPermissionRequest != null) {
            pendingWebPermissionRequest.deny();
            pendingWebPermissionRequest = null;
        }
        super.onDestroy();
    }
}
`;
fs.writeFileSync(mainActivityPath, mainActivitySource, 'utf-8');
console.log('Configured MainActivity, 24/7 NotificationService, SyncJobService, and BootReceiver.');

// 7. Copy/resize Ludo Star app icon into Android mipmap densities
const icon512 = path.join(root, 'public', 'pwa-512x512.png');
const maskable512 = path.join(root, 'public', 'pwa-maskable-512x512.png');

const mipmapSizes = [
  { folder: 'mipmap-mdpi', size: 48, fgSize: 108 },
  { folder: 'mipmap-hdpi', size: 72, fgSize: 162 },
  { folder: 'mipmap-xhdpi', size: 96, fgSize: 216 },
  { folder: 'mipmap-xxhdpi', size: 144, fgSize: 324 },
  { folder: 'mipmap-xxxhdpi', size: 192, fgSize: 432 },
];

let hasConvert = false;
try {
  execSync('command -v convert', { stdio: 'ignore' });
  hasConvert = true;
} catch {
  hasConvert = false;
}

if (fs.existsSync(icon512)) {
  for (const { folder, size, fgSize } of mipmapSizes) {
    const dir = path.join(resDir, folder);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

    const launcherOut = path.join(dir, 'ic_launcher.png');
    const roundOut = path.join(dir, 'ic_launcher_round.png');
    const fgOut = path.join(dir, 'ic_launcher_foreground.png');
    const fgSource = fs.existsSync(maskable512) ? maskable512 : icon512;

    if (hasConvert) {
      execSync(`convert "${icon512}" -resize ${size}x${size} "${launcherOut}"`);
      execSync(
        `convert "${icon512}" -resize ${size}x${size} \\( -size ${size}x${size} xc:none -fill white -draw "circle ${size / 2},${size / 2} ${size / 2},1" \\) -alpha off -compose CopyOpacity -composite "${roundOut}"`
      );
      execSync(`convert "${fgSource}" -resize ${fgSize}x${fgSize} "${fgOut}"`);
    } else {
      fs.copyFileSync(icon512, launcherOut);
      fs.copyFileSync(icon512, roundOut);
      fs.copyFileSync(fgSource, fgOut);
    }
  }
  console.log('Generated Android mipmap launcher icons from Ludo Star logo.');
}

// 8. Update adaptive icon background and theme colors to match Ludo Star maroon (#230616)
const valuesDir = path.join(resDir, 'values');
if (!fs.existsSync(valuesDir)) fs.mkdirSync(valuesDir, { recursive: true });

const icBgPath = path.join(valuesDir, 'ic_launcher_background.xml');
if (fs.existsSync(icBgPath)) {
  fs.writeFileSync(
    icBgPath,
    `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#230616</color>\n</resources>\n`,
    'utf-8'
  );
}

const colorsPath = path.join(valuesDir, 'colors.xml');
fs.writeFileSync(
  colorsPath,
  `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="colorPrimary">#3c0b24</color>\n    <color name="colorPrimaryDark">#12020b</color>\n    <color name="colorAccent">#fbbf24</color>\n</resources>\n`,
  'utf-8'
);
console.log('Updated Android theme colors.');
