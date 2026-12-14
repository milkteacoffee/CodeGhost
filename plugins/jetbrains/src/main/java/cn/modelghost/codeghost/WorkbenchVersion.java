package cn.modelghost.codeghost;

/** 版本直接来自当前插件包的描述文件，不从运行程序版本推断插件版本。 */
public final class WorkbenchVersion {
    private static final String VERSION = load();
    private WorkbenchVersion() { }
    public static String current() { return VERSION; }
    private static String load() {
        try (var stream = WorkbenchVersion.class.getResourceAsStream("/META-INF/plugin.xml")) {
            if (stream == null) { return "unknown"; }
            var matcher = java.util.regex.Pattern.compile("<version>([^<]{1,80})</version>")
                .matcher(new String(stream.readAllBytes(), java.nio.charset.StandardCharsets.UTF_8));
            return matcher.find() ? matcher.group(1) : "unknown";
        } catch (java.io.IOException error) {
            com.intellij.openapi.diagnostic.Logger.getInstance(WorkbenchVersion.class).warn("插件版本读取失败", error);
            return "unknown";
        }
    }
}
