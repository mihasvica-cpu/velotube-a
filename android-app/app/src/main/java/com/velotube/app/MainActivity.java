package com.velotube.app;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class MainActivity extends Activity {
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    private LinearLayout listContainer;
    private TextView statusView;
    private EditText searchField;
    private String baseUrl;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        baseUrl = BuildConfig.API_BASE_URL == null ? "" : BuildConfig.API_BASE_URL.trim();
        if (baseUrl.endsWith("/")) {
            baseUrl = baseUrl.substring(0, baseUrl.length() - 1);
        }

        setContentView(createLayout());
        fetchVideos("");
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        executor.shutdownNow();
    }

    private View createLayout() {
        ScrollView scrollView = new ScrollView(this);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        int pad = dp(16);
        root.setPadding(pad, pad, pad, pad);
        scrollView.addView(root);

        TextView title = new TextView(this);
        title.setText("Velotube");
        title.setTextSize(28);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        root.addView(title);

        TextView api = new TextView(this);
        api.setText("API: " + baseUrl);
        api.setTextSize(12);
        api.setPadding(0, dp(4), 0, dp(12));
        root.addView(api);

        searchField = new EditText(this);
        searchField.setHint("Išči javne videe ...");
        searchField.setSingleLine(true);
        root.addView(searchField, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
        ));

        LinearLayout buttons = new LinearLayout(this);
        buttons.setOrientation(LinearLayout.HORIZONTAL);
        buttons.setGravity(Gravity.START);
        buttons.setPadding(0, dp(8), 0, dp(8));
        root.addView(buttons);

        Button searchButton = new Button(this);
        searchButton.setText("Išči");
        searchButton.setOnClickListener(v -> fetchVideos(searchField.getText().toString()));
        buttons.addView(searchButton);

        Button refreshButton = new Button(this);
        refreshButton.setText("Osveži");
        refreshButton.setOnClickListener(v -> fetchVideos(searchField.getText().toString()));
        buttons.addView(refreshButton);

        Button healthButton = new Button(this);
        healthButton.setText("API test");
        healthButton.setOnClickListener(v -> testApiHealth());
        buttons.addView(healthButton);

        statusView = new TextView(this);
        statusView.setTextSize(14);
        statusView.setPadding(0, dp(8), 0, dp(8));
        root.addView(statusView);

        listContainer = new LinearLayout(this);
        listContainer.setOrientation(LinearLayout.VERTICAL);
        root.addView(listContainer);

        return scrollView;
    }

    private void testApiHealth() {
        setStatus("Preverjam API ...");
        executor.execute(() -> {
            try {
                String body = httpGet(baseUrl + "/api/health");
                JSONObject json = new JSONObject(body);
                boolean ok = json.optBoolean("ok", false);
                mainHandler.post(() -> setStatus(ok ? "API deluje." : "API odgovor ni OK: " + body));
            } catch (Exception e) {
                mainHandler.post(() -> setStatus("API napaka: " + e.getMessage()));
            }
        });
    }

    private void fetchVideos(String query) {
        setStatus("Nalagam videe ...");
        listContainer.removeAllViews();

        executor.execute(() -> {
            try {
                String url = baseUrl + "/api/videos?public=1&limit=24";
                String q = query == null ? "" : query.trim();
                if (!q.isEmpty()) {
                    url += "&q=" + URLEncoder.encode(q, "UTF-8");
                }

                String body = httpGet(url);
                JSONObject json = new JSONObject(body);
                if (!json.optBoolean("ok", false)) {
                    throw new Exception(json.optString("error", "API odgovor ni OK"));
                }

                JSONArray items = json.optJSONArray("items");
                int total = json.optInt("total", items == null ? 0 : items.length());
                mainHandler.post(() -> showVideos(items, total));
            } catch (Exception e) {
                mainHandler.post(() -> {
                    setStatus("Napaka: " + e.getMessage());
                    addHelpCard();
                });
            }
        });
    }

    private void showVideos(JSONArray items, int total) {
        listContainer.removeAllViews();
        if (items == null || items.length() == 0) {
            setStatus("Ni javnih videov. Skupaj: " + total);
            return;
        }

        setStatus("Javni videi: " + items.length() + " / " + total);
        for (int i = 0; i < items.length(); i++) {
            JSONObject item = items.optJSONObject(i);
            if (item != null) {
                addVideoCard(item);
            }
        }
    }

    private void addVideoCard(JSONObject item) {
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setPadding(dp(12), dp(12), dp(12), dp(12));
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
        );
        params.setMargins(0, 0, 0, dp(10));
        card.setLayoutParams(params);
        card.setBackgroundColor(0xFFEFEFEF);

        String titleText = item.optString("title", "Brez naslova");
        String description = item.optString("description", "");
        String user = item.optString("user_name", "");
        String vimeoId = item.optString("vimeo_id", "");

        TextView title = new TextView(this);
        title.setText(titleText);
        title.setTextSize(18);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        card.addView(title);

        if (!description.isEmpty() && !"null".equalsIgnoreCase(description)) {
            TextView desc = new TextView(this);
            desc.setText(description);
            desc.setTextSize(14);
            desc.setPadding(0, dp(6), 0, 0);
            card.addView(desc);
        }

        TextView meta = new TextView(this);
        String by = user.isEmpty() || "null".equalsIgnoreCase(user) ? "" : " • " + user;
        meta.setText("Vimeo: " + (vimeoId.isEmpty() ? "-" : vimeoId) + by);
        meta.setTextSize(12);
        meta.setPadding(0, dp(8), 0, 0);
        card.addView(meta);

        if (!vimeoId.isEmpty() && !"null".equalsIgnoreCase(vimeoId)) {
            card.setOnClickListener(v -> openVimeo(vimeoId));
        }

        listContainer.addView(card);
    }

    private void addHelpCard() {
        TextView help = new TextView(this);
        help.setText("Preveri, da je API_BASE_URL nastavljen na javni URL backend serverja in da /api/health deluje.");
        help.setPadding(dp(12), dp(12), dp(12), dp(12));
        listContainer.addView(help);
    }

    private void openVimeo(String vimeoId) {
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse("https://vimeo.com/" + vimeoId));
            startActivity(intent);
        } catch (Exception e) {
            setStatus("Ne morem odpreti videa: " + e.getMessage());
        }
    }

    private String httpGet(String urlText) throws Exception {
        HttpURLConnection connection = null;
        try {
            URL url = new URL(urlText);
            connection = (HttpURLConnection) url.openConnection();
            connection.setRequestMethod("GET");
            connection.setConnectTimeout(12000);
            connection.setReadTimeout(12000);
            connection.setRequestProperty("Accept", "application/json");

            int code = connection.getResponseCode();
            InputStream stream = code >= 200 && code < 300
                    ? connection.getInputStream()
                    : connection.getErrorStream();
            String body = readAll(stream);
            if (code < 200 || code >= 300) {
                throw new Exception("HTTP " + code + ": " + body);
            }
            return body;
        } finally {
            if (connection != null) {
                connection.disconnect();
            }
        }
    }

    private String readAll(InputStream input) throws Exception {
        if (input == null) {
            return "";
        }
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        byte[] buffer = new byte[4096];
        int read;
        while ((read = input.read(buffer)) != -1) {
            output.write(buffer, 0, read);
        }
        return new String(output.toByteArray(), StandardCharsets.UTF_8);
    }

    private void setStatus(String text) {
        statusView.setText(text == null ? "" : text);
    }

    private int dp(int value) {
        float density = getResources().getDisplayMetrics().density;
        return Math.round(value * density);
    }
}
