package cn.modelghost.codeghost.bridge;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

/** 真实独立Java子进程复现断连、排队取消和写入不重放，不访问个人配置。 */
public final class InspectionStabilityRegression {
    private static int checks;
    private record Running(WorkspaceQuery query, CountDownLatch done, AtomicReference<WorkspaceQuery.Reply> reply) { }
    private record ReconnectCase(String mode, String operation, boolean succeeds, int processes) { }

    public static void main(String[] args) throws Exception {
        if (args.length >= 3 && args[0].equals("--fixture")) { fixture(args[1], Path.of(args[2])); }
    }

    public static int run() throws Exception {
        Path parent = Path.of(InspectionStabilityRegression.class.getProtectionDomain().getCodeSource().getLocation().toURI()).getParent();
        Path directory = Files.createTempDirectory(parent, "query-stability-");
        try {
            reconnect(directory.resolve("read"), new ReconnectCase("once", "models", true, 2));
            reconnect(directory.resolve("failed"), new ReconnectCase("disconnect", "models", false, 2));
            reconnect(directory.resolve("write"), new ReconnectCase("disconnect", "workspace", false, 1));
            reconnect(directory.resolve("stale"), new ReconnectCase("stale", "models", false, 1));
            queuedCancellation(directory.resolve("queued"));
            for (String action : List.of("sessionRename", "review", "refreshModels", "saveProvider", "unknown")) {
                var request = request("workspace"); var payload = new JsonObject(); payload.addProperty("action", action); request.add("payload", payload);
                check(!InspectionConnection.readOnly(request), "未知或写入不允许重放：" + action);
            }
        } finally {
            try (var entries = Files.list(directory)) { for (Path file : entries.toList()) { Files.delete(file); } }
            Files.delete(directory);
        }
        return checks;
    }

    private static JsonObject request(String operation) {
        var value = new JsonObject(); value.addProperty("protocolVersion", 1);
        value.addProperty("workspace", System.getProperty("user.dir")); value.addProperty("operation", operation);
        if (operation.equals("workspace")) { var payload = new JsonObject(); payload.addProperty("action", "sessionRename"); value.add("payload", payload); }
        return value;
    }

    private static List<String> command(String mode, Path marker) {
        var args = new ArrayList<String>();
        String executable = System.getProperty("os.name").toLowerCase(java.util.Locale.ROOT).contains("win") ? "java.exe" : "java";
        args.add(Path.of(System.getProperty("java.home"), "bin", executable).toString());
        args.addAll(List.of("-cp", System.getProperty("java.class.path"), InspectionStabilityRegression.class.getName(),
            "--fixture", mode, marker.toString(), "ide", "inspect"));
        return args;
    }

    private static Running start(List<String> command, JsonObject request, InspectionConnection connection, Duration timeout) {
        var done = new CountDownLatch(1); var reply = new AtomicReference<WorkspaceQuery.Reply>();
        var query = new WorkspaceQuery(command, request, timeout, value -> { reply.set(value); done.countDown(); }, connection);
        query.start(); return new Running(query, done, reply);
    }

    private static void reconnect(Path marker, ReconnectCase scenario) throws Exception {
        try (var connection = new InspectionConnection()) {
            connection.configure(true);
            var running = start(command(scenario.mode(), marker), request(scenario.operation()), connection, Duration.ofSeconds(5));
            check(running.done().await(7, TimeUnit.SECONDS), "断连查询有界完成");
            check(running.reply().get().success() == scenario.succeeds(), "断连结果准确：" + scenario.mode());
            check(Integer.parseInt(Files.readString(marker)) == scenario.processes(), "重连次数严格有界：" + scenario.mode());
            if (scenario.operation().equals("workspace")) { check(Files.readString(Path.of(marker + ".requests")).equals("1"), "写操作只发送一次"); }
            running.query().close();
        }
    }

    private static void queuedCancellation(Path marker) throws Exception {
        try (var connection = new InspectionConnection()) {
            connection.configure(true); var command = command("slow", marker);
            var first = start(command, request("models"), connection, Duration.ofSeconds(5));
            long deadline = System.nanoTime() + Duration.ofSeconds(3).toNanos();
            while (!Files.exists(Path.of(marker + ".requests")) && System.nanoTime() < deadline) { Thread.sleep(10); }
            check(Files.exists(Path.of(marker + ".requests")), "第一个请求确实已进入读取");
            var queued = start(command, request("models"), connection, Duration.ofMillis(50));
            check(queued.done().await(2, TimeUnit.SECONDS) && !queued.reply().get().success(), "排队请求超时准确返回");
            check(first.done().await(5, TimeUnit.SECONDS) && first.reply().get().success(), "排队取消不杀死当前读取");
            var third = start(command, request("models"), connection, Duration.ofSeconds(5));
            check(third.done().await(5, TimeUnit.SECONDS) && third.reply().get().success(), "后续请求仍可复用通道");
            check(Files.readString(marker).equals("1") && Files.readString(Path.of(marker + ".requests")).equals("2"), "已超时请求未在后台重放");
            first.query().close(); queued.query().close(); third.query().close();
        }
    }

    private static void fixture(String mode, Path marker) throws Exception {
        int starts = Files.exists(marker) ? Integer.parseInt(Files.readString(marker)) + 1 : 1;
        Files.writeString(marker, String.valueOf(starts));
        System.out.println("{\"type\":\"inspection-ready\",\"protocolVersion\":1}");
        var reader = new java.io.BufferedReader(new java.io.InputStreamReader(System.in, java.nio.charset.StandardCharsets.UTF_8));
        for (String line = reader.readLine(); line != null; line = reader.readLine()) {
            var frame = JsonParser.parseString(line).getAsJsonObject();
            Path requests = Path.of(marker + ".requests");
            int count = Files.exists(requests) ? Integer.parseInt(Files.readString(requests)) + 1 : 1;
            Files.writeString(requests, String.valueOf(count));
            if (mode.equals("disconnect") || mode.equals("once") && starts == 1) { return; }
            if (mode.equals("slow")) { Thread.sleep(350); }
            var data = new JsonObject(); data.addProperty("operation", BridgeProtocol.text(frame.getAsJsonObject("request"), "operation"));
            data.addProperty("networkRequests", 0); data.addProperty("count", count);
            var reply = new JsonObject(); reply.addProperty("id", mode.equals("stale") ? "wrong" : frame.get("id").getAsString());
            reply.addProperty("protocolVersion", 1); reply.addProperty("success", true); reply.add("data", data); System.out.println(reply);
        }
    }

    private static void check(boolean condition, String label) { if (!condition) { throw new AssertionError(label); } checks++; }
}
