package cn.modelghost.codeghost;

import cn.modelghost.codeghost.bridge.AgentProcess;
import cn.modelghost.codeghost.bridge.BridgeConfig;
import cn.modelghost.codeghost.bridge.BridgeProtocol;
import cn.modelghost.codeghost.bridge.BridgeRequest;
import cn.modelghost.codeghost.bridge.WorkspaceQuery;
import com.google.gson.JsonObject;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.StringReader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.nio.file.Files;
import java.util.ArrayList;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

public final class BridgeRegression {
    private static int passed;

    public static void main(String[] args) throws Exception {
        if (args.length == 2 && args[0].equals("--query-fixture")) { queryFixture(args[1]); return; }
        if (args.length == 4 && args[0].equals("--inspection-fixture")) { inspectionFixture(args[1]); return; }
        if (args.length == 2 && args[0].equals("--fixture")) { fixture(args[1]); return; }
        if (args.length == 3 && args[0].equals("--protected-root-fixture")) { protectedRootFixture(Path.of(args[1]), Path.of(args[2])); return; }
        protocolCases();
        accessContractCases();
        referenceRootCases();
        bufferCases();
        inspectionCases();
        passed += cn.modelghost.codeghost.bridge.InspectionStabilityRegression.run();
        for (String mode : List.of("success", "invalid", "wrong-scope", "network", "oversize", "extra", "crash", "timeout", "cancel")) { queryCase(mode); }
        for (String mode : List.of("success", "no-result", "bad-hello", "partial", "oversize", "stderr", "cancel", "idle", "no-hello",
            "approval", "approval-session", "legacy-runtime", "reasoning", "legacy-reasoning", "heartbeat", "crash-after-result", "total", "fullauto", "legacy-fullauto", "reference-roots", "legacy-reference-roots",
            "chat", "legacy-chat", "run-access", "legacy-run-access", "computer-use", "legacy-computer-use", "legacy-run-contract")) {
            processCase(mode);
        }
        System.out.println("PASS " + passed + " IDEA bridge checks");
    }

    private static void inspectionFixture(String mode) throws Exception {
        System.out.println("{\"type\":\"inspection-ready\",\"protocolVersion\":" + (mode.equals("bad-hello") ? 2 : 1) + "}");
        var reader = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
        for (int count = 1; count <= 3; count++) {
            String line = reader.readLine(); if (line == null) { return; }
            if (mode.equals("timeout")) { Thread.sleep(10000); return; }
            if (mode.equals("crash")) { return; }
            var frame = com.google.gson.JsonParser.parseString(line).getAsJsonObject();
            var reply = new JsonObject(); reply.add("id", frame.get("id")); reply.addProperty("success", true); reply.addProperty("protocolVersion", 1);
            if (mode.equals("stale")) { reply.addProperty("id", "old-request"); }
            var data = new JsonObject(); data.addProperty("operation", "models"); data.addProperty("networkRequests", 0);
            data.addProperty("count", count); reply.add("data", data); System.out.println(reply);
        }
    }

    private static void inspectionCases() throws Exception {
        String java = Path.of(System.getProperty("java.home"), "bin", System.getProperty("os.name").startsWith("Windows") ? "java.exe" : "java").toString();
        for (String mode : List.of("success", "bad-hello", "stale", "crash", "timeout")) {
            try (var connection = new cn.modelghost.codeghost.bridge.InspectionConnection()) {
                connection.configure(true);
                for (int round = 1; round <= (mode.equals("success") ? 2 : 1); round++) {
                    var latch = new CountDownLatch(1); var result = new AtomicReference<WorkspaceQuery.Reply>();
                    var query = new WorkspaceQuery(List.of(java, "-cp", System.getProperty("java.class.path"), BridgeRegression.class.getName(),
                        "--inspection-fixture", mode, "ide", "inspect"), WorkspaceQuery.request(Path.of(System.getProperty("user.dir")), "models", null, null),
                        Duration.ofMillis(mode.equals("timeout") ? 600 : 5000), reply -> { result.set(reply); latch.countDown(); }, connection);
                    query.start(); check(latch.await(8, TimeUnit.SECONDS), "stdio bounded completion " + mode);
                    check(result.get().success() == mode.equals("success"), "stdio validates reply " + mode);
                    if (mode.equals("success")) { check(result.get().data().get("count").getAsInt() == round, "stdio reuses process and reads fresh reply"); }
                    query.close();
                }
                connection.configure(false); check(!connection.enabled(), "legacy keeps one-shot path");
            }
        }
    }

