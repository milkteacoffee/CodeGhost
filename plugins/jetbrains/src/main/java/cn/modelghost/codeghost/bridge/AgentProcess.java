package cn.modelghost.codeghost.bridge;

import com.google.gson.JsonObject;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Consumer;

public final class AgentProcess implements AutoCloseable {
    public record Exit(boolean success, boolean cancelled, String message) { }
    private final BridgeConfig config;
    private final BridgeRequest request;
    private final String requestId;
    private final Consumer<JsonObject> events;
    private final Consumer<Exit> completion;
    private final AtomicBoolean finished = new AtomicBoolean();
    private final AtomicBoolean started = new AtomicBoolean();
    private final AtomicReference<String> stopReason = new AtomicReference<>();
    private final ThreadPoolExecutor workers = new ThreadPoolExecutor(3, 3, 0, TimeUnit.SECONDS,
        new ArrayBlockingQueue<>(8), task -> daemon(task, "codeghost-ide-io"), new ThreadPoolExecutor.AbortPolicy());
    private final ScheduledThreadPoolExecutor watchdog = new ScheduledThreadPoolExecutor(1,
        task -> daemon(task, "codeghost-ide-watchdog"));
    private volatile Process process;
    private volatile OwnedProcess owned;
    private volatile boolean hello;
    private volatile JsonObject result;
    private volatile long startedAt;
    private volatile long lastEventAt;
    private volatile long stoppedAt;
    private volatile long exitedAt;

    public AgentProcess(BridgeConfig config, BridgeRequest request, Consumer<JsonObject> events, Consumer<Exit> completion) {
        this.config = config;
        this.request = request;
        this.requestId = request.newRequestId();
        this.events = events;
        this.completion = completion;
        watchdog.setRemoveOnCancelPolicy(true);
    }

    public void start() {
        if (!started.compareAndSet(false, true) || finished.get()) {
            throw new IllegalStateException("任务进程不能重复启动");
        }
        request.frame(requestId);
        startedAt = System.nanoTime();
        lastEventAt = startedAt;
        watchdog.scheduleWithFixedDelay(this::watch, 100, 100, TimeUnit.MILLISECONDS);
        workers.execute(this::run);
    }

    /** 仅投影本实例实际持有的进程，不扫描其他应用，也不把历史 PID 当成控制权。 */
    public JsonObject processSnapshot() {
        var snapshot = new JsonObject(); snapshot.addProperty("requestId", requestId);
        snapshot.addProperty("model", request.model()); snapshot.addProperty("running", !finished.get());
        var children = new com.google.gson.JsonArray();
        Process current = process;
        if (current != null && current.isAlive()) {
            snapshot.addProperty("pid", current.pid());
            current.descendants().limit(64).forEach(handle -> {
                var item = new JsonObject(); item.addProperty("pid", handle.pid()); item.addProperty("running", handle.isAlive());
                handle.info().startInstant().ifPresent(value -> item.addProperty("startedAt", value.toString())); children.add(item);
            });
        }
        snapshot.add("children", children); return snapshot;
    }

    private void run() {
        try {
            verifyRuntime();
            if (finished.get()) { return; }
            var builder = new ProcessBuilder(config.command()).directory(request.workspace().toFile());
            builder.environment().putAll(config.environment());
            process = builder.start();
            owned = new OwnedProcess(process);
            if (finished.get()) { owned.stop(); return; }
            workers.execute(this::drainError);
            try (BufferedReader reader = new BufferedReader(new InputStreamReader(process.getInputStream(), StandardCharsets.UTF_8))) {
                String line;
                while (!finished.get() && (line = BridgeProtocol.readFrame(reader)) != null) {
                    accept(BridgeProtocol.parse(line));
                }
            }
            if (!process.waitFor(3, TimeUnit.SECONDS)) {
                finish(new Exit(false, false, "输出已关闭，但运行进程没有退出；未确认任务完成"));
            } else {
                complete(process.exitValue());
            }
        } catch (IOException error) {
            finish(new Exit(false, stoppedAt != 0, "CodeGhost 运行通道不可用；请选择支持 IDEA 的新版运行程序，任务未自动重发"));
        } catch (InterruptedException error) {
            Thread.currentThread().interrupt();
            finish(new Exit(false, true, "运行已中断，未确认任务完成"));
        } catch (RuntimeException error) {
            finish(new Exit(false, false, "运行时返回无效数据，已隔离本次执行"));
        }
    }

    private void verifyRuntime() throws IOException, InterruptedException {
        if (config.command().size() != 3 || !config.command().get(1).equals("ide")
            || !config.command().get(2).equals("--stdio")) { return; }
        process = new ProcessBuilder(config.command().getFirst(), "--help").redirectError(ProcessBuilder.Redirect.DISCARD).start();
        owned = new OwnedProcess(process);
        var timeout = watchdog.schedule(() -> finish(new Exit(false, false, "运行时兼容检查超时；未发送任务")),
            config.startup().toMillis(), TimeUnit.MILLISECONDS);
        try {
            byte[] help = process.getInputStream().readNBytes(65537);
            if (help.length > 65536 || !process.waitFor(1, TimeUnit.SECONDS) || process.exitValue() != 0
                || !new String(help, StandardCharsets.UTF_8).contains("codeghost ide --stdio")) {
                throw new IOException("所选程序不支持 IDEA 协议");
            }
        } finally {
            timeout.cancel(false);
            owned.stop();
            exitedAt = 0;
        }
    }

