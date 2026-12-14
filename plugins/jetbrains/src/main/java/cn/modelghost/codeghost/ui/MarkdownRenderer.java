package cn.modelghost.codeghost.ui;

import java.util.ArrayList;
import java.util.List;

public final class MarkdownRenderer {
    public record CodeBlock(String language, String text) { }
    public record Rendered(String html, List<CodeBlock> code) { }
    public interface Highlighter { String highlight(String language, String source); }
    private MarkdownRenderer() { }

    public static Rendered render(String markdown, Highlighter highlighter) {
        StringBuilder html = new StringBuilder();
        var blocks = new ArrayList<CodeBlock>();
        String[] lines = markdown.replace("\r\n", "\n").replace('\r', '\n').split("\n", -1);
        for (int index = 0; index < lines.length; index++) {
            String line = lines[index];
            String stripped = line.stripLeading();
            int fence = fenceLength(stripped);
            if (fence >= 3) {
                char marker = stripped.charAt(0);
                String language = stripped.substring(fence).strip().replaceAll("[^A-Za-z0-9_+.-]", "");
                language = language.substring(0, Math.min(32, language.length()));
                StringBuilder code = new StringBuilder();
                index++;
                while (index < lines.length) {
                    String candidate = lines[index].strip();
                    int length = fenceLength(candidate);
                    if (!candidate.isEmpty() && candidate.charAt(0) == marker && length >= fence && candidate.substring(length).isBlank()) { break; }
                    code.append(lines[index]);
                    if (index < lines.length - 1) { code.append('\n'); }
                    index++;
                }
                int blockIndex = blocks.size();
                blocks.add(new CodeBlock(language, code.toString()));
                html.append("<div class='code-header'>").append(escape(language.isBlank() ? "代码" : language))
                    .append(" &nbsp; <a href='codeghost-copy:").append(blockIndex).append("'>复制代码</a></div><pre>")
                    .append(highlighter == null ? escape(code.toString()) : highlighter.highlight(language, code.toString())).append("</pre>");
            } else if (stripped.isBlank()) {
                html.append("<div class='space'></div>");
            } else {
                int heading = 0;
                while (heading < stripped.length() && stripped.charAt(heading) == '#') { heading++; }
                if (heading > 0 && heading <= 6 && stripped.length() > heading && stripped.charAt(heading) == ' ') {
                    html.append("<h").append(heading).append('>').append(inline(stripped.substring(heading + 1)))
                        .append("</h").append(heading).append('>');
                } else if (stripped.startsWith("- ") || stripped.startsWith("* ") || stripped.startsWith("+ ")) {
                    html.append("<div class='list'>&#8226; &nbsp;").append(inline(stripped.substring(2))).append("</div>");
                } else if (stripped.startsWith("> ")) {
                    html.append("<blockquote>").append(inline(stripped.substring(2))).append("</blockquote>");
                } else {
                    html.append("<div class='line'>").append(inline(line)).append("</div>");
                }
            }
        }
        return new Rendered(html.toString(), List.copyOf(blocks));
    }

    private static int fenceLength(String value) {
        if (value.isEmpty() || value.charAt(0) != '~' && value.charAt(0) != 96) { return 0; }
        char marker = value.charAt(0);
        int count = 0;
        while (count < value.length() && value.charAt(count) == marker) { count++; }
        return count;
    }

    private static String inline(String value) {
        StringBuilder html = new StringBuilder();
        int cursor = 0;
        while (cursor < value.length()) {
            char character = value.charAt(cursor);
            String marker = character == 96 ? String.valueOf(character)
                : value.startsWith("**", cursor) ? "**" : value.startsWith("__", cursor) ? "__" : null;
            int end = marker == null ? -1 : value.indexOf(marker, cursor + marker.length());
            if (marker != null && end > cursor + marker.length()) {
                String tag = character == 96 ? "code" : "b";
                html.append('<').append(tag).append('>').append(escape(value.substring(cursor + marker.length(), end)))
                    .append("</").append(tag).append('>');
                cursor = end + marker.length();
            } else {
                int endText = cursor + 1;
                while (endText < value.length() && value.charAt(endText) != 96 && value.charAt(endText) != '*' && value.charAt(endText) != '_') { endText++; }
                html.append(escape(value.substring(cursor, endText))); cursor = endText;
            }
        }
        return html.toString();
    }

    public static String escape(String value) {
        return value.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;").replace("'", "&#39;");
    }
}
