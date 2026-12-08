package com.fmatsos.cortex;

import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.provider.OpenableColumns;
import android.webkit.MimeTypeMap;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;

/**
 * What another app shares to Cortex (ACTION_SEND, ACTION_SEND_MULTIPLE, and the "Cortex" entry of the text-selection menu, ACTION_PROCESS_TEXT), for the Add page of
 * the site (site/src/lib/incoming-share.ts).
 *
 * JS contract (window.Capacitor.Plugins.ShareIn):
 *  - getPending() resolves { share?: Share }: the share not yet consumed, none when there is nothing pending
 *  - consume() forgets the pending share and deletes the copies of its files; resolves {}
 *  - addListener("shareReceived", cb): cb(Share) for each share received, retained until a listener exists (the cold start)
 *  - Share = { id: number, title: string, text: string, files: [{ name, type, path }], skipped: [string] }
 *    The link is not a field: an Android share puts it in `text` (the web side takes it out). `path` is an absolute path in the app's cache, to read through Capacitor.convertFileSrc; `skipped` names the files left out (more than 10, over 25 MB, unreadable).
 */
@CapacitorPlugin(name = "ShareIn")
public class ShareInPlugin extends Plugin {

    // The same limits as the server's share route (scripts/share-server.ts: MAX_UPLOADS, MAX_UPLOAD_BYTES)
    private static final int MAX_FILES = 10;
    private static final long MAX_BYTES = 25L * 1024 * 1024;

    private JSObject pending;
    private int lastId = 0;

    // Called once the bridge has created the plugin: a cold start by a share has its intent in the activity already
    @Override
    public void load() {
        if (getActivity() != null) handle(getActivity().getIntent());
    }

    // The app was running (singleTask): the new share comes here
    @Override
    protected void handleOnNewIntent(Intent intent) {
        handle(intent);
    }

    @PluginMethod
    public void getPending(PluginCall call) {
        JSObject ret = new JSObject();
        if (pending != null) ret.put("share", pending);
        call.resolve(ret);
    }

    @PluginMethod
    public void consume(PluginCall call) {
        clearPending();
        call.resolve();
    }

    private void handle(Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        boolean send = Intent.ACTION_SEND.equals(action) || Intent.ACTION_SEND_MULTIPLE.equals(action);
        boolean process = Intent.ACTION_PROCESS_TEXT.equals(action);
        if (!send && !process) return;

        // The intent is spent from here: the activity's own copy of it must not deliver the share again (cold start reads it in load() and in
        // BridgeActivity.load(), a relaunch from the recents shows the same intent). The extras are read first.
        String text = null, title = null;
        List<Uri> streams = new ArrayList<>();
        if (process) {
            text = charSequence(intent, Intent.EXTRA_PROCESS_TEXT);
        } else {
            text = charSequence(intent, Intent.EXTRA_TEXT);
            title = charSequence(intent, Intent.EXTRA_SUBJECT);
            streams = streamsOf(intent);
        }
        boolean nothing = (text == null || text.trim().isEmpty()) && streams.isEmpty();
        intent.setAction(Intent.ACTION_MAIN);
        intent.removeExtra(Intent.EXTRA_STREAM);
        intent.removeExtra(Intent.EXTRA_TEXT);
        intent.removeExtra(Intent.EXTRA_PROCESS_TEXT);
        intent.setClipData(null);
        if (getActivity() != null) getActivity().setIntent(new Intent(Intent.ACTION_MAIN));

        if (nothing) return; // an empty share does not replace the one pending

        // A share replaces the one pending: the copies of the old one are of no use any more
        clearPending();

        JSArray files = new JSArray();
        JSArray skipped = new JSArray();
        File dir = new File(getContext().getCacheDir(), "shared");
        dir.mkdirs();
        int n = 0;
        for (Uri uri : streams) {
            if (n >= MAX_FILES) { skipped.put(displayName(uri)); continue; }
            JSObject f = copy(uri, dir, n);
            if (f == null) { skipped.put(displayName(uri)); continue; }
            files.put(f);
            n++;
        }

        // A text/plain share comes as EXTRA_TEXT (the text) or as EXTRA_STREAM (a .txt file, named from its MIME type): each is kept as what it is
        JSObject share = new JSObject();
        share.put("id", ++lastId);
        share.put("title", title == null ? "" : title);
        share.put("text", text == null ? "" : text);
        share.put("files", files);
        share.put("skipped", skipped);
        pending = share;
        // Retained: the page may not be listening yet (a cold start); it also asks getPending() on start
        notifyListeners("shareReceived", share, true);
    }

