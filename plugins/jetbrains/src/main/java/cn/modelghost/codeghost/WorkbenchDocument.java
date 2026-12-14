package cn.modelghost.codeghost;

import java.util.UUID;

/** JCEF 的 loadHTML 使用 file scheme 注册内存页面，只允许本面板的精确文档地址。 */
public final class WorkbenchDocument {
    private final String url = "file:///__codeghost_workbench__/" + UUID.randomUUID() + "/index.html";
    public String url() { return url; }
    public boolean allows(String candidate) {
        return candidate != null && (candidate.equals(url) || candidate.startsWith(url + "#"));
    }
}