    private static void queryCase(String mode) throws Exception {
        var request = WorkspaceQuery.request(Path.of(System.getProperty("user.dir")), "models", null, null);
        var latch = new CountDownLatch(1);
        var replies = new CopyOnWriteArrayList<WorkspaceQuery.Reply>();
        String java = Path.of(System.getProperty("java.home"), "bin", System.getProperty("os.name").startsWith("Windows") ? "java.exe" : "java").toString();
        var query = new WorkspaceQuery(List.of(java, "-cp", System.getProperty("java.class.path"), BridgeRegression.class.getName(), "--query-fixture", mode),
            request, Duration.ofMillis(mode.equals("timeout") ? 600 : 5000), reply -> { replies.add(reply); latch.countDown(); });
        query.start();
        if (mode.equals("cancel")) { Thread.sleep(150); query.close(); }
        check(latch.await(8, TimeUnit.SECONDS), "query bounded completion " + mode);
        check(replies.size() == 1 && replies.getFirst().success() == mode.equals("success"), "query reply validated " + mode);
        if (!mode.equals("success")) { check(!replies.getFirst().error().contains("fixture-secret"), "query never forwards raw error " + mode); }
        query.close();
        check(replies.size() == 1, "query completes once " + mode);
        try { WorkspaceQuery.request(Path.of("relative"), "history", "../escape", null); throw new AssertionError("invalid query accepted"); }
        catch (IllegalArgumentException expected) { passed++; }
    }

    private static void queryFixture(String mode) throws Exception {
        var reader = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
        String request = reader.readLine();
        if (request == null || !request.contains("models") || reader.readLine() != null) { System.exit(6); }
        if (mode.equals("timeout") || mode.equals("cancel")) { Thread.sleep(10000); return; }
        if (mode.equals("invalid")) { System.out.println("fixture-secret raw non-JSON"); return; }
        if (mode.equals("oversize")) { System.out.println("x".repeat(524289)); return; }
        System.out.println("{\"success\":true,\"protocolVersion\":1,\"data\":{\"operation\":\""
            + (mode.equals("wrong-scope") ? "sessions" : "models") + "\",\"networkRequests\":" + (mode.equals("network") ? 1 : 0) + ",\"models\":[]}}");
        if (mode.equals("extra")) { System.out.println("{}"); }
        if (mode.equals("crash")) { System.exit(4); }
    }

