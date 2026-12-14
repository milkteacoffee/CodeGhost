package cn.modelghost.codeghost.bridge;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.io.BufferedReader;
import java.io.EOFException;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.List;
import java.util.UUID;
import java.util.Set;
import java.util.concurrent.CancellationException;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.BooleanSupplier;

/** 面板拥有的本地通道；串行帧带身份校验，超时或取消后丢弃通道，写操作绝不自动重发。 */
public final class InspectionConnection implements AutoCloseable {
    private volatile boolean enabled;
    private record Call(Object owner, OwnedProcess process) { }
    private record QueryContext(Object owner, BooleanSupplier cancelled, long generation) { }
    private final AtomicReference<OwnedProcess> owned = new AtomicReference<>();
    private final AtomicReference<Call> active = new AtomicReference<>();
    private BufferedReader reader;
    private OutputStream writer;
    private String identity = "";
    private final java.util.concurrent.atomic.AtomicLong generation = new java.util.concurrent.atomic.AtomicLong();

    public boolean enabled() { return enabled; }
    public void configure(boolean supported) { enabled = supported; if (!supported) { close(); } }

    /** 取消在等待串行锁时生效；只读请求遇传输断开最多重连一次，写操作不重发。 */
    public JsonObject query(List<String> command, JsonObject request, Object owner, BooleanSupplier cancelled) throws Exception {
        long expected = generation.get();
        synchronized (this) {
            for (int attempt = 0; attempt < 2; attempt++) {
                checkCancelled(expected, cancelled);
                try { return exchange(command, request, new QueryContext(owner, cancelled, expected)); }
                catch (IOException error) {
                    if (attempt != 0 || !readOnly(request) || cancelled.getAsBoolean() || generation.get() != expected) { throw error; }
                }
            }
        }
        throw new IOException("本地通道未能恢复");
    }

    private JsonObject exchange(List<String> command, JsonObject request, QueryContext context) throws Exception {
        String key = String.join("\n", command) + "\n" + BridgeProtocol.text(request, "workspace");
        OwnedProcess process = owned.get();
        boolean fresh = process == null || !process.alive() || !identity.equals(key);
        if (fresh) {
            if (process != null) { drop(process); }
            var args = new java.util.ArrayList<>(command); args.set(args.size() - 1, "inspect-stdio");
            Process child = new ProcessBuilder(args).directory(Path.of(BridgeProtocol.text(request, "workspace")).toFile())
                .redirectError(ProcessBuilder.Redirect.DISCARD).start();
            process = new OwnedProcess(child); owned.set(process); identity = key;
            reader = new BufferedReader(new InputStreamReader(child.getInputStream(), StandardCharsets.UTF_8));
            writer = child.getOutputStream();
        }
        Call call = new Call(context.owner(), process); active.set(call);
        try {
            checkCancelled(context.generation(), context.cancelled());
            if (fresh) {
                var hello = read();
                if (!BridgeProtocol.text(hello, "type").equals("inspection-ready")
                    || !hello.has("protocolVersion") || hello.get("protocolVersion").getAsInt() != BridgeProtocol.VERSION) {
                    throw new IllegalArgumentException("本地通道握手无效");
                }
            }
            checkCancelled(context.generation(), context.cancelled());
            String id = UUID.randomUUID().toString();
            var frame = new JsonObject(); frame.addProperty("id", id); frame.add("request", request);
            writer.write((frame + "\n").getBytes(StandardCharsets.UTF_8)); writer.flush();
            var reply = read();
            if (!BridgeProtocol.text(reply, "id").equals(id)) { throw new IllegalArgumentException("本地通道回执已过期"); }
            checkCancelled(context.generation(), context.cancelled());
            return reply;
        } catch (Exception error) { drop(process); throw error; }
        finally { active.compareAndSet(call, null); }
    }

    private void checkCancelled(long expected, BooleanSupplier cancelled) {
        if (!enabled || cancelled.getAsBoolean() || generation.get() != expected) { throw new CancellationException("本地查询已取消"); }
    }

    static boolean readOnly(JsonObject request) {
        String operation = BridgeProtocol.text(request, "operation");
        if (Set.of("sessions", "history", "models", "agents", "sync").contains(operation)) { return true; }
        var payload = request.has("payload") && request.get("payload").isJsonObject() ? request.getAsJsonObject("payload") : new JsonObject();
        String action = BridgeProtocol.text(payload, "action");
        if (operation.equals("configuration")) { return action.isBlank() || action.equals("read"); }
        return operation.equals("workspace") && Set.of("sessionList", "sessionInfo", "sessionPreview", "changes", "diff", "filePage", "imageResource").contains(action);
    }

    private JsonObject read() throws Exception {
        String line = BridgeProtocol.readFrame(reader);
        if (line == null) { throw new EOFException("本地通道已断开"); }
        return JsonParser.parseString(line).getAsJsonObject();
    }

    private void drop(OwnedProcess process) { owned.compareAndSet(process, null); process.stop(); }

    /** 排队请求的取消不能停止另一个请求正在使用的进程。 */
    public void cancel(Object owner) {
        Call call = active.get();
        if (call != null && call.owner() == owner && active.compareAndSet(call, null)) { drop(call.process()); }
    }

    /** 面板销毁仍可停止全部自有查询，不等待阻塞读取锁。 */
    @Override public void close() {
        generation.incrementAndGet();
        var process = owned.getAndSet(null);
        if (process != null) { process.stop(); }
    }
    public void capture() { var process = owned.get(); if (process != null) { process.capture(); } }
}