    private void accept(JsonObject event) throws IOException {
        lastEventAt = System.nanoTime();
        String type = BridgeProtocol.text(event, "type");
        if (!hello) {
            if (!"hello".equals(type)) { throw new IOException("缺少运行时握手"); }
            if (request.permissionMode() != null && (!event.has("capabilities")
                || !event.getAsJsonArray("capabilities").contains(new com.google.gson.JsonPrimitive("scoped-approval")))) {
                finish(new Exit(false, false, "当前运行程序不支持细粒度审批，请更新到 CodeGhost v0.0.3.9 或更新版本；任务未发送"));
                return;
            }
            if (request.agentProfileId() != null && !request.agentProfileId().isBlank() && (!event.has("capabilities")
                || !event.getAsJsonArray("capabilities").contains(new com.google.gson.JsonPrimitive("agent-profiles")))) {
                finish(new Exit(false, false, "请更新 CodeGhost 运行程序以使用 Agent 配置，当前任务尚未发送"));
                return;
            }
            hello = true;
              if (request.providerId() != null && !request.providerId().isBlank() && (!event.has("capabilities")
                  || !event.getAsJsonArray("capabilities").contains(new com.google.gson.JsonPrimitive("model-route")))) {
                  finish(new Exit(false, false, "请更新 CodeGhost 运行程序，当前版本无法固定模型连接；任务尚未发送")); return;
              }
            if (!request.attachmentPaths().isEmpty() && (!event.has("capabilities")
                || !event.getAsJsonArray("capabilities").contains(new com.google.gson.JsonPrimitive("attachments")))) {
                finish(new Exit(false, false, "请更新 CodeGhost 运行程序以发送图片附件；任务尚未发送")); return;
            }
            if (request.reasoning() != null && !request.reasoning().isBlank() && (!event.has("capabilities")
                || !event.getAsJsonArray("capabilities").contains(new com.google.gson.JsonPrimitive("reasoning-control")))) {
                finish(new Exit(false, false, "请更新 CodeGhost 运行程序以使用插件思考设置，当前任务尚未发送"));
                return;
            }
            if ("plan".equals(request.permissionMode()) && (!event.has("capabilities")
                || !event.getAsJsonArray("capabilities").contains(new com.google.gson.JsonPrimitive("plan-review")))) {
                finish(new Exit(false, false, "当前程序不支持计划确认，请重新识别 CodeGhost。")); return;
            }
            if ("fullauto".equals(request.permissionMode()) && (!event.has("capabilities")
                || !event.getAsJsonArray("capabilities").contains(new com.google.gson.JsonPrimitive("autonomous-execution")))) {
                finish(new Exit(false, false, "当前运行程序尚未支持插件自主执行，请更新 CodeGhost 并重新识别；任务未发送。")); return;
            }
            if (!request.referenceRoots().isEmpty() && (!event.has("capabilities")
                || !event.getAsJsonArray("capabilities").contains(new com.google.gson.JsonPrimitive("reference-roots")))) {
                finish(new Exit(false, false, "请更新 CodeGhost 运行程序以读取参考目录，当前任务尚未发送")); return;
            }
            if (!supportsRequestAccess(event)) { return; }
            send(request.frame(requestId));
            return;
        }
        if ("hello".equals(type) || result != null) { throw new IOException("运行时事件顺序无效"); }
        if ("result".equals(type)) { result = event; }
        if (!"heartbeat".equals(type)) { events.accept(event); }
    }

    /** 新合同必须由运行程序声明支持，避免旧程序把新字段拒绝为发送失败。 */
    private boolean supportsRequestAccess(JsonObject event) {
        var frame = request.frame(requestId);
        String missing = frame.has("interactionMode") && !hasCapability(event, "interaction-modes") ? "对话模式"
            : frame.has("accessScope") && !hasCapability(event, "run-access") ? "本轮访问范围"
            : frame.has("computerTarget") && !hasCapability(event, "computer-use") ? "电脑操作" : "";
        if (missing.isEmpty()) { return true; }
        finish(new Exit(false, false, "请更新 CodeGhost 运行程序以使用" + missing + "；当前任务尚未发送"));
        return false;
    }

    private static boolean hasCapability(JsonObject event, String capability) {
        return event.has("capabilities") && event.get("capabilities").isJsonArray()
            && event.getAsJsonArray("capabilities").contains(new com.google.gson.JsonPrimitive(capability));
    }

    private void drainError() {
        try (var stream = process.getErrorStream()) {
            byte[] buffer = new byte[4096];
            while (stream.read(buffer) != -1 && !finished.get()) { }
        } catch (IOException ignored) {
            System.getLogger(AgentProcess.class.getName()).log(System.Logger.Level.DEBUG, "运行时诊断流已关闭");
        }
    }