    private static void protocolCases() throws Exception {
        check(BridgeProtocol.readFrame(new StringReader("你好\r\n")).equals("你好"), "UTF-8 frame");
        check(BridgeProtocol.readFrame(new StringReader("")) == null, "clean EOF");
        rejects(() -> BridgeProtocol.readFrame(new StringReader("partial")), "partial frame");
        rejects(() -> BridgeProtocol.readFrame(new StringReader("a".repeat(524289) + "\n")), "oversize frame");
        rejects(() -> BridgeProtocol.parse("[]"), "non-object event");
        rejects(() -> BridgeProtocol.parse("{\"type\":\"eval\"}"), "unknown event");
        rejects(() -> BridgeProtocol.parse("{\"type\":\"hello\",\"engine\":\"CodeGhost\",\"protocolVersion\":2}"), "version mismatch");
        rejects(() -> BridgeProtocol.parse("{\"type\":\"result\",\"success\":\"true\",\"exitCode\":0}"), "invalid result");
        var request = new BridgeRequest(Path.of(System.getProperty("user.dir")), "-p 中文 /path\n第二行", "session-one", false);
        var frame = request.frame("request-one");
        check(!frame.get("allowWrite").getAsBoolean() && frame.get("prompt").getAsString().contains("第二行"), "request preserves data");
        rejects(() -> new BridgeRequest(request.workspace(), "  ", "", false).frame("one"), "empty task");
        rejects(() -> new BridgeRequest(request.workspace(), "文".repeat(50000), "", false).frame("one"), "UTF-8 task limit");
        var scoped = new BridgeRequest(request.workspace(), "fixture", "session-one", true, "confirm-changes", List.of("write_file"), "model-one").frame("request-two");
        check(scoped.get("permissionMode").getAsString().equals("confirm-changes"), "explicit host policy");
        var autonomous = new BridgeRequest(request.workspace(), "fixture", "session-one", true, "fullauto", List.of(), "model-one").frame("autonomous");
        check(autonomous.get("permissionMode").getAsString().equals("fullauto") && autonomous.get("allowWrite").getAsBoolean(), "explicit autonomous host policy");
        rejects(() -> new BridgeRequest(request.workspace(), "fixture", "session-one", false, "fullauto", List.of(), "").frame("one"), "autonomous mode cannot lift read-only authority");
        check(scoped.get("model").getAsString().equals("model-one"), "model ID reaches runtime");
        var reasoning = new BridgeRequest(request.workspace(), "fixture", "session-one", true, "safe", List.of(), "model-one", "", "超高").frame("one");
        check(reasoning.get("reasoning").getAsString().equals("超高"), "explicit reasoning reaches runtime");
        rejects(() -> new BridgeRequest(request.workspace(), "fixture", "session-one", true, "safe", List.of(), "model-one", "", "unsupported").frame("one"), "reject unrecognized reasoning control");
        check(scoped.getAsJsonArray("sessionAllowedTools").get(0).getAsString().equals("write_file"), "scoped grants serialized");
        rejects(() -> new BridgeRequest(request.workspace(), "fixture", "session-one", false, "safe", List.of(), "").frame("one"), "inconsistent permission policy");
        rejects(() -> new BridgeRequest(request.workspace(), "fixture", "session-one", true, "safe", List.of("exec_command"), "").frame("one"), "commands cannot receive session grants");
        rejects(() -> new BridgeRequest(request.workspace(), "fixture", "session-one", true, "safe", List.of("write_file", "write_file", "write_file", "write_file"), "").frame("one"), "bounded session grants");
        rejects(() -> new BridgeRequest(request.workspace(), "fixture", "session-one", true, null, List.of("write_file"), "").frame("one"), "grants require explicit policy");
        SessionPermissions grants = new SessionPermissions();
        grants.allow("session-one", "write_file");
        check(grants.tools("session-one").equals(List.of("write_file")), "grant current session");
        check(grants.tools("session-two").isEmpty(), "new session does not inherit grants");
        rejects(() -> grants.allow("session-one", "delete_file"), "delete always independent");
        grants.clear("session-one"); check(grants.tools("session-one").isEmpty(), "revoke grants");
    }

    private static BridgeRequest referenceRequest(List<String> roots) {
        return new BridgeRequest(Path.of(System.getProperty("user.dir")), "只读参考 fixture", "", false,
            null, List.of(), "", "", "", List.of(), "", "", java.util.Map.of(), roots);
    }

    private static void protectedRootFixture(Path protectedRoot, Path child) throws Exception {
        var grants = new java.util.LinkedHashSet<String>();
        rejects(() -> grants.add(BridgeRequest.validateReferenceRoot(protectedRoot.toString()).toString()), "protected root rejected before grant");
        check(grants.isEmpty(), "rejected directory never enters grant set");
        rejects(() -> BridgeRequest.validateReferenceRoot(protectedRoot.resolve(".").toString()), "protected root alias rejected");
        rejects(() -> referenceRequest(List.of(protectedRoot.toString())).frame("protected"), "frame revalidates protected root");
        check(BridgeRequest.validateReferenceRoot(child.toString()).equals(child.toRealPath()), "protected root child remains eligible like Rust");
        check(referenceRequest(List.of(child.toString())).frame("child").getAsJsonArray("referenceRoots").size() == 1, "child directory frame remains eligible");
    }

