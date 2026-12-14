package cn.modelghost.codeghost;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.Base64;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/** 合成PCM，不访问真实麦克风或系统设置。 */
public final class VoiceRecorderRegression {
    public static void run() throws Exception {
        var ready = new CountDownLatch(1); var release = new CountDownLatch(1);
        try (var recorder = new VoiceRecorder(() -> new VoiceRecorder.Source() {
            boolean first = true;
            public int read(byte[] bytes) {
                if (first) { first = false; java.util.Arrays.fill(bytes, (byte) 20); ready.countDown(); return bytes.length; }
                try { release.await(2, TimeUnit.SECONDS); } catch (InterruptedException error) { Thread.currentThread().interrupt(); }
                return -1;
            }
            public void close() { release.countDown(); }
        })) {
            recorder.start("synthetic").get(2, TimeUnit.SECONDS);
            if (!ready.await(2, TimeUnit.SECONDS)) throw new AssertionError("no synthetic samples");
            var audio = recorder.stop("synthetic").get(2, TimeUnit.SECONDS);
            byte[] bytes = Base64.getDecoder().decode(audio.content());
            var wav = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN);
            if (audio.size() != 3244 || wav.getInt(24) != 16000 || wav.getInt(40) != 3200) throw new AssertionError("WAV contract");
        }
        var opened = new CountDownLatch(1); var closed = new CountDownLatch(1);
        try (var recorder = new VoiceRecorder(() -> {
            opened.await(2, TimeUnit.SECONDS);
            return new VoiceRecorder.Source() { public int read(byte[] bytes) { throw new AssertionError("cancelled source read"); } public void close() { closed.countDown(); } };
        })) {
            var pending = recorder.start("late"); recorder.cancel("late"); opened.countDown();
            if (!closed.await(2, TimeUnit.SECONDS)) throw new AssertionError("late device leaked");
            try { pending.get(2, TimeUnit.SECONDS); throw new AssertionError("cancel accepted"); } catch (java.util.concurrent.ExecutionException expected) { }
        }
        try (var recorder = new VoiceRecorder(() -> { throw new IllegalStateException("synthetic denied"); })) {
            try { recorder.start("denied").get(2, TimeUnit.SECONDS); throw new AssertionError("denial accepted"); }
            catch (java.util.concurrent.ExecutionException expected) { }
        }
        System.out.println("PASS 3 native voice synthetic lifecycle checks");
    }
}
