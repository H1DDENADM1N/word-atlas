package tech.wordatlas.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ServiceInfo;
import android.content.res.AssetFileDescriptor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.MediaMetadata;
import android.media.MediaPlayer;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.util.Log;
import android.util.LruCache;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.InputStream;
import java.lang.ref.WeakReference;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/**
 * 磨耳朵连播, owned by the system instead of the WebView.
 *
 * <p>Inside a WebView an {@code <audio>} element stops as soon as the activity
 * is paused, and the page's Media Session never reaches the system: Android
 * WebView does not publish one. This service fixes both halves at once —
 * a {@link MediaPlayer} holds the recordings, a foreground service keeps the
 * process alive with the screen off, and a platform {@link MediaSession}
 * supplies the lock-screen / status-bar controls (and Bluetooth buttons).
 *
 * <p>The page still decides what the playlist is: it posts a JSON snapshot to
 * {@link #start(Context, String)} and receives lightweight state updates
 * through {@link Listener}. Playback continues when the task is swiped away;
 * reopening the app asks for the full snapshot and restores the mini player.
 *
 * <p>Only local assets are ever opened ("www/atlas/audio/..."), and the app
 * still declares no network permission.
 */
public class ListenService extends Service {

    private static final String TAG = "WordAtlasListen";
    private static final String CHANNEL = "word-atlas-listen";
    private static final int NOTIFY_ID = 0x4C53;
    private static final int REQ_OPEN_APP = 0x4C01;

    static final String ACTION_START = "tech.wordatlas.app.listen.START";
    static final String ACTION_PLAY = "tech.wordatlas.app.listen.PLAY";
    static final String ACTION_PAUSE = "tech.wordatlas.app.listen.PAUSE";
    static final String ACTION_TOGGLE = "tech.wordatlas.app.listen.TOGGLE";
    static final String ACTION_NEXT = "tech.wordatlas.app.listen.NEXT";
    static final String ACTION_PREV = "tech.wordatlas.app.listen.PREV";
    static final String ACTION_STOP = "tech.wordatlas.app.listen.STOP";

    /** Receives lightweight state JSON on the main thread. */
    interface Listener {
        void onListenState(String json);
    }

    private static volatile ListenService instance;
    private static volatile String pendingPayload;
    private static volatile String statusJson = "{\"open\":false}";
    private static WeakReference<Listener> listener = new WeakReference<>(null);

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final List<Track> tracks = new ArrayList<>();
    private final LruCache<String, Bitmap> artworkCache = new LruCache<>(12);

    private MediaPlayer player;
    private MediaSession session;
    private AudioManager audio;
    private AudioFocusRequest focusRequest;
    private boolean prepared;
    private boolean playing;
    private boolean foreground;
    private boolean noisyRegistered;
    private boolean resumeOnFocus;
    private int index;
    private int gapMs = 650;
    private int broken;
    private boolean autoplay = true;
    private String repeat = "all";

    private final Runnable advanceRunnable = new Runnable() {
        @Override
        public void run() {
            advance();
        }
    };

    private final AudioManager.OnAudioFocusChangeListener focusListener =
            new AudioManager.OnAudioFocusChangeListener() {
                @Override
                public void onAudioFocusChange(int change) {
                    if (change == AudioManager.AUDIOFOCUS_GAIN) {
                        if (resumeOnFocus) {
                            resumeOnFocus = false;
                            resume();
                        }
                    } else if (change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT
                            || change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK) {
                        if (playing) {
                            resumeOnFocus = true;
                            pause(true);
                        }
                    } else if (change == AudioManager.AUDIOFOCUS_LOSS) {
                        resumeOnFocus = false;
                        if (playing) pause(true);
                        abandonFocus();
                    }
                }
            };