    private static void referenceRootCases() throws Exception {
        Path workspace = Path.of(System.getProperty("user.dir")).toAbsolutePath().normalize();
        Path repository = workspace;
        while (repository != null && !(Files.isDirectory(repository.resolve("app/src-tauri"))
            && Files.isDirectory(repository.resolve("plugins/jetbrains/src")))) { repository = repository.getParent(); }
        if (repository == null) { throw new IllegalStateException("参考目录回归必须从项目内启动"); }
        Path temporaryRoot = repository.toRealPath();
        String configuredRoot = System.getProperty("codeghost.test.tmpRoot");
        if (configuredRoot != null) {
            if (configuredRoot.isBlank()) { throw new IllegalArgumentException("codeghost.test.tmpRoot 不能为空"); }
            temporaryRoot = Path.of(configuredRoot).toRealPath();
            if (!Files.isDirectory(temporaryRoot) || !temporaryRoot.startsWith(repository.toRealPath())) {
                throw new IllegalArgumentException("codeghost.test.tmpRoot 必须是已存在的项目内目录");
            }
        }
        // Own only the child fixture, never the supplied parent or another run's .dgb-local.
        Path sandbox = Files.createTempDirectory(temporaryRoot, ".bridge-reference-roots-");
        var created = new ArrayList<Path>();
        try {
            var roots = new ArrayList<String>();
            for (int index = 0; index < 17; index++) {
                Path directory = Files.createDirectory(sandbox.resolve("参考-" + index));
                created.add(directory); roots.add(directory.toString());
            }
            check(!new BridgeRequest(workspace, "legacy", "", false).frame("legacy").has("referenceRoots"), "legacy constructor omits reference roots");
            check(!referenceRequest(List.of()).frame("empty").has("referenceRoots"), "empty reference roots omitted");
            var mutable = new ArrayList<>(roots.subList(0, 16));
            var snapshot = referenceRequest(mutable); mutable.clear();
            var frame = snapshot.frame("bounded");
            check(frame.getAsJsonArray("referenceRoots").size() == 16, "sixteen reference roots serialized from immutable snapshot");
            check(frame.getAsJsonArray("referenceRoots").get(0).getAsString().equals(roots.getFirst()), "reference root Unicode path preserved");
            check(!frame.get("allowWrite").getAsBoolean() && !frame.has("sessionAllowedTools"), "references do not elevate write or command permission");
            rejects(() -> snapshot.referenceRoots().add(roots.get(16)), "reference root accessor immutable");
            rejects(() -> referenceRequest(roots).frame("overflow"), "seventeen reference roots rejected");
            Path file = Files.createFile(sandbox.resolve("not-directory.txt")); created.add(file);
            for (String invalid : List.of("relative/path", "", file.toString(), sandbox.resolve("missing").toString(), "x".repeat(4097))) {
                rejects(() -> referenceRequest(List.of(invalid)).frame("invalid"), "invalid reference root rejected");
            }
            check(BridgeRequest.validateReferenceRoot(roots.getFirst()).equals(Path.of(roots.getFirst()).toRealPath()), "valid reference canonicalized before host grant");
            check(BridgeRequest.validateReferenceRoot(Path.of(roots.getFirst()).resolve(".").toString()).equals(Path.of(roots.getFirst()).toRealPath()), "dot alias canonicalized");
            rejects(() -> BridgeRequest.validateReferenceRoot(sandbox.getRoot().toString()), "host rejects disk root before grant");
            rejects(() -> referenceRequest(List.of(sandbox.getRoot().toString())).frame("disk-root"), "frame rejects disk root");
            Path child = Files.createDirectory(Path.of(roots.getFirst()).resolve("project")); created.add(child);
            Path unicodeLong = Files.createDirectory(sandbox.resolve("长".repeat(80))); created.add(unicodeLong);
            String prefix = unicodeLong + java.io.File.separator;
            String overBytes = prefix + ("." + java.io.File.separator).repeat((4095 - prefix.length()) / 2);
            check(overBytes.length() < 4096 && overBytes.getBytes(StandardCharsets.UTF_8).length > 4096, "UTF-8 byte limit fixture");
            rejects(() -> BridgeRequest.validateReferenceRoot(overBytes), "host uses Rust UTF-8 path byte limit");
            for (String name : List.of("USERPROFILE", "WINDIR", "SystemRoot")) {
                var command = new ArrayList<>(fixtureCommand("unused").subList(0, 4));
                command.addAll(List.of("--protected-root-fixture", roots.getFirst(), child.toString()));
                Path output = Files.createFile(sandbox.resolve("protected-" + name + ".log")); created.add(output);
                var builder = new ProcessBuilder(command).redirectErrorStream(true).redirectOutput(output.toFile());
                builder.environment().keySet().removeIf(key -> key.equalsIgnoreCase(name));
                builder.environment().put(name, roots.getFirst());
                Process process = builder.start();
                try {
                    boolean exited = process.waitFor(10, TimeUnit.SECONDS);
                    if (!exited || process.exitValue() != 0) {
                        try (var stream = Files.newInputStream(output)) {
                            byte[] diagnostic = stream.readNBytes(8193);
                            System.err.println("Protected root fixture " + name + " output (max 8192 bytes):\n"
                                + new String(diagnostic, 0, Math.min(diagnostic.length, 8192), StandardCharsets.UTF_8)
                                + (diagnostic.length > 8192 ? "\n[truncated]" : ""));
                        }
                    }
                    check(exited, "protected root fixture bounded " + name);
                    check(process.exitValue() == 0, "protected root and child scope " + name);
                } finally { if (process.isAlive()) { process.destroyForcibly(); process.waitFor(5, TimeUnit.SECONDS); } }
            }
            var nullable = new ArrayList<String>(); nullable.add(null);
            rejects(() -> referenceRequest(nullable), "null reference root rejected");
            rejects(() -> referenceRequest(null), "null reference root collection rejected");
        } finally {
            for (int index = created.size() - 1; index >= 0; index--) { Files.deleteIfExists(created.get(index)); }
            Files.deleteIfExists(sandbox);
        }
    }

