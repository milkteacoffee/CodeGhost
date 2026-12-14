package cn.modelghost.codeghost.bridge;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import java.util.Set;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Consumer;

public final class WorkspaceQuery implements AutoCloseable {
    public record Reply(JsonObject data, String error) { public boolean success() { return data != null; } }
    private final List<String> command;
    private final JsonObject request;
    private final Consumer<Reply> completion;
    private final Duration timeout;
    private final AtomicBoolean finished = new AtomicBoolean();
    private final AtomicBoolean started = new AtomicBoolean();
    private final ScheduledExecutorService watchdog = Executors.newSingleThreadScheduledExecutor(task -> {
        Thread thread = new Thread(task, "codeghost-query-watchdog"); thread.setDaemon(true); return thread;
    });
    private volatile OwnedProcess owned;
    private final InspectionConnection connection;

    public WorkspaceQuery(List<String> command, JsonObject request, Duration timeout, Consumer<Reply> completion) {
        this(command, request, timeout, completion, null);
    }

    public WorkspaceQuery(List<String> command, JsonObject request, Duration timeout, Consumer<Reply> completion, InspectionConnection connection) {
        this.command = List.copyOf(command); this.request = request.deepCopy(); this.timeout = timeout; this.completion = completion;
        this.connection = connection;
    }

    public static JsonObject request(Path workspace, String operation, String sessionId, Integer before) {
        if (!Set.of("sessions", "history", "models", "agents", "configuration").contains(operation) || !workspace.isAbsolute()
            || operation.equals("history") && (sessionId == null || !sessionId.matches("[A-Za-z0-9_-]{1,256}"))
            || before != null && (before < 0 || !operation.equals("history"))) {
            throw new IllegalArgumentException("本地查询范围无效");
        }
        JsonObject request = new JsonObject();
        request.addProperty("protocolVersion", BridgeProtocol.VERSION);
        request.addProperty("workspace", workspace.normalize().toString());
        request.addProperty("operation", operation);
        if (operation.equals("history")) { request.addProperty("sessionId", sessionId); }
        if (before != null) { request.addProperty("before", before); }
        return request;
    }

    public void start() {
        if (!started.compareAndSet(false, true) || finished.get()) { throw new IllegalStateException("本地查询不能重复启动"); }
        watchdog.schedule(() -> finish(new Reply(null, "本地读取超时，未发送模型请求")), timeout.toMillis(), TimeUnit.MILLISECONDS);
        watchdog.scheduleWithFixedDelay(() -> { if (owned != null) { owned.capture(); } if (connection != null) { connection.capture(); } }, 100, 100, TimeUnit.MILLISECONDS);
        Thread worker = new Thread(this::run, "codeghost-workspace-query"); worker.setDaemon(true); worker.start();
    }

    private void run() {
        try {
            if (finished.get()) { return; }
            if (connection != null && connection.enabled()) {
                validate(connection.query(command, request, this, finished::get), 0); return;
            }
            Process process = new ProcessBuilder(command).directory(Path.of(BridgeProtocol.text(request, "workspace")).toFile())
                .redirectError(ProcessBuilder.Redirect.DISCARD).start();
            owned = new OwnedProcess(process);
            if (finished.get()) { owned.stop(); return; }
            var input = process.getOutputStream();
            input.write((request + "\n").getBytes(StandardCharsets.UTF_8)); input.close();
            JsonObject response;
            try (var reader = new BufferedReader(new InputStreamReader(process.getInputStream(), StandardCharsets.UTF_8))) {
                String line = BridgeProtocol.readFrame(reader);
                response = JsonParser.parseString(line == null ? "null" : line).getAsJsonObject();
                if (BridgeProtocol.readFrame(reader) != null) { throw new IllegalArgumentException("查询返回多余数据"); }
            }
            if (!process.waitFor(3, TimeUnit.SECONDS)) { throw new IllegalArgumentException("查询程序未退出"); }
            validate(response, process.exitValue());
        } catch (InterruptedException error) {
            Thread.currentThread().interrupt(); finish(new Reply(null, "本地读取已中断"));
        } catch (Exception error) {
            finish(new Reply(null, "本地读取未完成，请重试；若仍失败，请在环境设置重新识别程序。"));
        }
    }

    private void validate(JsonObject response, int exitCode) {
            if (!response.has("protocolVersion") || response.get("protocolVersion").getAsInt() != BridgeProtocol.VERSION
                || !response.has("success") || !response.get("success").getAsJsonPrimitive().isBoolean()
                ) {
                finish(new Reply(null, "程序返回的协议不兼容，请重新识别 CodeGhost。")); return;
            }
            if (!response.get("success").getAsBoolean()) { finish(new Reply(null, failureMessage(response))); return; }
            if (exitCode != 0 || !response.has("data") || !response.get("data").isJsonObject()) {
                finish(new Reply(null, "本地读取未完成，请重试。")); return;
            }
            JsonObject data = response.getAsJsonObject("data");
            var payload = request.has("payload") && request.get("payload").isJsonObject() ? request.getAsJsonObject("payload") : new JsonObject();
            boolean modelRequest = BridgeProtocol.text(request, "operation").equals("configuration") && BridgeProtocol.text(payload, "action").equals("refreshModels")
                || BridgeProtocol.text(request, "operation").equals("workspace") && (BridgeProtocol.text(payload, "action").equals("enhancePrompt")
                    || BridgeProtocol.text(payload, "action").equals("voiceInput") && BridgeProtocol.text(payload, "command").equals("transcribe"));
            int networkRequests = data.has("networkRequests") ? data.get("networkRequests").getAsInt() : -1;
            if (!BridgeProtocol.text(data, "operation").equals(BridgeProtocol.text(request, "operation"))
                || networkRequests < 0 || networkRequests > (modelRequest ? 1 : 0)) {
                throw new IllegalArgumentException("查询结果范围无效");
            }
            finish(new Reply(data, null));
    }

    /** 不展示未经信任的上游错误正文。 */
    public static String failureMessage(JsonObject response) {
        String code = response.has("failure") && response.get("failure").isJsonObject()
            ? BridgeProtocol.text(response.getAsJsonObject("failure"), "code") : "";
        return switch (code) {
            case "storage_unavailable" -> "本地记录暂时无法读取，请重试；仍失败可运行本地诊断。";
            case "credentials_unavailable" -> "系统凭据暂不可用，请重新打开 CodeGhost 后重试。";
            case "read_timeout" -> "首次启动或本地读取用时较长，请重试。";
            case "session_unavailable" -> "此会话已变化或不属于当前项目，请刷新历史列表。";
            case "configuration_invalid" -> "模型配置暂不可读，请检查模型设置后重试。";
            case "review_conflict" -> "文件或记录已变化，请刷新后重试；没有覆盖外部修改。";
            case "workspace_busy" -> "项目正在执行其他操作，请等待结束后重试。";
            case "request_invalid" -> "当前操作与运行程序不兼容，请重新识别程序。";
            default -> "本地读取未完成，请重试或运行本地诊断。";
        };
    }

    private void finish(Reply reply) {
        if (!finished.compareAndSet(false, true)) { return; }
        watchdog.shutdownNow();
        if (owned != null) { owned.stop(); }
        if (!reply.success() && connection != null) { connection.cancel(this); }
        completion.accept(reply);
    }

    @Override public void close() { finish(new Reply(null, "已取消本地读取")); }
}