    /** Deletes the copies of the files (the folder holds nothing else, and a share the app was killed with leaves some behind). */
    private void wipe() {
        File[] left = new File(getContext().getCacheDir(), "shared").listFiles();
        if (left != null) for (File f : left) f.delete();
    }

    private void clearPending() {
        wipe();
        pending = null;
    }

    private static String charSequence(Intent intent, String key) {
        CharSequence cs = intent.getCharSequenceExtra(key);
        return cs == null ? null : cs.toString();
    }

    @SuppressWarnings("deprecation")
    private static List<Uri> streamsOf(Intent intent) {
        List<Uri> out = new ArrayList<>();
        if (Intent.ACTION_SEND.equals(intent.getAction())) {
            Uri one = Build.VERSION.SDK_INT >= 33 ? intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri.class) : intent.getParcelableExtra(Intent.EXTRA_STREAM);
            if (one != null) out.add(one);
        } else {
            ArrayList<Uri> many = Build.VERSION.SDK_INT >= 33 ? intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri.class) : intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (many != null) for (Uri u : many) if (u != null) out.add(u);
        }
        if (out.isEmpty()) { // some apps only fill ClipData
            ClipData clip = intent.getClipData();
            if (clip != null) for (int i = 0; i < clip.getItemCount(); i++) { Uri u = clip.getItemAt(i).getUri(); if (u != null) out.add(u); }
        }
        return out;
    }

    /** The name the sharing app gives the file, else the last segment of the Uri. */
    private String displayName(Uri uri) {
        String name = null;
        if (ContentResolver.SCHEME_CONTENT.equals(uri.getScheme())) {
            try (Cursor c = getContext().getContentResolver().query(uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
                if (c != null && c.moveToFirst()) name = c.getString(0);
            } catch (RuntimeException ignored) {
                // no name from the provider: the Uri's own
            }
        }
        if (name == null || name.trim().isEmpty()) name = uri.getLastPathSegment();
        if (name == null || name.trim().isEmpty()) name = "shared";
        // a name is never a path
        int slash = Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\'));
        return slash >= 0 ? name.substring(slash + 1) : name;
    }

    /** Copies one stream into `dir` at once (the read grant dies with the intent); null when it cannot be read or is over the size limit. */
    private JSObject copy(Uri uri, File dir, int n) {
        ContentResolver resolver = getContext().getContentResolver();
        String type = resolver.getType(uri);
        String name = displayName(uri);
        if (name.lastIndexOf('.') <= 0 && type != null) {
            // the server picks the type from the extension: one is added from the MIME type when the name has none
            String ext = MimeTypeMap.getSingleton().getExtensionFromMimeType(type);
            if (ext != null) name = name + "." + ext;
        }
        // n keeps two files of the same name apart; the original name goes back to the web side
        File out = new File(dir, System.currentTimeMillis() + "-" + n + "-" + name.replaceAll("[^A-Za-z0-9._-]", "_"));
        try (InputStream in = resolver.openInputStream(uri)) {
            if (in == null) return null;
            try (OutputStream os = new FileOutputStream(out)) {
                byte[] buf = new byte[16384];
                long total = 0;
                int r;
                while ((r = in.read(buf)) > 0) {
                    total += r;
                    if (total > MAX_BYTES) { os.close(); out.delete(); return null; }
                    os.write(buf, 0, r);
                }
            }
        } catch (IOException | RuntimeException e) {
            out.delete();
            return null;
        }
        JSObject f = new JSObject();
        f.put("name", name);
        f.put("type", type == null ? "" : type);
        f.put("path", out.getAbsolutePath());
        return f;
    }
}
