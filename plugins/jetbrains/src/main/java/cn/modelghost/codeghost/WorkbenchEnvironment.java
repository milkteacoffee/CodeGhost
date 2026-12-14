package cn.modelghost.codeghost;

import java.nio.file.Files;
import java.nio.file.Path;
import java.net.URI;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.TimeUnit;

/** 环境设置仅传给本面板启动的进程，避免修改 IDE 或系统的全局环境。 */
public final class WorkbenchEnvironment {
    private WorkbenchEnvironment() { }

    public static Map<String, String> variables(CodeGhostSettings.Data settings) {
        Map<String, String> environment = new HashMap<>();
        if (!settings.proxy.isBlank()) {
            environment.put("HTTPS_PROXY", settings.proxy); environment.put("HTTP_PROXY", settings.proxy);
            environment.put("NO_PROXY", settings.noProxy);
        }
        if (!settings.nodeExecutable.isBlank()) {
            environment.put("PATH", Path.of(settings.nodeExecutable).getParent() + java.io.File.pathSeparator
                + System.getenv().getOrDefault("PATH", ""));
        }
        return environment;
    }

    public static void validate(CodeGhostSettings.Data settings) {
        for (String value : new String[] { settings.executable, settings.nodeExecutable }) {
            if (value.isBlank()) { continue; }
            Path file = Path.of(value);
            if (!file.isAbsolute() || !Files.isRegularFile(file) || value.matches("(?i).*\\.(bat|cmd|ps1|sh|js|cjs|mjs)$")) {
                throw new IllegalArgumentException("请选择已安装运行程序的绝对路径");
            }
        }
        if (!settings.proxy.isBlank()) {
            URI uri = URI.create(settings.proxy);
            if (!java.util.Set.of("http", "https").contains(uri.getScheme()) || uri.getHost() == null
                || uri.getUserInfo() != null || uri.getQuery() != null || uri.getFragment() != null) {
                throw new IllegalArgumentException("代理地址须为 HTTP 或 HTTPS 地址");
            }
        }
        if (settings.noProxy.length() > 2048 || settings.noProxy.matches("(?s).*[\\r\\n].*")) {
            throw new IllegalArgumentException("代理直连地址无效");
        }
    }

    public static String probe(String executable, boolean node) throws java.io.IOException, InterruptedException {
        if (!node) { return RuntimeLocator.inspect(Path.of(executable)).description(); }
        String output = RuntimeLocator.run(java.util.List.of(executable, "--version"), java.time.Duration.ofSeconds(10)).strip();
        if (!output.matches("v[0-9]+\\.[0-9]+\\.[0-9]+.*")) { throw new java.io.IOException("Node.js 版本无法识别"); }
        return "Node.js " + output.lines().findFirst().orElse("");
    }
}
