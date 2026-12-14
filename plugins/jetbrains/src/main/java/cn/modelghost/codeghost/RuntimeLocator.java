package cn.modelghost.codeghost;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.TimeUnit;

/** 只检查公开程序定位与有界目录，版本来自协议而非文件名；不读取个人配置或凭据。 */
public final class RuntimeLocator {
    private static final Duration PROBE_TIMEOUT = Duration.ofSeconds(180);
    private static final int MAX_CANDIDATES = 40;
    public record Runtime(String path, String version, Set<String> capabilities, boolean legacy) {
        public String description() { return "CodeGhost " + (legacy ? "（兼容程序，建议更新）" : "v" + version.replaceFirst("^v", "")); }
    }
    @FunctionalInterface public interface Probe { Runtime inspect(Path path, Duration timeout) throws IOException, InterruptedException; }
    private RuntimeLocator() { }

    public static Runtime discover(String selected) throws IOException, InterruptedException {
        var preferred = new LinkedHashSet<Path>();
        add(preferred, selected); add(preferred, System.getenv("CODEGHOST_EXECUTABLE"));
        return choosePreferred(List.copyOf(preferred), () -> candidates(selected, System.getenv(),
            Path.of(System.getProperty("user.home")), ProgramLocations.read()), RuntimeLocator::inspect);
    }

    @FunctionalInterface public interface Candidates { List<Path> read() throws InterruptedException; }

    /** 已选程序可用时不枚举注册表、PATH或重定向下载目录；回退仍共享同一探测时限。 */
    public static Runtime choosePreferred(List<Path> preferred, Candidates fallback, Probe probe) throws IOException, InterruptedException {
        var visited = new LinkedHashSet<Path>();
        var iterator = new java.util.Iterator<Path>() {
            private java.util.Iterator<Path> current = preferred.iterator();
            private boolean expanded;
            @Override public boolean hasNext() {
                if (current.hasNext()) { return true; }
                if (expanded) { return false; }
                expanded = true;
                try { current = fallback.read().stream().filter(path -> !visited.contains(path)).iterator(); }
                catch (InterruptedException error) { Thread.currentThread().interrupt(); return false; }
                return current.hasNext();
            }
            @Override public Path next() { Path path = current.next(); visited.add(path); return path; }
        };
        return chooseCandidates(() -> iterator, probe);
    }

    /** 显式路径优先；失效位置继续寻找，旧协议只在没有完整兼容程序时采用。 */
    public static Runtime choose(List<Path> candidates, Probe probe) throws IOException, InterruptedException {
        return chooseCandidates(candidates, probe);
    }

    private static Runtime chooseCandidates(Iterable<Path> candidates, Probe probe) throws IOException, InterruptedException {
        Runtime legacy = null;
        long deadline = System.nanoTime() + PROBE_TIMEOUT.toNanos();
        int checked = 0;
        for (Path path : candidates) {
            if (Thread.currentThread().isInterrupted()) { throw new InterruptedException("程序识别已中断"); }
            if (checked++ >= MAX_CANDIDATES) { break; }
            if (System.nanoTime() > deadline) { break; }
            if (!usable(path)) { continue; }
            try {
                Runtime runtime = probe.inspect(path, Duration.ofNanos(Math.max(1, deadline - System.nanoTime())));
                if (!runtime.legacy()) { return runtime; }
                if (legacy == null) { legacy = runtime; }
            } catch (IOException error) { /* 单个候选不可用时继续检查其他公开位置。 */ }
        }
        if (Thread.currentThread().isInterrupted()) { throw new InterruptedException("程序识别已中断"); }
        if (legacy != null) { return legacy; }
        throw new IOException("未找到本地核心，请选择已下载的 CodeGhost 程序；无需打开PC窗口。");
    }

    public static List<Path> candidates(String selected, Map<String, String> environment, Path home) {
        return candidates(selected, environment, home, new ProgramLocations.Locations(List.of(), List.of()));
    }