    private static void bufferCases() {
        TranscriptBuffer buffer = new TranscriptBuffer();
        buffer.append("你好");
        check(buffer.drain().text().equals("你好"), "stream buffer");
        buffer.append("x".repeat(220000));
        var batch = buffer.drain();
        check(batch.text().length() == 200000 && batch.omitted() == 20000, "bounded output with omission count");
        buffer.append("a".repeat(120000));
        buffer.append("b".repeat(120000));
        batch = buffer.drain();
        check(batch.omitted() == 40000 && batch.text().endsWith("b".repeat(100)), "incremental overflow");
        check(buffer.drain().omitted() == 0, "buffer resets after drain");
    }

    /** 验证新合同不改变旧默认请求，并约束纯对话与目标窗口授权。 */
    private static void accessContractCases() throws Exception {
        var legacy = new BridgeRequest(Path.of(System.getProperty("user.dir")), "fixture", "", false).frame("old");
        check(!legacy.has("interactionMode") && !legacy.has("accessScope"), "old default request omits unsupported fields");
        var chat = accessRequest("chat", "machine", "selected-window").frame("chat");
        check(!chat.get("allowWrite").getAsBoolean() && chat.getAsJsonArray("sessionAllowedTools").isEmpty(), "chat clears write grants");
        check(chat.get("accessScope").getAsString().equals("project") && !chat.has("computerTarget"), "chat clears machine and computer access");
        var machine = accessRequest("execute", "machine", "selected-window").frame("computer");
        check(machine.get("computerTarget").getAsString().equals("selected-window"), "selected target reaches runtime");
        rejects(() -> accessRequest("unknown", "project", "").frame("invalid"), "invalid interaction mode rejected");
        rejects(() -> accessRequest("execute", "invalid", "").frame("invalid"), "invalid scope rejected");
        rejects(() -> accessRequest("execute", "project", "window").frame("invalid"), "computer requires machine access");
        rejects(() -> accessRequest("execute", "machine", "x".repeat(1025)).frame("invalid"), "computer target bounded");
    }

