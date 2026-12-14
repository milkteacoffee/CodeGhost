package cn.modelghost.codeghost.ui;

import java.util.List;

public final class PromptPresets {
    public record Preset(String label, String prompt) { }

    public static final List<Preset> LIGHTWEIGHT = List.of(
        new Preset("基础算法", "请用 Python 帮我写一个针对 [文件/数据] 的基础排序或过滤逻辑。先给出实现和一个最小示例。"),
        new Preset("修改文案", "请帮我润色当前选中代码块的注释，或修正错别字，保持代码逻辑不变。"),
        new Preset("整理文件", "请扫描当前目录，生成一个按文件类型分类的 Markdown 索引，保留原文件。")
    );

    private PromptPresets() { }
}
