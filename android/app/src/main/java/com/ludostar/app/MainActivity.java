package com.ludostar.app;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.PowerManager;
import android.provider.Settings;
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
            });
            webView.postDelayed(this::promptStartupPermissionsIfNeeded, 750);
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
        settings.setJavaScriptCanOpenWindowsAutomatically(true);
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
