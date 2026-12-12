package com.singevery.lock;

import android.Manifest;
import android.app.Activity;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

/** Pantalla mínima: iniciar/detener la letra (la demo, de momento). */
public class MainActivity extends Activity {
    private static final int REQ_NOTIFICATIONS = 7;
    private boolean pendingDemo;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER);
        int pad = (int) (24 * getResources().getDisplayMetrics().density);
        root.setPadding(pad, pad, pad, pad);

        TextView title = new TextView(this);
        title.setText(R.string.app_name);
        title.setTextSize(22);
        root.addView(title);

        Button demo = new Button(this);
        demo.setText(R.string.start_demo);
        demo.setOnClickListener(v -> startDemo());
        root.addView(demo);

        Button stop = new Button(this);
        stop.setText(R.string.stop_lyrics);
        stop.setOnClickListener(v -> LyricsServiceControl.stop(this));
        root.addView(stop);

        setContentView(root);
    }

    private void startDemo() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            pendingDemo = true;
            requestPermissions(new String[] {Manifest.permission.POST_NOTIFICATIONS}, REQ_NOTIFICATIONS);
            return;
        }
        LyricsService.start(this, true);
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_NOTIFICATIONS && pendingDemo) {
            pendingDemo = false;
            // Sin permiso, la notificación no se ve: arrancar igual, el servicio
            // sigue corriendo pero el aviso no aparece.
            LyricsService.start(this, true);
        }
    }
}
