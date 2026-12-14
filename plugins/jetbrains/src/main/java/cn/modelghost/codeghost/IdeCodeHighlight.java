package cn.modelghost.codeghost;

import cn.modelghost.codeghost.ui.MarkdownRenderer;
import com.intellij.openapi.editor.colors.EditorColorsManager;
import com.intellij.openapi.fileTypes.FileTypeManager;
import com.intellij.openapi.fileTypes.SyntaxHighlighterFactory;
import com.intellij.openapi.project.Project;

public final class IdeCodeHighlight implements MarkdownRenderer.Highlighter {
    private final Project project;
    public IdeCodeHighlight(Project project) { this.project = project; }

    @Override public String highlight(String language, String source) {
        if (source.length() > 40000 || project.isDisposed()) { return MarkdownRenderer.escape(source); }
        String extension = switch (language.toLowerCase(java.util.Locale.ROOT)) {
            case "python" -> "py"; case "javascript", "jsx" -> "js"; case "typescript", "tsx" -> "ts";
            case "shell", "bash" -> "sh"; case "kotlin" -> "kt"; case "rust" -> "rs"; default -> language;
        };
        try {
            var type = FileTypeManager.getInstance().getFileTypeByExtension(extension);
            var highlighter = SyntaxHighlighterFactory.getSyntaxHighlighter(type, project, null);
            if (highlighter == null) { return MarkdownRenderer.escape(source); }
            var lexer = highlighter.getHighlightingLexer(); lexer.start(source);
            var colors = EditorColorsManager.getInstance().getGlobalScheme();
            StringBuilder html = new StringBuilder();
            while (lexer.getTokenType() != null) {
                String token = MarkdownRenderer.escape(source.substring(lexer.getTokenStart(), lexer.getTokenEnd()));
                java.awt.Color foreground = null;
                for (var key : highlighter.getTokenHighlights(lexer.getTokenType())) {
                    var attributes = colors.getAttributes(key);
                    if (attributes != null && attributes.getForegroundColor() != null) { foreground = attributes.getForegroundColor(); }
                }
                if (foreground == null) { html.append(token); }
                else { html.append(String.format("<span style='color:#%02x%02x%02x'>", foreground.getRed(), foreground.getGreen(), foreground.getBlue()))
                    .append(token).append("</span>"); }
                lexer.advance();
            }
            return html.toString();
        } catch (RuntimeException error) { return MarkdownRenderer.escape(source); }
    }
}