    private final BroadcastReceiver noisy = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (intent != null && AudioManager.ACTION_AUDIO_BECOMING_NOISY.equals(intent.getAction())) {
                // Headphones unplugged: never blast the word list out of the speaker.
                pause(false);
            }
        }
    };

    /* ------------------------------------------------------------------ */
    /* Static API used by MainActivity                                      */
    /* ------------------------------------------------------------------ */

    static void setListener(Listener next) {
        listener = new WeakReference<>(next);
    }

    /** Start (or re-start) a session from a JSON snapshot produced by the page. */
    static void start(Context context, String payload) {
        pendingPayload = payload;
        Intent intent = new Intent(context, ListenService.class).setAction(ACTION_START);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) context.startForegroundService(intent);
        else context.startService(intent);
    }

    static void command(Context context, String action) {
        if (instance == null) return;
        try {
            context.startService(new Intent(context, ListenService.class).setAction(action));
        } catch (RuntimeException error) {
            Log.w(TAG, "cannot deliver " + action, error);
        }
    }

    static void setRepeatMode(Context context, String mode) {
        final ListenService service = instance;
        if (service == null) return;
        final String next = normalizeRepeat(mode);
        service.handler.post(new Runnable() {
            @Override
            public void run() {
                service.repeat = next;
                service.publishState();
            }
        });
    }

    /**
     * Jump to a list position from the mini player's scrubber.
     *
     * <p>The list is the timeline in this player — one entry is one word — so a
     * seek is just another playIndex, keeping the current play/pause state.
     */
    static void seek(Context context, final int index) {
        final ListenService service = instance;
        if (service == null) return;
        service.handler.post(new Runnable() {
            @Override
            public void run() {
                service.playIndex(index, service.playing);
            }
        });
    }

    /** The notification permission may have just been granted. */
    static void refreshNotification() {
        final ListenService service = instance;
        if (service == null) return;
        service.handler.post(new Runnable() {
            @Override
            public void run() {
                service.postNotification();
            }
        });
    }

    /** Lightweight `{open,index,playing,repeat,total}` state. */
    static String status() {
        return statusJson;
    }

    /** Full state including the track list, for a page that was just reloaded. */
    static String snapshot() {
        final ListenService service = instance;
        if (service == null) return "{\"open\":false}";
        return service.fullJsonBlocking();
    }

    /* ------------------------------------------------------------------ */
    /* Lifecycle                                                            */
    /* ------------------------------------------------------------------ */

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
        audio = (AudioManager) getSystemService(AUDIO_SERVICE);
        createChannel();
        initSession();
        registerNoisy();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent == null ? null : intent.getAction();
        if (ACTION_START.equals(action)) {
            String payload = pendingPayload;
            pendingPayload = null;
            if (payload == null || !load(payload)) {
                // startForegroundService() must be answered even when the
                // payload was lost, or the system kills the process.
                postNotification();
                stopEverything();
                return START_NOT_STICKY;
            }
            postNotification();
            playIndex(index, autoplay);
            return START_NOT_STICKY;
        }
        if (tracks.isEmpty()) {
            stopEverything();
            return START_NOT_STICKY;
        }
        if (ACTION_TOGGLE.equals(action)) {
            if (playing) pause(false);
            else resume();
        } else if (ACTION_PLAY.equals(action)) {
            resume();
        } else if (ACTION_PAUSE.equals(action)) {
            pause(false);
        } else if (ACTION_NEXT.equals(action)) {
            next();
        } else if (ACTION_PREV.equals(action)) {
            prev();
        } else if (ACTION_STOP.equals(action)) {
            stopEverything();
        }
        return START_NOT_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onDestroy() {
        instance = null;
        handler.removeCallbacksAndMessages(null);
        releasePlayer();
        abandonFocus();
        if (session != null) {
            session.setActive(false);
            session.release();
            session = null;
        }
        if (noisyRegistered) {
            try {
                unregisterReceiver(noisy);
            } catch (RuntimeException error) {
                Log.w(TAG, "noisy receiver already gone", error);
            }
            noisyRegistered = false;
        }
        statusJson = "{\"open\":false}";
        publish();
        super.onDestroy();
    }

    /* ------------------------------------------------------------------ */
    /* Session + notification                                              */
    /* ------------------------------------------------------------------ */

    private void initSession() {
        session = new MediaSession(this, "WordAtlasListen");
        session.setFlags(MediaSession.FLAG_HANDLES_MEDIA_BUTTONS
                | MediaSession.FLAG_HANDLES_TRANSPORT_CONTROLS);
        session.setCallback(new MediaSession.Callback() {
            @Override
            public void onPlay() {
                resume();
            }

            @Override
            public void onPause() {
                pause(false);
            }

            @Override
            public void onSkipToNext() {
                next();
            }

            @Override
            public void onSkipToPrevious() {
                prev();
            }

            @Override
            public void onStop() {
                stopEverything();
            }
        });
        session.setActive(true);
    }

    private void createChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (manager == null || manager.getNotificationChannel(CHANNEL) != null) return;
        NotificationChannel channel = new NotificationChannel(
                CHANNEL, "磨耳朵连播", NotificationManager.IMPORTANCE_LOW);
        channel.setDescription("连播时显示当前单词与播放控制");
        channel.setShowBadge(false);
        channel.setSound(null, null);
        channel.enableVibration(false);
        channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        manager.createNotificationChannel(channel);
    }

    private void registerNoisy() {
        IntentFilter filter = new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                // A protected system broadcast: EXPORTED is the documented flag
                // for system senders and does not open the receiver to apps.
                registerReceiver(noisy, filter, Context.RECEIVER_EXPORTED);
            } else {
                registerReceiver(noisy, filter);
            }
            noisyRegistered = true;
        } catch (RuntimeException error) {
            Log.w(TAG, "cannot watch headphone unplug", error);
        }
    }

    private Notification buildNotification() {
        Track track = tracks.isEmpty() ? null : tracks.get(index);
        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(this, CHANNEL)
                : new Notification.Builder(this);

        builder.setSmallIcon(R.drawable.ic_stat_listen)
                .setContentTitle(track != null ? track.title : "磨耳朵连播")
                .setContentText(track != null ? track.artist : "按当前筛选词表连播")
                .setContentIntent(openAppIntent())
                .setDeleteIntent(serviceIntent(ACTION_STOP, 9))
                .setOnlyAlertOnce(true)
                .setShowWhen(false)
                .setOngoing(playing)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setCategory(Notification.CATEGORY_TRANSPORT);

        Bitmap art = track == null ? null : artwork(track.artwork);
        if (art != null) builder.setLargeIcon(art);

        if (session != null) {
            Notification.MediaStyle style = new Notification.MediaStyle()
                    .setMediaSession(session.getSessionToken())
                    .setShowActionsInCompactView(0, 1, 2);
            builder.setStyle(style);
        }

        builder.addAction(new Notification.Action.Builder(
                android.R.drawable.ic_media_previous, "上一个",
                serviceIntent(ACTION_PREV, 1)).build());
        builder.addAction(new Notification.Action.Builder(
                playing ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play,
                playing ? "暂停" : "播放",
                serviceIntent(ACTION_TOGGLE, 2)).build());
        builder.addAction(new Notification.Action.Builder(
                android.R.drawable.ic_media_next, "下一个",
                serviceIntent(ACTION_NEXT, 3)).build());
        builder.addAction(new Notification.Action.Builder(
                android.R.drawable.ic_menu_close_clear_cancel, "关闭",
                serviceIntent(ACTION_STOP, 4)).build());

        return builder.build();
    }

    private void postNotification() {
        Notification notification = buildNotification();
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIFY_ID, notification,
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            } else {
                startForeground(NOTIFY_ID, notification);
            }
            foreground = true;
        } catch (RuntimeException error) {
            // A ROM that refuses the foreground promotion still gets audio and
            // the media session; only the notification is lost.
            Log.w(TAG, "cannot post media notification", error);
            NotificationManager manager = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (manager != null) manager.notify(NOTIFY_ID, notification);
        }
    }

    private PendingIntent openAppIntent() {
        Intent intent = new Intent(this, MainActivity.class);
        intent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        return PendingIntent.getActivity(this, REQ_OPEN_APP, intent,
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    private PendingIntent serviceIntent(String action, int requestCode) {
        Intent intent = new Intent(this, ListenService.class).setAction(action);
        return PendingIntent.getService(this, requestCode, intent,
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    private void updateSession() {
        if (session == null) return;
        long actions = PlaybackState.ACTION_PLAY
                | PlaybackState.ACTION_PAUSE
                | PlaybackState.ACTION_PLAY_PAUSE
                | PlaybackState.ACTION_SKIP_TO_NEXT
                | PlaybackState.ACTION_SKIP_TO_PREVIOUS
                | PlaybackState.ACTION_STOP;
        int state = playing ? PlaybackState.STATE_PLAYING
                : (tracks.isEmpty() ? PlaybackState.STATE_NONE : PlaybackState.STATE_PAUSED);
        PlaybackState playback = new PlaybackState.Builder()
                .setActions(actions)
                .setState(state, 0, playing ? 1f : 0f)
                .build();
        session.setPlaybackState(playback);
    }

    private void updateMetadata(Track track) {
        if (session == null) return;
        MediaMetadata.Builder meta = new MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, track.title)
                .putString(MediaMetadata.METADATA_KEY_ARTIST,
                        track.artist == null ? "" : track.artist)
                .putString(MediaMetadata.METADATA_KEY_ALBUM, "磨耳朵连播 · 词光");
        Bitmap art = artwork(track.artwork);
        if (art != null) {
            meta.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, art);
            meta.putBitmap(MediaMetadata.METADATA_KEY_ART, art);
        }
        session.setMetadata(meta.build());
    }

    private Bitmap artwork(String path) {
        if (path == null || path.isEmpty()) return null;
        Bitmap cached = artworkCache.get(path);
        if (cached != null) return cached;
        try (InputStream in = getAssets().open("www/" + path)) {
            Bitmap bitmap = BitmapFactory.decodeStream(in);
            if (bitmap != null) artworkCache.put(path, bitmap);
            return bitmap;
        } catch (Throwable error) {
            return null;
        }
    }

    /* ------------------------------------------------------------------ */
    /* Playlist                                                             */
    /* ------------------------------------------------------------------ */

    private boolean load(String payload) {
        try {
            JSONObject snapshot = new JSONObject(payload);
            JSONArray rows = snapshot.optJSONArray("tracks");
            if (rows == null || rows.length() == 0) return false;
            List<Track> parsed = new ArrayList<>(rows.length());
            for (int i = 0; i < rows.length(); i++) {
                JSONObject row = rows.optJSONObject(i);
                if (row == null) continue;
                String url = assetPath(row.optString("url", ""));
                if (!url.startsWith("atlas/audio/")) continue;
                String artwork = assetPath(row.optString("artwork", ""));
                if (!artwork.startsWith("atlas/")) artwork = "";
                parsed.add(new Track(
                        row.optString("id", ""),
                        row.optString("title", ""),
                        row.optString("artist", ""),
                        url,
                        artwork));
            }
            if (parsed.isEmpty()) return false;
            tracks.clear();
            tracks.addAll(parsed);
            index = Math.max(0, Math.min(snapshot.optInt("index", 0), tracks.size() - 1));
            repeat = normalizeRepeat(snapshot.optString("repeat", "all"));
            gapMs = Math.max(0, Math.min(3000, snapshot.optInt("gapMs", 650)));
            autoplay = snapshot.optBoolean("autoplay", true);
            broken = 0;
            return true;
        } catch (JSONException error) {
            Log.w(TAG, "bad listen payload", error);
            return false;
        }
    }

    /** Turn a page URL into an APK asset path, refusing anything outside it. */
    private static String assetPath(String raw) {
        String path = raw == null ? "" : raw.trim();
        while (path.startsWith("./")) path = path.substring(2);
        while (path.startsWith("/")) path = path.substring(1);
        if (path.contains("..")) return "";
        return path;
    }

    private void playIndex(int raw, boolean auto) {
        if (tracks.isEmpty()) {
            stopEverything();
            return;
        }
        handler.removeCallbacks(advanceRunnable);
        releasePlayer();
        index = ((raw % tracks.size()) + tracks.size()) % tracks.size();
        playing = auto && requestFocus();

        Track track = tracks.get(index);
        if (!openPlayer(track)) {
            broken++;
            if (broken >= tracks.size()) {
                playing = false;
                postNotification();
                publishState();
                return;
            }
            handler.postDelayed(advanceRunnable, 200);
            return;
        }

        updateMetadata(track);
        updateSession();
        postNotification();
        publishState();
    }

    private boolean openPlayer(Track track) {
        try {
            AssetFileDescriptor fd = getAssets().openFd("www/" + track.url);
            MediaPlayer next = new MediaPlayer();
            next.setAudioAttributes(new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build());
            // Keep the CPU awake while the screen is off; the foreground service
            // keeps the process, this keeps the audio thread fed.
            next.setWakeMode(this, PowerManager.PARTIAL_WAKE_LOCK);
            next.setDataSource(fd.getFileDescriptor(), fd.getStartOffset(), fd.getLength());
            fd.close();
            next.setOnPreparedListener(new MediaPlayer.OnPreparedListener() {
                @Override
                public void onPrepared(MediaPlayer mp) {
                    // A newer track may already have replaced this player.
                    if (player != mp) return;
                    prepared = true;
                    broken = 0;
                    if (playing) {
                        try {
                            mp.start();
                        } catch (IllegalStateException error) {
                            Log.w(TAG, "prepared player refused to start", error);
                        }
                    }
                    updateSession();
                }
            });
            next.setOnCompletionListener(new MediaPlayer.OnCompletionListener() {
                @Override
                public void onCompletion(MediaPlayer mp) {
                    if (player != mp || !playing) return;
                    handler.postDelayed(advanceRunnable, gapMs);
                }
            });
            next.setOnErrorListener(new MediaPlayer.OnErrorListener() {
                @Override
                public boolean onError(MediaPlayer mp, int what, int extra) {
                    if (player != mp) return true;
                    Log.w(TAG, "media error " + what + "/" + extra + " at " + index);
                    broken++;
                    if (playing && broken < tracks.size()) {
                        handler.postDelayed(advanceRunnable, 200);
                    }
                    return true;
                }
            });
            player = next;
            prepared = false;
            next.prepareAsync();
            return true;
        } catch (Throwable error) {
            Log.w(TAG, "cannot open " + track.url, error);
            return false;
        }
    }

    private void advance() {
        if (!playing || tracks.isEmpty()) return;
        if ("one".equals(repeat)) {
            playIndex(index, true);
            return;
        }
        if (index + 1 < tracks.size()) {
            playIndex(index + 1, true);
            return;
        }
        if ("all".equals(repeat)) {
            playIndex(0, true);
            return;
        }
        // repeat: none — stop at the last word but leave the card up so the
        // reader can start again from there.
        playing = false;
        releasePlayer();
        updateSession();
        postNotification();
        publishState();
    }

    private void next() {
        if (tracks.isEmpty()) return;
        playIndex(index + 1, true);
    }

    private void prev() {
        if (tracks.isEmpty()) return;
        playIndex(index - 1, true);
    }

    private void resume() {
        if (tracks.isEmpty()) return;
        if (!requestFocus()) {
            // A call or another player owns the output: stay paused rather than
            // claiming to play. The notification still offers play again.
            if (playing) {
                playing = false;
                updateSession();
                postNotification();
                publishState();
            }
            return;
        }
        if (player == null) {
            playIndex(index, true);
            return;
        }
        playing = true;
        if (prepared) {
            try {
                player.start();
            } catch (IllegalStateException error) {
                playIndex(index, true);
                return;
            }
        }
        updateSession();
        postNotification();
        publishState();
    }

    private void pause(boolean keepFocus) {
        if (!playing) return;
        playing = false;
        handler.removeCallbacks(advanceRunnable);
        if (player != null) {
            try {
                if (player.isPlaying()) player.pause();
            } catch (IllegalStateException error) {
                Log.w(TAG, "pause on a released player", error);
            }
        }
        if (!keepFocus) abandonFocus();
        updateSession();
        postNotification();
        publishState();
    }

    private void releasePlayer() {
        if (player == null) return;
        try {
            player.stop();
        } catch (Throwable ignored) {
            /* already completed or never started */
        }
        try {
            player.release();
        } catch (Throwable ignored) {
            /* nothing left to release */
        }
        player = null;
        prepared = false;
    }

    private void stopEverything() {
        playing = false;
        handler.removeCallbacksAndMessages(null);
        releasePlayer();
        abandonFocus();
        if (session != null) {
            session.setActive(false);
            session.release();
            session = null;
        }
        statusJson = "{\"open\":false}";
        publish();
        if (foreground) {
            stopForeground(STOP_FOREGROUND_REMOVE);
            foreground = false;
        }
        if (instance == this) instance = null;
        stopSelf();
    }

    /* ------------------------------------------------------------------ */
    /* Audio focus + state                                                  */
    /* ------------------------------------------------------------------ */

    private boolean requestFocus() {
        if (audio == null) return true;
        int result;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            if (focusRequest == null) {
                focusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                        .setAudioAttributes(new AudioAttributes.Builder()
                                .setUsage(AudioAttributes.USAGE_MEDIA)
                                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                                .build())
                        .setOnAudioFocusChangeListener(focusListener, handler)
                        .setWillPauseWhenDucked(true)
                        .build();
            }
            result = audio.requestAudioFocus(focusRequest);
        } else {
            result = audio.requestAudioFocus(focusListener, AudioManager.STREAM_MUSIC,
                    AudioManager.AUDIOFOCUS_GAIN);
        }
        return result == AudioManager.AUDIOFOCUS_REQUEST_GRANTED;
    }

    private void abandonFocus() {
        if (audio == null) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            if (focusRequest != null) audio.abandonAudioFocusRequest(focusRequest);
        } else {
            audio.abandonAudioFocus(focusListener);
        }
    }

    private JSONObject baseState() {
        JSONObject state = new JSONObject();
        try {
            state.put("open", true);
            state.put("playing", playing);
            state.put("index", index);
            state.put("repeat", repeat);
            state.put("total", tracks.size());
        } catch (JSONException ignored) {
            /* primitive values only */
        }
        return state;
    }

    private void publishState() {
        statusJson = baseState().toString();
        publish();
    }

    private void publish() {
        Listener target = listener.get();
        if (target == null) return;
        try {
            target.onListenState(statusJson);
        } catch (RuntimeException error) {
            Log.w(TAG, "state listener failed", error);
        }
    }

    private String fullJsonBlocking() {
        if (Looper.myLooper() == Looper.getMainLooper()) return fullJson();
        final String[] result = new String[1];
        final CountDownLatch latch = new CountDownLatch(1);
        boolean posted = handler.post(new Runnable() {
            @Override
            public void run() {
                result[0] = fullJson();
                latch.countDown();
            }
        });
        if (!posted) return statusJson;
        try {
            if (!latch.await(3, TimeUnit.SECONDS)) return statusJson;
        } catch (InterruptedException error) {
            Thread.currentThread().interrupt();
            return statusJson;
        }
        return result[0] == null ? statusJson : result[0];
    }

    private String fullJson() {
        JSONObject state = baseState();
        JSONArray rows = new JSONArray();
        for (Track track : tracks) {
            JSONObject row = new JSONObject();
            try {
                row.put("id", track.id);
                row.put("title", track.title);
                row.put("artist", track.artist);
                row.put("url", track.url);
                row.put("artwork", track.artwork);
            } catch (JSONException ignored) {
                /* primitive values only */
            }
            rows.put(row);
        }
        try {
            state.put("tracks", rows);
        } catch (JSONException ignored) {
            /* rows is always an array */
        }
        return state.toString();
    }

    private static String normalizeRepeat(String mode) {
        if ("one".equals(mode) || "none".equals(mode)) return mode;
        return "all";
    }

    private static final class Track {
        final String id;
        final String title;
        final String artist;
        final String url;
        final String artwork;

        Track(String id, String title, String artist, String url, String artwork) {
            this.id = id;
            this.title = title;
            this.artist = artist;
            this.url = url;
            this.artwork = artwork;
        }
    }
}