    private static BridgeRequest accessRequest(String interaction, String scope, String target) {
        return new BridgeRequest(Path.of(System.getProperty("user.dir")), "fixture", "session-one", true,
            "safe", List.of("write_file"), "", "", "", List.of(), "", "", java.util.Map.of(), List.of(), interaction, scope, target);
    }

    private static void processCase(String mode) throws Exception {
        var command = fixtureCommand(mode);
        Duration startup = Duration.ofMillis(mode.equals("no-hello") ? 300 : 5000);
        Duration idle = Duration.ofMillis(mode.equals("idle") || mode.equals("heartbeat") ? 300 : 5000);
        var config = new BridgeConfig(command, startup, idle, mode.equals("total") ? Duration.ofMillis(700) : Duration.ofSeconds(15));
        var request = mode.equals("chat") || mode.equals("legacy-chat") ? accessRequest("chat", "", "")
            : mode.equals("run-access") || mode.equals("legacy-run-access") ? accessRequest("execute", "project", "")
            : mode.equals("computer-use") || mode.equals("legacy-computer-use") ? accessRequest("execute", "machine", "selected-window")
            : mode.equals("reference-roots") || mode.equals("legacy-reference-roots")
            ? referenceRequest(List.of(Path.of(System.getProperty("user.dir")).toAbsolutePath().normalize().toString()))
            : mode.equals("reasoning") || mode.equals("legacy-reasoning")
            ? new BridgeRequest(Path.of(System.getProperty("user.dir")), "fixture", "", false, null, List.of(), "model", "", "高")
            : mode.equals("fullauto") || mode.equals("legacy-fullauto") || mode.equals("legacy-run-contract")
            ? new BridgeRequest(Path.of(System.getProperty("user.dir")), "fixture", "session-one", true, "fullauto", List.of(), "")
            : mode.equals("approval-session") || mode.equals("legacy-runtime")
            ? new BridgeRequest(Path.of(System.getProperty("user.dir")), "fixture prompt /中文", "session-one", true, "confirm-changes", List.of(), "")
            : new BridgeRequest(Path.of(System.getProperty("user.dir")), "fixture prompt /中文", "", false);
        List<JsonObject> events = new CopyOnWriteArrayList<>();
        AtomicReference<AgentProcess.Exit> completed = new AtomicReference<>();
        AtomicReference<AgentProcess> current = new AtomicReference<>();
        CountDownLatch done = new CountDownLatch(1);
        try (AgentProcess client = new AgentProcess(config, request, event -> {
            events.add(event);
            if (BridgeProtocol.text(event, "type").equals("approval")) {
                current.get().approve(BridgeProtocol.text(event, "approvalId"), mode.equals("approval-session") ? "approve-session" : "approve");
            }
        }, exit -> { completed.set(exit); done.countDown(); })) {
            current.set(client);
            client.start();
            if (mode.equals("cancel")) {
                long deadline = System.nanoTime() + Duration.ofSeconds(5).toNanos();
                while (events.isEmpty() && System.nanoTime() < deadline) { Thread.sleep(10); }
                client.cancel();
            }
            check(done.await(12, TimeUnit.SECONDS), mode + " bounded completion");
            boolean expectedSuccess = List.of("success", "stderr", "approval", "approval-session", "reasoning", "heartbeat", "fullauto", "reference-roots", "chat", "run-access", "computer-use").contains(mode);
            check(completed.get().success() == expectedSuccess, mode + " accurate result");
            if (mode.equals("legacy-reference-roots")) {
                check(completed.get().message().contains("参考目录") && completed.get().message().contains("尚未发送") && events.isEmpty(), "old runtime rejected before receiving reference-root request");
            }
            if (mode.equals("legacy-reasoning")) { check(completed.get().message().contains("思考") && events.isEmpty(), "old runtime rejected before receiving reasoning request"); }
            if (mode.equals("legacy-fullauto")) { check(completed.get().message().contains("自主执行") && events.isEmpty(), "old runtime rejected before receiving autonomous request"); }
            if (List.of("legacy-chat", "legacy-run-access", "legacy-computer-use", "legacy-run-contract").contains(mode)) {
                check(completed.get().message().contains("尚未发送") && events.isEmpty(), "new access contract fails before sending: " + mode);
            }
            if (expectedSuccess) {
                check(events.stream().anyMatch(event -> BridgeProtocol.text(event, "text").equals("你好，IDEA")), mode + " streaming Unicode");
            }
            if (mode.equals("cancel") || mode.equals("idle") || mode.equals("total")) { check(completed.get().cancelled(), mode + " cooperative stop"); }
        }
    }

