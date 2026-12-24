package ca.fortytwowill.waycheck;

import android.os.Bundle;
import android.webkit.WebView;
import androidx.core.splashscreen.SplashScreen;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;

public class MainActivity extends BridgeActivity {

    private boolean firstPageLoaded;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // Keep the splash up until the first page has loaded or failed, so no blank
        // screen shows while the Waycheck server answers.
        SplashScreen.installSplashScreen(this).setKeepOnScreenCondition(() -> !firstPageLoaded);
        bridgeBuilder.addWebViewListener(
            new WebViewListener() {
                @Override
                public void onPageLoaded(WebView webView) {
                    firstPageLoaded = true;
                }
            }
        );
        super.onCreate(savedInstanceState);
    }
}