    public static List<Path> candidates(String selected, Map<String, String> environment, Path home, ProgramLocations.Locations locations) {
        LinkedHashSet<Path> result = new LinkedHashSet<>();
        add(result, selected);
        add(result, environment.get("CODEGHOST_EXECUTABLE"));
        String local = environment.get("LOCALAPPDATA");
        Path registry = local == null ? home.resolve(System.getProperty("os.name").toLowerCase(java.util.Locale.ROOT).contains("mac")
            ? "Library/Application Support/CodeGhost/ide-runtime.json" : ".local/share/CodeGhost/ide-runtime.json")
            : Path.of(local, "CodeGhost", "ide-runtime.json");
        readLocator(registry, result);
        for (String path : locations.programs()) { add(result, path); }
        for (String root : List.of(environment.getOrDefault("LOCALAPPDATA", ""),
            environment.getOrDefault("ProgramFiles", ""), environment.getOrDefault("ProgramFiles(x86)", ""))) {
            if (root.isBlank()) { continue; }
            for (String child : List.of("CodeGhost/CodeGhost.exe", "Programs/CodeGhost/CodeGhost.exe")) {
                addChild(result, root, child);
            }
        }
        for (String root : environment.getOrDefault("PATH", "").split(java.io.File.pathSeparator)) {
            if (!root.isBlank()) { addChild(result, root, isWindows() ? "CodeGhost.exe" : "codeghost"); }
        }
        for (String directory : List.of("Desktop", "Downloads", "Applications")) { shallow(home.resolve(directory), result); }
        for (String directory : locations.directories()) {
            try { shallow(Path.of(directory), result); } catch (java.nio.file.InvalidPathException error) { /* 失效系统目录不阻断其他来源。 */ }
        }
        add(result, "/Applications/CodeGhost.app/Contents/MacOS/CodeGhost");
        ProcessHandle.allProcesses().limit(4096).forEach(process -> process.info().command().ifPresent(value -> {
            try { if (Path.of(value).getFileName().toString().matches("(?i)CodeGhost(?:[-_ .].*)?(?:\\.exe)?")) { add(result, value); } }
            catch (java.nio.file.InvalidPathException error) { /* 运行进程仅作补充，不作为使用前提。 */ }
        }));
        return result.stream().limit(MAX_CANDIDATES).toList();
    }

