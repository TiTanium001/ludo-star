package com.ludostar.app;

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