    private static List<String> fixtureCommand(String mode) {
        String java = Path.of(System.getProperty("java.home"), "bin", System.getProperty("os.name").startsWith("Windows") ? "java.exe" : "java").toString();
        return List.of(java, "-cp", System.getProperty("java.class.path"), BridgeRegression.class.getName(), "--fixture", mode);
    }

    private static void fixture(String mode) throws Exception {
        if (mode.equals("no-hello")) { Thread.sleep(10000); return; }
        if (mode.equals("bad-hello")) { System.out.println("not-json"); return; }
        System.out.println(List.of("chat", "run-access", "computer-use").contains(mode)
            ? "{\"type\":\"hello\",\"engine\":\"CodeGhost\",\"protocolVersion\":1,\"capabilities\":[\"scoped-approval\",\"interaction-modes\",\"run-access\",\"computer-use\"]}"
            : mode.equals("legacy-computer-use")
            ? "{\"type\":\"hello\",\"engine\":\"CodeGhost\",\"protocolVersion\":1,\"capabilities\":[\"scoped-approval\",\"run-access\"]}"
            : mode.equals("reference-roots")
            ? "{\"type\":\"hello\",\"engine\":\"CodeGhost\",\"protocolVersion\":1,\"capabilities\":[\"reference-roots\"]}"
            : mode.equals("reasoning")
            ? "{\"type\":\"hello\",\"engine\":\"CodeGhost\",\"protocolVersion\":1,\"capabilities\":[\"reasoning-control\"]}"
            : mode.equals("fullauto")
            ? "{\"type\":\"hello\",\"engine\":\"CodeGhost\",\"protocolVersion\":1,\"capabilities\":[\"scoped-approval\",\"autonomous-execution\",\"run-access\"]}"
            : mode.equals("legacy-run-contract")
            ? "{\"type\":\"hello\",\"engine\":\"CodeGhost\",\"protocolVersion\":1,\"capabilities\":[\"scoped-approval\",\"autonomous-execution\"]}"
            : List.of("approval-session", "legacy-fullauto", "legacy-chat", "legacy-run-access").contains(mode)
            ? "{\"type\":\"hello\",\"engine\":\"CodeGhost\",\"protocolVersion\":1,\"capabilities\":[\"scoped-approval\"]}"
            : "{\"type\":\"hello\",\"engine\":\"CodeGhost\",\"protocolVersion\":1}");
        System.out.flush();
        var reader = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
        String line = reader.readLine();
        if (List.of("legacy-reference-roots", "legacy-chat", "legacy-run-access", "legacy-computer-use", "legacy-run-contract").contains(mode)) {
            if (line != null) { System.out.println("{\"type\":\"text\",\"text\":\"unexpected-request\"}"); System.out.flush(); System.exit(3); }
            return;
        }
        var request = com.google.gson.JsonParser.parseString(line).getAsJsonObject();
        if (!"run".equals(BridgeProtocol.text(request, "type"))) { System.exit(3); }
        if (mode.equals("reference-roots") && (!request.has("referenceRoots") || request.getAsJsonArray("referenceRoots").size() != 1
            || !request.getAsJsonArray("referenceRoots").get(0).getAsString().equals(Path.of(System.getProperty("user.dir")).toAbsolutePath().normalize().toString())
            || request.get("allowWrite").getAsBoolean() || request.has("permissionMode"))) { System.exit(3); }
        if (mode.equals("reasoning") && !BridgeProtocol.text(request, "reasoning").equals("高")) { System.exit(3); }
        if (mode.equals("fullauto") && (!BridgeProtocol.text(request, "permissionMode").equals("fullauto") || !request.get("allowWrite").getAsBoolean())) { System.exit(3); }
        if (mode.equals("chat") && (!BridgeProtocol.text(request, "interactionMode").equals("chat") || request.get("allowWrite").getAsBoolean()
            || !request.getAsJsonArray("sessionAllowedTools").isEmpty() || !BridgeProtocol.text(request, "permissionMode").equals("read-only"))) { System.exit(3); }
        if (mode.equals("run-access") && !BridgeProtocol.text(request, "accessScope").equals("project")) { System.exit(3); }
        if (mode.equals("computer-use") && !BridgeProtocol.text(request, "computerTarget").equals("selected-window")) { System.exit(3); }
        if (mode.equals("success") && (request.has("interactionMode") || request.has("accessScope") || request.has("computerTarget"))) { System.exit(3); }
        if (mode.equals("no-result")) { return; }
        if (mode.equals("partial")) { System.out.print("{\"type\":\"text\""); return; }
        if (mode.equals("oversize")) { System.out.println("x".repeat(524290)); return; }
        System.out.println("{\"type\":\"start\"}");
        System.out.flush();
        if (mode.equals("cancel") || mode.equals("idle") || mode.equals("total")) {
            var control = com.google.gson.JsonParser.parseString(reader.readLine()).getAsJsonObject();
            if (!"cancel".equals(BridgeProtocol.text(control, "type"))) { System.exit(4); }
            System.out.println("{\"type\":\"result\",\"success\":false,\"exitCode\":5}");
            System.out.flush();
            System.exit(5);
        }
        if (mode.equals("approval") || mode.equals("approval-session")) {
            System.out.println("{\"type\":\"approval\",\"approvalId\":\"fixture-approval\",\"summary\":\"confirm\"}");
            System.out.flush();
            var control = com.google.gson.JsonParser.parseString(reader.readLine()).getAsJsonObject();
            if (!BridgeProtocol.text(control, "decision").equals(mode.equals("approval-session") ? "approve-session" : "approve")
                || !BridgeProtocol.text(control, "requestId").equals(BridgeProtocol.text(request, "requestId"))) { System.exit(4); }
        }
        if (mode.equals("heartbeat")) {
            for (int index = 0; index < 10; index++) {
                Thread.sleep(100);
                System.out.println("{\"type\":\"heartbeat\"}");
                System.out.flush();
            }
        }
        if (mode.equals("stderr")) { System.err.print("private-diagnostics".repeat(100000)); System.err.flush(); }
        byte[] unicode = "{\"type\":\"text\",\"text\":\"你好，IDEA\"}\n".getBytes(StandardCharsets.UTF_8);
        for (byte value : unicode) { System.out.write(value); System.out.flush(); }
        System.out.println("{\"type\":\"session\",\"sessionId\":\"fixture-session\"}");
        System.out.println("{\"type\":\"result\",\"success\":true,\"exitCode\":0,\"text\":\"你好，IDEA\"}");
        System.out.flush();
        if (mode.equals("crash-after-result")) { System.exit(4); }
    }

    private static void check(boolean condition, String label) {
        if (!condition) { throw new AssertionError(label); }
        passed++;
    }

    private static void rejects(Checked operation, String label) throws Exception {
        try { operation.run(); } catch (Exception expected) { passed++; return; }
        throw new AssertionError(label);
    }

    @FunctionalInterface
    private interface Checked { void run() throws Exception; }
}