    private static void readLocator(Path file, Set<Path> paths) {
        try {
            if (!Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS) || Files.size(file) > 16384) { return; }
            JsonObject data = JsonParser.parseString(Files.readString(file)).getAsJsonObject();
            if ("cn.modelghost.codeghost".equals(value(data, "productId"))) {
                add(paths, value(data, "path")); add(paths, value(data, "launcher"));
            }
        } catch (IOException | RuntimeException error) { /* 定位记录是提示，不是可执行程序身份凭据。 */ }
    }

    private static void shallow(Path directory, Set<Path> paths) {
        if (!Files.isDirectory(directory, LinkOption.NOFOLLOW_LINKS)) { return; }
        try (var children = Files.list(directory)) {
            for (Path path : children.limit(512).toList()) {
                String name = path.getFileName().toString();
                if (!name.toLowerCase(java.util.Locale.ROOT).contains("codeghost")
                    || name.matches("(?i).*(setup|install|uninstall|(?<!免)安装|卸载).*")) { continue; }
                if (Files.isRegularFile(path, LinkOption.NOFOLLOW_LINKS)) { add(paths, path.toString()); }
                else if (Files.isDirectory(path, LinkOption.NOFOLLOW_LINKS)) {
                    add(paths, path.resolve(isWindows() ? "CodeGhost.exe" : "codeghost").toString());
                }
            }
        } catch (IOException | SecurityException error) { /* 目录不可读不会阻断其他发现来源。 */ }
    }

    private static void add(Set<Path> paths, String value) {
        if (value == null || value.isBlank() || paths.size() >= MAX_CANDIDATES) { return; }
        try { Path path = Path.of(value.strip().replaceAll("^\"|\"$", "")); if (usable(path)) { paths.add(path.toAbsolutePath().normalize()); } }
        catch (java.nio.file.InvalidPathException error) { /* 忽略失效的系统路径。 */ }
    }

    private static void addChild(Set<Path> paths, String root, String child) {
        try { add(paths, Path.of(root.replaceAll("^\"|\"$", "")).resolve(child).toString()); }
        catch (java.nio.file.InvalidPathException error) { /* 隔离坏 PATH 段，包括第三方工具写入的引号或无效字符。 */ }
    }

    private static boolean isWindows() { return System.getProperty("os.name").toLowerCase(java.util.Locale.ROOT).contains("win"); }
    private static boolean usable(Path path) {
        return path.isAbsolute() && Files.isRegularFile(path, LinkOption.NOFOLLOW_LINKS)
            && !path.toString().matches("(?i).*[\\\\/]CodeGhost[\\\\/]portable-releases[\\\\/][a-f0-9]{64}[\\\\/]CodeGhost\\.exe")
            && !path.getFileName().toString().matches("(?i).*(setup|install|uninstall|(?<!免)安装|卸载).*\\.exe")
            && (isWindows() ? path.toString().toLowerCase(java.util.Locale.ROOT).endsWith(".exe") : Files.isExecutable(path));
    }

    public static Runtime inspect(Path path) throws IOException, InterruptedException {
        return inspect(path, PROBE_TIMEOUT);
    }

    private static Runtime inspect(Path path, Duration timeout) throws IOException, InterruptedException {
        if (!usable(path)) { throw new IOException("请选择已下载或已安装的 CodeGhost 程序，勿选择安装器或解压缓存。"); }
        long deadline = System.nanoTime() + timeout.toNanos();
        String output = run(List.of(path.toString(), "ide", "info"), timeout.compareTo(PROBE_TIMEOUT) > 0 ? PROBE_TIMEOUT : timeout);
        try { return parse(path, output); }
        catch (IllegalArgumentException error) {
            long remaining = Math.min(Duration.ofSeconds(15).toNanos(), deadline - System.nanoTime());
            if (remaining <= 0) { throw new IOException("程序识别超时，请重试。"); }
            String help = run(List.of(path.toString(), "--help"), Duration.ofNanos(remaining));
            if (help.contains("codeghost ide --stdio")) {
                remaining = Math.min(Duration.ofSeconds(15).toNanos(), deadline - System.nanoTime());
                if (remaining <= 0) { throw new IOException("兼容程序识别超时，请重试。"); }
                return parseLegacy(path, run(List.of(path.toString(), "ide", "--stdio"), Duration.ofNanos(remaining)));
            }
            throw new IOException("所选程序不是兼容的 CodeGhost，请重新识别。", error);
        }
    }

    public static Runtime parse(Path path, String output) {
        try {
            JsonObject data = JsonParser.parseString(output.strip()).getAsJsonObject();
            if (!"cn.modelghost.codeghost".equals(value(data, "productId")) || data.get("protocolVersion").getAsInt() != 1) {
                throw new IllegalArgumentException("程序协议不兼容");
            }
            String version = value(data, "version");
            Set<String> capabilities = new LinkedHashSet<>();
            data.getAsJsonArray("capabilities").forEach(item -> capabilities.add(item.getAsString()));
            if (!capabilities.containsAll(Set.of("inspect", "configuration", "history", "model-route"))
                || !version.matches("[A-Za-z0-9._+-]{1,80}")) { throw new IllegalArgumentException("程序能力不完整"); }
            return new Runtime(path.toString(), version, Set.copyOf(capabilities), false);
        } catch (RuntimeException error) { throw new IllegalArgumentException("无法识别程序能力", error); }
    }

    /** 旧版没有 ide info：只读取握手，关闭 stdin，不发送任务、不调用模型。 */
    public static Runtime parseLegacy(Path path, String output) throws IOException {
        try {
            var hello = JsonParser.parseString(output.lines().findFirst().orElse("")).getAsJsonObject();
            if (!"hello".equals(value(hello, "type")) || !"CodeGhost".equals(value(hello, "engine"))
                || hello.get("protocolVersion").getAsInt() != 1) { throw new IllegalArgumentException("缺少兼容握手"); }
            var capabilities = new LinkedHashSet<String>();
            hello.getAsJsonArray("capabilities").forEach(item -> capabilities.add(item.getAsString()));
            if (!capabilities.containsAll(Set.of("model-route", "scoped-approval", "stream"))) {
                throw new IOException("此旧版缺少固定模型连接能力，请更新 CodeGhost 程序；已有会话会保留。");
            }
            return new Runtime(path.toString(), "", Set.copyOf(capabilities), true);
        } catch (RuntimeException error) { throw new IOException("所选旧版程序不支持安全的 IDEA 连接，请更新 CodeGhost。", error); }
    }

    /** 输出直接排入临时文件，避免等待进程退出时管道塞满；读取大小和整个进程树均有界。 */
    public static String run(List<String> command, Duration timeout) throws IOException, InterruptedException {
        Path output = Files.createTempFile("codeghost-program-check-", ".txt");
        Process process = null;
        try {
            process = new ProcessBuilder(command).redirectOutput(output.toFile()).redirectError(ProcessBuilder.Redirect.DISCARD).start();
            process.getOutputStream().close();
            if (!process.waitFor(timeout.toMillis(), TimeUnit.MILLISECONDS)) { throw new IOException("程序启动较慢，请稍后重新识别。"); }
            if (Files.size(output) > 65536) { throw new IOException("程序返回的识别信息过大。"); }
            // 旧版 ide info 的非零退出仍可能返回帮助文本，交给能力解析决定是否兼容。
            return Files.readString(output, StandardCharsets.UTF_8);
        } finally {
            if (process != null && process.isAlive()) {
                process.descendants().forEach(child -> child.destroyForcibly()); process.destroyForcibly();
            }
            Files.deleteIfExists(output);
        }
    }

    private static String value(JsonObject data, String key) {
        return data.has(key) && data.get(key).isJsonPrimitive() ? data.get(key).getAsString() : "";
    }
}
