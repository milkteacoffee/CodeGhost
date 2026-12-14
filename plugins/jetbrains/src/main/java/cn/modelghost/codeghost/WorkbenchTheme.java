package cn.modelghost.codeghost;

import com.google.gson.JsonObject;
import com.intellij.ui.JBColor;
import java.awt.Color;
import javax.swing.UIManager;

/** 快照只传递实际 IDE 颜色，页面不读取用户主题文件或执行 CSS 文本。 */
public final class WorkbenchTheme {
    private WorkbenchTheme() { }

    public static JsonObject snapshot() {
        return snapshot(!JBColor.isBright());
    }

    /** 颜色投影可独立验证；IDE 明暗只用于缺失颜色键的回退。 */
    static JsonObject snapshot(boolean dark) {
        var colors = new JsonObject();
        Color background = new Color(dark ? 0x2B2D30 : 0xF5F6F8);
        add(colors, "background", "Panel.background", background);
        add(colors, "editorBackground", "EditorPane.background", background);
        add(colors, "foreground", "Label.foreground", new Color(dark ? 0xDFE1E5 : 0x252830));
        add(colors, "muted", "Label.disabledForeground", new Color(dark ? 0x9DA0A8 : 0x6B707A));
        add(colors, "border", "Component.borderColor", new Color(dark ? 0x414348 : 0xD9DADD));
        add(colors, "inputBackground", "TextField.background", background);
        add(colors, "selection", "List.selectionBackground", new Color(dark ? 0x354763 : 0xD4E2F8));
        add(colors, "accent", "Component.focusColor", new Color(dark ? 0x6B9BFA : 0x3574F0));
        return colors;
    }

    private static void add(JsonObject target, String name, String key, Color fallback) {
        Color value = UIManager.getColor(key);
        Color color = value == null ? fallback : value;
        target.addProperty(name, String.format("#%02x%02x%02x", color.getRed(), color.getGreen(), color.getBlue()));
    }
}
