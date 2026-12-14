package cn.modelghost.codeghost.bridge;

import java.io.IOException;
import java.time.Instant;
import java.util.concurrent.ConcurrentHashMap;

final class OwnedProcess {
    private final Process process;
    private final ConcurrentHashMap<ProcessHandle, Instant> descendants = new ConcurrentHashMap<>();

    OwnedProcess(Process process) {
        this.process = process;
    }
    boolean alive() { return process.isAlive(); }

    void capture() {
        process.descendants().forEach(handle -> handle.info().startInstant().ifPresent(start -> descendants.put(handle, start)));
    }

    void stop() {
        capture();
        descendants.forEach((handle, start) -> {
            if (handle.isAlive() && handle.info().startInstant().filter(start::equals).isPresent()) {
                handle.destroyForcibly();
            }
        });
        if (process.isAlive()) {
            process.destroyForcibly();
        }
        close(process.getOutputStream());
        close(process.getInputStream());
        close(process.getErrorStream());
    }

    private static void close(java.io.Closeable stream) {
        try {
            stream.close();
        } catch (IOException ignored) {
            System.getLogger(OwnedProcess.class.getName()).log(System.Logger.Level.DEBUG, "运行时流已关闭");
        }
    }
}