    public void approve(String approvalId, boolean allow) {
        approve(approvalId, allow ? "approve" : "reject");
    }

    public void approve(String approvalId, String decision) {
        if (approvalId == null || !approvalId.matches("[A-Za-z0-9_-]{1,256}")) {
            throw new IllegalArgumentException("审批身份无效");
        }
        JsonObject frame = control("approval");
        frame.addProperty("approvalId", approvalId);
        if (!java.util.Set.of("approve", "approve-session", "reject").contains(decision)) {
            throw new IllegalArgumentException("审批决定无效");
        }
        frame.addProperty("decision", decision);
        send(frame);
    }

    public void cancel() {
        stop("任务已停止；已发生的文件操作不会自动撤销", true);
    }

    public void plan(String planId, String decision, String note) {
        if (!planId.matches("[A-Za-z0-9_-]{1,256}") || !java.util.Set.of("approve", "reject").contains(decision) || note.length() > 4000) {
            throw new IllegalArgumentException("计划确认内容无效");
        }
        JsonObject frame = control("plan"); frame.addProperty("planId", planId);
        frame.addProperty("decision", decision); frame.addProperty("note", note); send(frame);
    }

    public void steer(String text) {
        if (text.isBlank() || text.length() > 4000 || !hello || stoppedAt != 0) { throw new IllegalArgumentException("当前无法追加要求"); }
        JsonObject frame = control("steer"); frame.addProperty("text", text); send(frame);
    }

    private void stop(String reason, boolean user) {
        if (finished.get() || !stopReason.compareAndSet(null, reason)) { return; }
        stoppedAt = System.nanoTime();
        if (!hello) { finish(new Exit(false, user, reason)); return; }
        send(control("cancel"));
    }

    private JsonObject control(String type) {
        JsonObject frame = new JsonObject();
        frame.addProperty("type", type);
        frame.addProperty("requestId", requestId);
        return frame;
    }

    private void send(JsonObject frame) {
        if (finished.get()) { return; }
        try {
            workers.execute(() -> write(frame));
        } catch (RejectedExecutionException error) {
            if (!finished.get()) { finish(new Exit(false, false, "控制消息过多，已停止本次运行；任务未自动重发")); }
        }
    }

    private void write(JsonObject frame) {
            if (finished.get()) { return; }
            long began = System.nanoTime();
            var timeout = watchdog.schedule(() -> {
                if (System.nanoTime() - began >= Duration.ofSeconds(3).toNanos()) {
                    finish(new Exit(false, false, "运行时控制写入超时，任务未自动重发"));
                }
            }, 3, TimeUnit.SECONDS);
            try {
                var output = process.getOutputStream();
                synchronized (output) {
                    output.write((frame + "\n").getBytes(StandardCharsets.UTF_8));
                    output.flush();
                }
            } catch (IOException error) {
                finish(new Exit(false, false, "无法向运行时发送控制消息，任务未自动重发"));
            } finally {
                timeout.cancel(false);
            }
    }

    private void watch() {
        if (finished.get()) { return; }
        long now = System.nanoTime();
        if (owned != null) { owned.capture(); }
        if (!hello && now - startedAt > config.startup().toNanos()) {
            finish(new Exit(false, false, "启动超时；请确认使用支持 IDEA 协议的 CodeGhost 运行时"));
        } else if (stoppedAt != 0 && now - stoppedAt > Duration.ofSeconds(8).toNanos()) {
            finish(new Exit(false, true, stopReason.get() + "；协作停止超时，已结束本轮进程树，停止结果未完全确认"));
        } else if (now - startedAt > config.total().toNanos()) {
            stop("已达到单次运行时长上限，未自动重发任务", false);
        } else if (hello && now - lastEventAt > config.idle().toNanos()) {
            stop("运行通道长时间无响应，未自动重发任务", false);
        }
        if (process != null && !process.isAlive()) {
            if (exitedAt == 0) { exitedAt = now; }
            if (now - exitedAt > Duration.ofSeconds(4).toNanos()) { complete(process.exitValue()); }
        }
    }

    private void complete(int code) {
        if (stoppedAt != 0) {
            finish(new Exit(false, true, stopReason.get()));
        } else if (result == null) {
            finish(new Exit(false, false, "运行进程已退出，但没有完整结果；未确认完成，可继续原会话"));
        } else {
            boolean success = code == 0 && result.get("success").getAsBoolean() && result.get("exitCode").getAsInt() == 0;
            finish(new Exit(success, false, success ? "已完成" : "本轮未完成，请查看执行记录后继续"));
        }
    }

    private void finish(Exit exit) {
        if (!finished.compareAndSet(false, true)) { return; }
        try {
            if (owned != null) { owned.stop(); }
            completion.accept(exit);
        } finally {
            watchdog.shutdownNow();
            workers.shutdownNow();
        }
    }

    @Override
    public void close() {
        finish(new Exit(false, true, "项目已关闭，本轮执行已终止；完整记录保存在 CodeGhost 本地"));
    }

    private static Thread daemon(Runnable task, String name) {
        Thread thread = new Thread(task, name);
        thread.setDaemon(true);
        return thread;
    }
}
