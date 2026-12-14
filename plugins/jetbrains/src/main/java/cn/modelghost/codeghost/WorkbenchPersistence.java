package cn.modelghost.codeghost;

import com.google.gson.Gson;
import com.google.gson.JsonArray;
import com.google.gson.JsonParser;
import java.util.List;

/** 队列只保存内容和已冻结配置，恢复后暂停；从不自动重发中断任务。 */
public final class WorkbenchPersistence {
    private static final Gson GSON = new Gson();
    private WorkbenchPersistence() { }

    public static String saveQueue(List<PendingPrompts.Prompt> prompts) {
        String json = GSON.toJson(prompts);
        if (json.length() > 2_000_000) { throw new IllegalArgumentException("待执行任务过多，请先执行或移除部分内容"); }
        return json;
    }

    public static List<PendingPrompts.Prompt> restoreQueue(String json, WorkbenchAttachment store) {
        if (json == null || json.length() > 2_000_000) { throw new IllegalArgumentException("队列记录无效"); }
        JsonArray values = JsonParser.parseString(json).getAsJsonArray();
        if (values.size() > PendingPrompts.LIMIT) { throw new IllegalArgumentException("队列记录过多"); }
        var prompts = new java.util.ArrayList<PendingPrompts.Prompt>();
        for (var value : values) {
            var prompt = GSON.fromJson(value, PendingPrompts.Prompt.class);
            if (prompt.text().isBlank() || prompt.text().length() > 131072 || prompt.references().size() > 12
                || prompt.attachmentPaths().stream().anyMatch(path -> !store.owns(path))) {
                throw new IllegalArgumentException("队列附件或内容已不可用，请重新添加");
            }
            prompts.add(prompt);
        }
        return List.copyOf(prompts);
    }
}
