package cn.modelghost.codeghost;

import com.google.gson.JsonObject;
import java.awt.Toolkit;
import java.awt.datatransfer.DataFlavor;
import java.awt.datatransfer.Transferable;
import java.awt.datatransfer.UnsupportedFlavorException;
import java.io.IOException;

/** 显式复制粘贴使用系统HTML与纯文本格式，不执行HTML或下载远程资源。 */
public final class WorkbenchClipboard {
    static final int MAX_CHARS = 64 * 1024 * 1024;
    static final DataFlavor HTML = new DataFlavor("text/html;class=java.lang.String", "HTML");
    private WorkbenchClipboard() { }

    /** 创建有界的标准图文剪贴板内容；此方法不访问系统剪贴板，可离线验证。 */
    public static Transferable content(String text, String html) {
        if (text.length() > MAX_CHARS || html.length() > MAX_CHARS) { throw new IllegalArgumentException("剪贴板内容过大，请分批复制"); }
        return new Transferable() {
            @Override public DataFlavor[] getTransferDataFlavors() {
                return html.isEmpty() ? new DataFlavor[] { DataFlavor.stringFlavor } : new DataFlavor[] { HTML, DataFlavor.stringFlavor };
            }
            @Override public boolean isDataFlavorSupported(DataFlavor flavor) { return DataFlavor.stringFlavor.equals(flavor) || !html.isEmpty() && HTML.equals(flavor); }
            @Override public Object getTransferData(DataFlavor flavor) throws UnsupportedFlavorException {
                if (DataFlavor.stringFlavor.equals(flavor)) { return text; }
                if (HTML.equals(flavor) && !html.isEmpty()) { return html; }
                throw new UnsupportedFlavorException(flavor);
            }
        };
    }

    /** 显式用户操作才读写系统剪贴板；失败向调用者抛出，不发送消息或自动重试。 */
    public static JsonObject execute(JsonObject request) throws IOException, UnsupportedFlavorException {
        var clipboard = Toolkit.getDefaultToolkit().getSystemClipboard();
        var result = new JsonObject();
        String operation = request.has("operation") ? request.get("operation").getAsString() : "";
        if (operation.equals("copy")) {
            clipboard.setContents(content(request.get("text").getAsString(), request.get("html").getAsString()), null);
            result.addProperty("copied", true); return result;
        }
        if (!operation.equals("read")) { throw new IllegalArgumentException("不支持的剪贴板操作"); }
        var value = clipboard.getContents(null);
        String text = value != null && value.isDataFlavorSupported(DataFlavor.stringFlavor) ? String.valueOf(value.getTransferData(DataFlavor.stringFlavor)) : "";
        String html = value != null && value.isDataFlavorSupported(HTML) ? String.valueOf(value.getTransferData(HTML)) : "";
        if (text.length() > MAX_CHARS || html.length() > MAX_CHARS) { throw new IllegalArgumentException("剪贴板内容过大，原输入已保留"); }
        result.addProperty("text", text); result.addProperty("html", html);
        if (!html.contains("data-codeghost-message-v1") && value != null && value.isDataFlavorSupported(DataFlavor.imageFlavor)) {
            var image = (java.awt.Image) value.getTransferData(DataFlavor.imageFlavor);
            int width = image.getWidth(null), height = image.getHeight(null);
            if (width <= 0 || height <= 0 || (long) width * height > 32_000_000) { throw new IllegalArgumentException("剪贴板图片尺寸超限"); }
            var bitmap = new java.awt.image.BufferedImage(width, height, java.awt.image.BufferedImage.TYPE_INT_ARGB);
            var graphics = bitmap.createGraphics(); try { graphics.drawImage(image, 0, 0, null); } finally { graphics.dispose(); }
            var output = new java.io.ByteArrayOutputStream(); javax.imageio.ImageIO.write(bitmap, "png", output);
            if (output.size() > 10 * 1024 * 1024) { throw new IllegalArgumentException("剪贴板图片不能超过10MiB"); }
            result.addProperty("image", java.util.Base64.getEncoder().encodeToString(output.toByteArray()));
        }
        return result;
    }
}
