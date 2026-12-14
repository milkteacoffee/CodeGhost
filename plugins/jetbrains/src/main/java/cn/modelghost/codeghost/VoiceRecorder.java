package cn.modelghost.codeghost;

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.Base64;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import javax.sound.sampled.AudioFormat;
import javax.sound.sampled.AudioSystem;
import javax.sound.sampled.TargetDataLine;

/** 仅在用户主动点击后采集；有界内存、不落音频文件、不放宽JCEF权限。 */
public final class VoiceRecorder implements AutoCloseable {
    static final int RATE = 16000, MAX_BYTES = RATE * 2 * 60;
    public interface Source extends AutoCloseable { int read(byte[] bytes); @Override void close(); }
    public interface SourceFactory { Source open() throws Exception; }
    public record Audio(String content, int size) { }
    private final SourceFactory factory;
    private final ScheduledExecutorService watchdog = Executors.newSingleThreadScheduledExecutor(task -> {
        var thread = new Thread(task, "codeghost-voice-limit"); thread.setDaemon(true); return thread;
    });
    private Session current;
    private boolean closed;
    private static final class Session {
        final String token;
        final CompletableFuture<Void> ready = new CompletableFuture<>();
        final CompletableFuture<byte[]> done = new CompletableFuture<>();
        volatile Source source;
        volatile boolean stopped, cancelled;
        volatile double level;
        volatile java.util.concurrent.ScheduledFuture<?> limit;
        Session(String token) { this.token = token; }
    }
    public VoiceRecorder() { this(VoiceRecorder::microphone); }
    public VoiceRecorder(SourceFactory factory) { this.factory = factory; }
    private static Source microphone() throws Exception {
        var format = new AudioFormat(RATE, 16, 1, true, false);
        TargetDataLine line = AudioSystem.getTargetDataLine(format);
        try { line.open(format, 4096); line.start(); }
        catch (Exception error) { line.close(); throw error; }
        return new Source() {
            public int read(byte[] bytes) { return line.read(bytes, 0, bytes.length); }
            public void close() { line.stop(); line.close(); }
        };
    }
    public synchronized CompletableFuture<Void> start(String token) {
        if (closed || current != null || token == null || !token.matches("[a-zA-Z0-9_-]{1,100}")) {
            return CompletableFuture.failedFuture(new IllegalStateException("录音状态已变化，请重试"));
        }
        var session = new Session(token); current = session;
        session.limit = watchdog.schedule(() -> stopSource(session), 60, TimeUnit.SECONDS);
        var worker = new Thread(() -> capture(session), "codeghost-voice-capture"); worker.setDaemon(true); worker.start();
        return session.ready;
    }
    private void capture(Session session) {
        var audio = new ByteArrayOutputStream();
        try {
            Source source = factory.open();
            synchronized (session) { session.source = source; }
            if (session.stopped) { stopSource(session); session.ready.completeExceptionally(new IllegalStateException("录音已取消")); session.done.complete(new byte[0]); return; }
            session.ready.complete(null);
            var buffer = new byte[3200];
            while (!session.stopped && audio.size() < MAX_BYTES) {
                int count = source.read(buffer);
                if (count <= 0) break;
                int length = Math.min(count - count % 2, MAX_BYTES - audio.size());
                audio.write(buffer, 0, length);
                double sum = 0;
                for (int i = 0; i < length; i += 2) { double value = (short) ((buffer[i] & 255) | buffer[i + 1] << 8) / 32768.0; sum += value * value; }
                session.level = Math.min(1, Math.sqrt(sum / Math.max(1, length / 2)) * 4);
            }
            session.done.complete(session.cancelled ? new byte[0] : audio.toByteArray());
        } catch (Exception error) {
            if (session.stopped && session.ready.isDone() && !session.ready.isCompletedExceptionally()) {
                session.done.complete(session.cancelled ? new byte[0] : audio.toByteArray()); return;
            }
            var failure = new IllegalStateException("无法录音，请检查系统麦克风权限和可用输入设备");
            session.ready.completeExceptionally(failure); session.done.completeExceptionally(failure);
            synchronized (this) { if (current == session) current = null; }
        } finally { stopSource(session); }
    }
    private static void stopSource(Session session) {
        session.stopped = true;
        if (session.limit != null) session.limit.cancel(false);
        Source source;
        synchronized (session) { source = session.source; session.source = null; }
        if (source != null) source.close();
    }
    public synchronized double level(String token) { return current != null && current.token.equals(token) ? current.level : 0; }
    public synchronized CompletableFuture<Audio> stop(String token) {
        var session = current;
        if (session == null || !session.token.equals(token)) return CompletableFuture.failedFuture(new IllegalStateException("录音已失效"));
        stopSource(session);
        return session.done.thenApply(pcm -> {
            synchronized (this) { if (current == session) current = null; }
            if (session.cancelled || pcm.length < RATE / 5) throw new IllegalStateException("录音为空或过短，请重新录音");
            var wav = ByteBuffer.allocate(44 + pcm.length).order(ByteOrder.LITTLE_ENDIAN);
            wav.putInt(0x46464952).putInt(36 + pcm.length).putInt(0x45564157).putInt(0x20746d66).putInt(16)
                .putShort((short) 1).putShort((short) 1).putInt(RATE).putInt(RATE * 2).putShort((short) 2).putShort((short) 16)
                .putInt(0x61746164).putInt(pcm.length).put(pcm);
            return new Audio(Base64.getEncoder().encodeToString(wav.array()), wav.capacity());
        });
    }
    public synchronized void cancel(String token) {
        if (current == null || !current.token.equals(token)) return;
        var session = current; current = null; session.cancelled = true; stopSource(session);
    }
    @Override public synchronized void close() { closed = true; if (current != null) cancel(current.token); watchdog.shutdownNow(); }
}
