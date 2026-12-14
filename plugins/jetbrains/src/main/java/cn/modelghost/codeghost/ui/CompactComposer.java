package cn.modelghost.codeghost.ui;

import java.awt.BorderLayout;
import java.awt.Color;
import java.awt.Dimension;
import java.awt.Graphics;
import java.awt.Graphics2D;
import java.awt.RenderingHints;
import java.awt.event.FocusAdapter;
import java.awt.event.FocusEvent;
import javax.swing.BorderFactory;
import javax.swing.JComponent;
import javax.swing.JPanel;
import javax.swing.JScrollPane;
import javax.swing.JTextArea;
import javax.swing.UIManager;
import javax.swing.event.DocumentEvent;
import javax.swing.event.DocumentListener;

public final class CompactComposer extends JPanel {
    private final JTextArea input;

    public CompactComposer(JTextArea input, JComponent tools) {
        this(input, null, tools);
    }

    public CompactComposer(JTextArea input, JComponent header, JComponent tools) {
        super(new BorderLayout(0, 5));
        this.input = input;
        setOpaque(false);
        setBorder(BorderFactory.createEmptyBorder(5, 6, 7, 6));
        input.setRows(3);
        input.setColumns(0);
        input.setLineWrap(true);
        input.setWrapStyleWord(true);
        input.setOpaque(false);
        input.setBorder(BorderFactory.createEmptyBorder(8, 8, 8, 8));
        JScrollPane scroll = new JScrollPane(input, JScrollPane.VERTICAL_SCROLLBAR_AS_NEEDED,
            JScrollPane.HORIZONTAL_SCROLLBAR_NEVER) {
            @Override public Dimension getPreferredSize() {
                int lineHeight = input.getFontMetrics(input.getFont()).getHeight();
                int insets = input.getInsets().top + input.getInsets().bottom;
                int height = Math.max(3 * lineHeight + insets,
                    Math.min(8 * lineHeight + insets, input.getPreferredSize().height));
                return new Dimension(0, height);
            }
        };
        scroll.setOpaque(false);
        scroll.getViewport().setOpaque(false);
        scroll.setBorder(BorderFactory.createEmptyBorder());
        scroll.setViewportBorder(null);
        tools.setOpaque(false);
        if (header != null) { header.setOpaque(false); add(header, BorderLayout.NORTH); }
        add(scroll, BorderLayout.CENTER);
        add(tools, BorderLayout.SOUTH);
        input.addFocusListener(new FocusAdapter() {
            @Override public void focusGained(FocusEvent event) { repaint(); }
            @Override public void focusLost(FocusEvent event) { repaint(); }
        });
        input.getDocument().addDocumentListener(new DocumentListener() {
            @Override public void insertUpdate(DocumentEvent event) { revalidate(); }
            @Override public void removeUpdate(DocumentEvent event) { revalidate(); }
            @Override public void changedUpdate(DocumentEvent event) { revalidate(); }
        });
    }

    @Override
    protected void paintComponent(Graphics graphics) {
        super.paintComponent(graphics);
        Graphics2D canvas = (Graphics2D) graphics.create();
        canvas.setRenderingHint(RenderingHints.KEY_ANTIALIASING, RenderingHints.VALUE_ANTIALIAS_ON);
        Color background = UIManager.getColor("TextField.background");
        canvas.setColor(background == null ? getBackground() : background);
        canvas.fillRoundRect(0, 0, getWidth(), getHeight(), 16, 16);
        if (input.hasFocus()) {
            Color focus = UIManager.getColor("Component.focusColor");
            if (focus == null) { focus = UIManager.getColor("textHighlight"); }
            if (focus != null) {
                canvas.setColor(new Color(focus.getRed(), focus.getGreen(), focus.getBlue(), 55));
                canvas.drawRoundRect(0, 0, getWidth() - 1, getHeight() - 1, 16, 16);
            }
        }
        canvas.dispose();
    }
}
