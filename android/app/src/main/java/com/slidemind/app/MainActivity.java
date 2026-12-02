package com.slidemind.app;

import android.os.Bundle;
import android.view.View;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private int lastTopDp = 0;
    private int lastBottomDp = 0;
    private int lastLeftDp = 0;
    private int lastRightDp = 0;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        View decorView = getWindow().getDecorView();
        ViewCompat.setOnApplyWindowInsetsListener(decorView, (view, windowInsets) -> {
            Insets insets = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
            );
            float density = getResources().getDisplayMetrics().density;
            if (density <= 0f) density = 1f;
            lastTopDp = (int) Math.ceil(insets.top / density);
            lastBottomDp = (int) Math.ceil(insets.bottom / density);
            lastLeftDp = (int) Math.ceil(insets.left / density);
            lastRightDp = (int) Math.ceil(insets.right / density);
            injectSafeAreaCss();
            return windowInsets;
        });

        decorView.post(this::injectSafeAreaCss);
        decorView.postDelayed(this::injectSafeAreaCss, 350);
        decorView.postDelayed(this::injectSafeAreaCss, 1000);

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                WebView webView = getBridge() != null ? getBridge().getWebView() : null;
                if (webView == null) {
                    setEnabled(false);
                    getOnBackPressedDispatcher().onBackPressed();
                    return;
                }
                webView.evaluateJavascript(
                    "(function(){ return window.__slidemindHandleBack ? window.__slidemindHandleBack() : 'exit'; })()",
                    value -> {
                        if ("\"handled\"".equals(value)) {
                            return;
                        }
                        runOnUiThread(() -> {
                            setEnabled(false);
                            getOnBackPressedDispatcher().onBackPressed();
                            setEnabled(true);
                        });
                    }
                );
            }
        });
    }

    @Override
    public void onResume() {
        super.onResume();
        View decorView = getWindow().getDecorView();
        ViewCompat.requestApplyInsets(decorView);
        decorView.post(this::injectSafeAreaCss);
    }

    private void injectSafeAreaCss() {
        WebView webView = getBridge() != null ? getBridge().getWebView() : null;
        if (webView == null) return;
        String js = String.format(
            java.util.Locale.US,
            "(function(){var r=document.documentElement;if(!r)return;" +
            "r.style.setProperty('--android-safe-top','%dpx');" +
            "r.style.setProperty('--android-safe-bottom','%dpx');" +
            "r.style.setProperty('--android-safe-left','%dpx');" +
            "r.style.setProperty('--android-safe-right','%dpx');})()",
            lastTopDp, lastBottomDp, lastLeftDp, lastRightDp
        );
        webView.post(() -> webView.evaluateJavascript(js, null));
    }
}
