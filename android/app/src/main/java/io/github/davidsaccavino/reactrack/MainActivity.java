package io.github.davidsaccavino.reactrack;

import android.os.Bundle;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        followSystemFontSize();
    }

    /**
     * Make the app's text follow the phone's font size setting, so people who
     * turn it up get bigger text here too. Changing the setting restarts the
     * activity, which runs this again. The layout grows to fit (see index.css).
     */
    private void followSystemFontSize() {
        WebView webView = getBridge() != null ? getBridge().getWebView() : null;
        if (webView == null) return;
        float scale = getResources().getConfiguration().fontScale;
        int zoom = Math.round(Math.max(0.85f, Math.min(scale, 2.0f)) * 100);
        webView.getSettings().setTextZoom(zoom);
    }
}
