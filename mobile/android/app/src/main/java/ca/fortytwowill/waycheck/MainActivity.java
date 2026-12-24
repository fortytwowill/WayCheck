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
        SplashScreen splash = SplashScreen.installSplashScreen(this);
        bridgeBuilder.addWebViewListener(
            new WebViewListener() {
                @Override
                public void onPageLoaded(WebView webView) {
                    firstPageLoaded = true;
                }
            }
        );
        super.onCreate(savedInstanceState);
        // Keep the splash up until the first page has loaded or failed, so no blank
        // screen shows while the Waycheck server answers. This reads the view tree, so it
        // comes after BridgeActivity has set the AppCompat theme.
        splash.setKeepOnScreenCondition(() -> !firstPageLoaded);
    }
}
