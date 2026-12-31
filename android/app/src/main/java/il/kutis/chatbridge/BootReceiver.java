package il.kutis.chatbridge;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** After the phone starts, or the app is updated, the watch for new messages starts again by itself. */
public class BootReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context c, Intent i) { AlertService.start(c); }
}
